-- ============================================================================
-- Función RPC: create_order — fuente única de verdad (#49)
-- Dominio: Orders (#84, spec #81, mapa #74)
-- ============================================================================
-- create_order() se venía redefiniendo con CREATE OR REPLACE FUNCTION en 6
-- archivos SQL distintos a lo largo del tiempo (supabase_orders.sql,
-- supabase_orders_v2.sql, supabase_combos.sql, supabase_pricing.sql,
-- supabase_fix_create_order_unit_cost.sql, supabase_recommendations.sql),
-- cada uno agregando una feature — a veces sobre la versión vigente, a
-- veces (documentado, no solo sospechado) sobre una copia vieja, pisando
-- features ya en producción sin querer. Eso ya pasó una vez con unit_cost
-- (ver supabase_fix_create_order_unit_cost.sql, en supabase/_archive/) y
-- volvió a pasar con store_id (#70, overload con
-- supabase_recommendations.sql — ver supabase_fix_create_order_duplicate_overload.sql,
-- en supabase/_archive/).
--
-- Reubicada acá en #84 SIN re-verificar — ya fue verificada contra
-- producción vía pg_get_functiondef el 2026-08-20 (#49), después de
-- eliminar el duplicado de 4 parámetros (#70). Cualquier cambio futuro a
-- create_order() va en este archivo, con CREATE OR REPLACE FUNCTION sobre
-- esta misma firma — no crear un archivo nuevo para tocar esta función.
--
-- GRANTs: esta función necesita EXECUTE para `anon` además de `authenticated`
-- — sostiene el checkout público por WhatsApp sin login. Hasta #154 dependía
-- del grant implícito de Supabase (histórico, no re-verificado en #84); desde
-- #154 las funciones nacen sin anon (store/default_privileges.sql) y el GRANT
-- es explícito al final de este archivo. Si se toca la firma en el futuro, el
-- GRANT acompaña a la firma nueva.
--
-- #97 (ADR-0012): con is_stock_tracked(p_store_id) = false, ningún ítem
-- (combo o no) chequea ni descuenta product_stock — se trata como siempre
-- disponible. Antes de este fix, una Store con stock:false no podía crear
-- NINGÚN pedido (ver is_stock_tracked.sql, dominio Stock, para el porqué).
--
-- Al aplicar #97 en test se encontró un duplicado de 4 parámetros (sin
-- p_store_id) todavía activo ahí — el que #70 debía haber eliminado.
-- Producción está limpia (confirmado por el usuario contra
-- pg_get_function_identity_arguments el 2026-08-25); el duplicado se
-- borró solo en test (DROP FUNCTION operativo, sin script separado dado
-- que no tenía impacto de datos — a diferencia de las 126 órdenes reales
-- que sí afectó el overload original de #70).
--
-- #73: el chequeo+descuento de stock por línea (combo-aware) se extrajo a
-- reserve_order_stock() — vivía duplicado acá y en
-- adjust_stock_on_item_update(). El comportamiento externo no cambia: sigue
-- acumulando todos los ítems sin stock suficiente y recién al final hace
-- RAISE EXCEPTION (revierte toda la transacción, incluidos los descuentos
-- ya aplicados a otros ítems). Ver reserve_order_stock.sql.
--
-- #160 (spec #157, ADR-0016): ya no rechaza por stock — el RAISE de
-- insufficient_stock y su acumulación de faltantes se retiraron. Registra
-- el pedido completo siempre; reserve_order_stock() descuenta igual (el
-- stock puede quedar negativo) y devuelve el Faltante de cada ítem, que se
-- guarda en order_items.shortfall. El retorno no cambia de forma. Firma
-- sin cambios: CREATE OR REPLACE alcanza (los GRANTs se conservan).
--
-- #162: también guarda la cantidad pedida en order_items.ordered_quantity
-- (foto de la creación, como shortfall). Firma sin cambios.
--
-- #193: idempotencia. Parámetro nuevo p_idempotency_key (DEFAULT NULL, así un
-- cliente viejo que no lo manda sigue funcionando igual). Con clave, si ya
-- existe un pedido de esa Store con esa misma clave, NO se crea otro ni se
-- toca el stock: se devuelve el pedido existente con 'deduplicated': true. El
-- INSERT ... ON CONFLICT DO NOTHING cierra también la carrera de dos llamadas
-- simultáneas con la misma clave (la segunda espera al commit de la primera).
-- La firma cambia, así que antes de este CREATE OR REPLACE hay que correr una
-- vez, contra cada base, el DROP FUNCTION de la firma vieja (paso 4 de
-- docs/agents/schema-changes.md), o Postgres deja un overload silencioso (#70):
--   DROP FUNCTION public.create_order(uuid, text, text, jsonb, integer);
--
-- #197 (spec #195, ADR-0019): Comprador registrado. p_user_id ya existía pero
-- el checkout siempre mandaba NULL. Ahora la función lo acepta SOLO si coincide
-- con la sesión de la llamada (auth.uid()): create_order() es SECURITY DEFINER y
-- es pública (anon), así que cualquiera podría llamarla directo contra
-- /rest/v1/rpc con el id de otra Cuenta y atribuirle pedidos. Si no coincide, o
-- no hay sesión, el pedido se registra igual como anónimo — nunca se rechaza
-- por esto. Con una Cuenta válida guarda además la foto de su nombre y email
-- (orders.buyer_name / buyer_email), leídos de la Cuenta acá adentro, nunca de
-- datos del navegador. Se registra siempre, sin mirar ninguna feature flag: lo
-- que se cobra con `clientes` es VER al comprador, no guardarlo (ADR-0019).
-- El POS no pasa p_user_id, así que sus pedidos quedan anónimos aunque los cargue
-- un Store admin con su sesión. La firma NO cambia: no hace falta DROP FUNCTION.
-- Con la misma clave de idempotencia (#193) se devuelve el pedido ya creado, con
-- la Cuenta y la foto que se guardaron la primera vez.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_order(
  p_user_id uuid DEFAULT NULL::uuid,
  p_notes text DEFAULT NULL::text,
  p_whatsapp_message text DEFAULT NULL::text,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_store_id integer DEFAULT NULL::integer,
  p_idempotency_key uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE
  v_order_id         BIGINT;
  v_item             JSONB;
  v_total            NUMERIC(12, 2) := 0;
  v_needed           NUMERIC(12, 3);
  v_product_id       INTEGER;
  v_shortfall        NUMERIC(12, 3);
  v_existing         RECORD;
  v_buyer_id         UUID;
  v_buyer_name       TEXT;
  v_buyer_email      TEXT;
BEGIN
  -- #197: el id de Cuenta solo vale si es el de la sesión de esta llamada.
  IF p_user_id IS NOT NULL AND p_user_id = auth.uid() THEN
    SELECT u.id,
           NULLIF(btrim(p.full_name), ''),
           COALESCE(NULLIF(btrim(p.email), ''), NULLIF(btrim(u.email::text), ''))
    INTO v_buyer_id, v_buyer_name, v_buyer_email
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE u.id = p_user_id;
  END IF;

  INSERT INTO orders (user_id, status, total, notes, whatsapp_message, store_id, idempotency_key, buyer_name, buyer_email)
  VALUES (v_buyer_id, 'pending', 0, p_notes, p_whatsapp_message, p_store_id, p_idempotency_key, v_buyer_name, v_buyer_email)
  ON CONFLICT (store_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
  RETURNING id INTO v_order_id;

  -- #193: la clave ya tenía pedido. Devuelve ese, sin descontar stock ni
  -- insertar ítems. Sin RETURNING es que hubo conflicto: solo puede pasar con
  -- clave no nula (el índice es parcial).
  IF v_order_id IS NULL THEN
    SELECT o.id, o.total, o.status,
           (SELECT count(*) FROM order_items oi WHERE oi.order_id = o.id) AS items_count
    INTO v_existing
    FROM orders o
    WHERE o.store_id = p_store_id AND o.idempotency_key = p_idempotency_key;

    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'create_order: la clave de idempotencia ya existía pero el pedido no se encontró';
    END IF;

    RETURN jsonb_build_object(
      'order_id',     v_existing.id,
      'total',        v_existing.total,
      'status',       v_existing.status,
      'items_count',  v_existing.items_count,
      'deduplicated', true
    );
  END IF;

  PERFORM set_config('app.movement_type', 'sale', true);

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_product_id := (v_item->>'product_id')::INTEGER;
    v_needed     := (v_item->>'quantity')::NUMERIC;

    SELECT shortfall INTO v_shortfall
    FROM reserve_order_stock(v_product_id, v_needed, p_store_id);

    INSERT INTO order_items (
      order_id, product_id, product_name, quantity,
      unit_price, unit_cost, is_by_weight, from_suggestion, store_id,
      shortfall, ordered_quantity
    )
    VALUES (
      v_order_id,
      v_product_id,
      v_item->>'product_name',
      v_needed,
      (v_item->>'unit_price')::NUMERIC,
      COALESCE((v_item->>'unit_cost')::NUMERIC, 0),
      COALESCE((v_item->>'is_by_weight')::BOOLEAN, FALSE),
      COALESCE((v_item->>'from_suggestion')::BOOLEAN, FALSE),
      p_store_id,
      v_shortfall,
      v_needed
    );

    v_total := v_total + v_needed * (v_item->>'unit_price')::NUMERIC;
  END LOOP;

  UPDATE orders SET total = v_total WHERE id = v_order_id;

  RETURN jsonb_build_object(
    'order_id',    v_order_id,
    'total',       v_total,
    'status',      'pending',
    'items_count', jsonb_array_length(p_items)
  );
END;
$function$;

-- #154: checkout público — anon a propósito. Antes dependía del grant implícito
-- de Supabase; desde default_privileges.sql tiene que ser explícito.
GRANT EXECUTE ON FUNCTION public.create_order(UUID, TEXT, TEXT, JSONB, INTEGER, UUID) TO anon, authenticated, service_role;
