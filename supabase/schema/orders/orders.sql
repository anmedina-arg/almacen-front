-- ============================================================================
-- Tabla: orders (+ tipo order_status)
-- Dominio: Orders (#84, spec #81, mapa #74)
-- ============================================================================
-- Verificado contra producción (columns/indexes/policies/constraints/enum)
-- el 2026-08-22. Fuentes: supabase_orders.sql (creación) +
-- supabase_multitenant_schema_expand.sql (store_id) +
-- supabase_clients.sql (client_id — Clients #88 no se descarta hasta que
-- confirme su parte) + supabase_store_scoping_orders.sql (#16, policies
-- scoped por Store).
-- ============================================================================

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'order_status') THEN
    CREATE TYPE order_status AS ENUM ('pending', 'confirmed', 'cancelled');
  END IF;
END$$;

CREATE TABLE IF NOT EXISTS public.orders (
  id            BIGSERIAL PRIMARY KEY,
  user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  status        order_status NOT NULL DEFAULT 'pending',
  total         NUMERIC(12, 2) NOT NULL DEFAULT 0,
  notes         TEXT,
  whatsapp_message TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  confirmed_at  TIMESTAMPTZ,
  confirmed_by  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  client_id     INTEGER REFERENCES public.clients(id) ON DELETE SET NULL,
  store_id      INTEGER NOT NULL REFERENCES public.stores(id),
  -- #193: clave que el cliente genera por intento de envío del checkout.
  -- create_order() la usa para no crear dos pedidos cuando el mismo intento
  -- llega dos veces. NULL = pedido sin clave (POS, integraciones, clientes
  -- viejos): no participa de la deduplicación.
  idempotency_key UUID,
  -- #197 (ADR-0019): foto del nombre y el email de la Cuenta del Comprador
  -- registrado al momento de confirmar el pedido. Los llena create_order() desde
  -- la Cuenta de la sesión, nunca desde datos del navegador. NULL = pedido
  -- anónimo (sin sesión, POS, o anterior a #197); buyer_name NULL con
  -- buyer_email lleno = Cuenta sin nombre cargado. Sobreviven a la eliminación
  -- de la Cuenta (user_id pasa a NULL por ON DELETE SET NULL, la foto no): es el
  -- respaldo para verificar un reclamo posterior. Solo los ve una Store con el
  -- módulo `clientes`; con la flag apagada el servidor los omite (#198).
  buyer_name    TEXT,
  buyer_email   TEXT
);

-- #197: en una base existente las dos columnas se agregan antes con
--   ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS buyer_name TEXT;
--   ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS buyer_email TEXT;
-- (el CREATE TABLE IF NOT EXISTS de arriba no agrega columnas a una tabla que ya
-- existe). Los ~6000 pedidos anteriores quedan con NULL: sin backfill.

-- ── Índices ──────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at ON public.orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON public.orders(user_id);
CREATE INDEX IF NOT EXISTS orders_client_id_idx ON public.orders(client_id);
CREATE INDEX IF NOT EXISTS idx_orders_store_id ON public.orders(store_id);

-- #193: una clave de idempotencia identifica un solo pedido por Store. Parcial
-- porque los pedidos sin clave (NULL) son la mayoría y no deben chocar entre sí.
-- Es el índice que usa el ON CONFLICT de create_order(); en una base existente la
-- columna se agrega antes con ALTER TABLE ... ADD COLUMN IF NOT EXISTS (el CREATE
-- TABLE IF NOT EXISTS de arriba no agrega columnas a una tabla que ya existe).
CREATE UNIQUE INDEX IF NOT EXISTS orders_store_id_idempotency_key_uidx
  ON public.orders(store_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ── Trigger: updated_at ──────────────────────────────────────────────────
-- update_orders_updated_at() es específica de esta tabla (no la genérica
-- update_updated_at_column() compartida por otras — ver Stock/Store). Su
-- función vive en update_orders_updated_at.sql.
DROP TRIGGER IF EXISTS trg_orders_updated_at ON public.orders;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION update_orders_updated_at();

-- ── Trigger: devolver stock al eliminar un pedido pendiente (#164) ───────
-- BEFORE DELETE, con los ítems todavía vivos (el CASCADE sobre order_items
-- corre después). Su función vive en return_stock_on_order_delete.sql.
DROP TRIGGER IF EXISTS trg_return_stock_on_order_delete ON public.orders;
CREATE TRIGGER trg_return_stock_on_order_delete
  BEFORE DELETE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION return_stock_on_order_delete();

-- ── RLS ──────────────────────────────────────────────────────────────────
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

-- El INSERT real de una orden pasa por create_order() (SECURITY DEFINER,
-- bypassea RLS), no por un INSERT directo del cliente — esta policy solo
-- cubre ese camino directo si alguna vez se usa.
DROP POLICY IF EXISTS "Anyone can create orders" ON public.orders;
CREATE POLICY "Anyone can create orders"
  ON public.orders FOR INSERT
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admins can view all orders" ON public.orders;
CREATE POLICY "Admins can view all orders"
  ON public.orders FOR SELECT
  USING (public.is_store_admin(orders.store_id));

DROP POLICY IF EXISTS "Admins can update orders" ON public.orders;
CREATE POLICY "Admins can update orders"
  ON public.orders FOR UPDATE
  USING (public.is_store_admin(orders.store_id))
  WITH CHECK (public.is_store_admin(orders.store_id));

DROP POLICY IF EXISTS "Admins can delete orders" ON public.orders;
CREATE POLICY "Admins can delete orders"
  ON public.orders FOR DELETE
  USING (public.is_store_admin(orders.store_id));

-- El puente permisivo (is_store_admin(NULL) = true) que aplicaba acá se
-- cerró en #22 — is_store_admin() ya no tiene esa rama, y store_id es
-- NOT NULL en esta tabla. Ver ADR-0008 (marcado cerrado).

-- confirm_order/cancel_order son SECURITY DEFINER (bypassean RLS) — la
-- propia función exige admin de la Store de la orden (fix 2026-10-20), y la
-- ruta de API además verifica que la orden sea de la Store de la URL. Ver
-- confirm_order.sql / cancel_order.sql.
