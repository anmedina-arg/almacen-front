# Dominio: Orders

Ciclo de vida del pedido: creación (con descuento de stock), confirmación,
cancelación (con devolución de stock), eliminación (devuelve stock solo si
estaba pendiente, #164), edición de ítems, historial de precio/costo. Consolidado en #84 (spec #81, mapa #74).

## Tablas

| Archivo | Qué es |
|---|---|
| `orders.sql` | La orden en sí (incluye el tipo `order_status`). `idempotency_key` (#193): clave de idempotencia del checkout, con índice único parcial `(store_id, idempotency_key)`; en una base existente la columna se agrega aparte con `ALTER TABLE`. `buyer_name` / `buyer_email` (#197, ADR-0019): foto del nombre y email del Comprador registrado al comprar; sobreviven a la eliminación de la Cuenta; en una base existente se agregan aparte con `ALTER TABLE`. `client_id` (FK a `clients`) y `store_id` los agregaron migraciones de otros dominios — ver "Archivos compartidos" abajo. |
| `order_items.sql` | Ítems de una orden. `unit_cost`/`from_suggestion` los agregaron migraciones de otros dominios — ídem. `shortfall` (#160): Faltante al crear el pedido, NULL sin Control de stock. `ordered_quantity` (#162): cantidad pedida al crear el pedido, para mostrar "pidió 3, había 1" aunque después se edite. Las ediciones no tocan ninguna de las dos. |
| `order_payments.sql` | Método(s) de pago de una orden (efectivo/transferencia). |
| `product_price_history.sql` | Historial append-only de precio/costo — alimentado por `log_price_change` (ver abajo), no por escritura directa. Su policy de lectura no está scoped por Store — ver Gaps conocidos. |
| `order_item_variedades.sql` | Variedades elegidas por línea de Producto Surtido (#95). Depende del dominio Familias/Variedades (#92) — `variedad_id` es FK nullable a `variedades`, `variedad_name` es un snapshot congelado que sobrevive a que la Variedad se deshabilite o se borre. |

## Flujo de creación de un pedido (`create_order`)

Paso a paso, todo dentro de una sola transacción (todo-o-nada — si un paso
falla, se revierte todo lo anterior, incluidos los descuentos de stock ya
aplicados a otros ítems del mismo pedido):

1. Crea la fila de `orders` en estado `pending`, total provisorio en 0.
2. Por cada ítem del carrito: llama a `reserve_order_stock()` (ver
   "Funciones auxiliares" abajo) para descontar stock del producto
   (combo-aware, no-op si la Store no trackea stock). Nunca rechaza (#160,
   ADR-0016): si no alcanza descuenta igual, el stock puede quedar
   negativo, y devuelve el Faltante del ítem.
3. Inserta el `order_item` (producto, cantidad, precio/costo snapshot, si
   vino de una recomendación, Faltante en `shortfall`, cantidad pedida en
   `ordered_quantity`) y acumula el total.
4. Graba el total real y devuelve el id del pedido.

## Funciones RPC (llamadas desde la API)

| Archivo | Qué hace |
|---|---|
| `create_order.sql` | Crea la orden + ítems, descuenta stock (combo-aware). Ya resuelta en #49 — reubicada sin re-verificar. Desde #97: si la Store tiene `stock:false` (`is_stock_tracked()`, dominio Stock), no chequea ni descuenta — todo producto se trata como siempre disponible. Desde #193: acepta `p_idempotency_key` y, si esa clave ya tiene pedido en la Store, devuelve ese pedido (`deduplicated: true`) sin crear otro ni tocar stock; la clave vive en `orders.idempotency_key` con índice único parcial `(store_id, idempotency_key)`. Desde #197 guarda al Comprador registrado: acepta `p_user_id` solo si coincide con `auth.uid()` (si no, el pedido queda anónimo, nunca se rechaza) y copia nombre y email de la Cuenta a `orders.buyer_name`/`buyer_email`; se registra siempre, sin mirar flags. Firma sin cambios. Desde #73: el chequeo+descuento por línea vive en `reserve_order_stock()`, no inline (ver "Flujo" arriba y "Funciones auxiliares" abajo). |
| `confirm_order.sql` | Pasa una orden `pending` a `confirmed`. No estaba en el AC original de #84 — se agregó al notar que vivía en el mismo archivo fuente que `cancel_order`, para no dejarla huérfana. Desde #155 `confirmed_by` es siempre `auth.uid()` para quien no es `service_role`: `p_confirmed_by` NULL o igual al usuario se resuelve a su usuario y cualquier otro UUID es `Forbidden`. |
| `cancel_order.sql` | Cancela una orden, devuelve stock (combo-aware) vía `return_order_stock()` (#73). Desde #97: no devuelve stock si `stock:false` para esa Store — mismo criterio que `create_order`. |
| `add_order_item_variedades.sql` | Paso posterior a `create_order()` (#95) — guarda las Variedades elegidas por línea de Producto Surtido. A propósito NO modifica `create_order()`: correlaciona los `order_items` recién creados por orden de inserción (`ORDER BY id`), ya que `create_order()` no devuelve sus ids. Best-effort: si falla, la orden ya quedó creada igual. Desde #154 sigue abierta a `anon` (la llama el checkout) pero solo acepta un pedido `pending`, creado hace menos de 10 minutos y sin Variedades todavía: antes servía para sumar Variedades a cualquier pedido existente conociendo `order_id` + `store_id`. |

`confirm_order`/`cancel_order` son `SECURITY DEFINER` sin `p_store_id` — desde el fix de seguridad del 2026-10-20 la propia función exige `is_store_admin()` de la Store de la orden (salvo `service_role`) y `anon` no tiene EXECUTE; la ruta de API además verifica, antes de invocar el RPC, que la orden pertenezca a la Store de la URL.

## Funciones auxiliares (no son RPC ni trigger)

| Archivo | Qué hace |
|---|---|
| `reserve_order_stock.sql` | Descuenta (con lock) el stock de una línea de pedido, combo-aware, y devuelve su Faltante respecto de lo Disponible (`get_available_stock()`, dominio Stock). Desde #160 nunca rechaza: el stock puede quedar negativo, y un producto/componente sin fila se crea en negativo. Qué hacer con el Faltante lo decide el caller. Extraída en #73 — vivía duplicada, con variantes, en `create_order()` y `adjust_stock_on_item_update()`. |
| `return_order_stock.sql` | Inverso de `reserve_order_stock()` — devuelve stock de una línea, combo-aware, siempre "exitoso". Extraída en #73 — vivía duplicada en `cancel_order()`, `adjust_stock_on_item_update()` (rama de baja) y `return_stock_on_item_delete()`. |

Ambas son no-op (sin locks) si la Store no trackea stock (`is_stock_tracked()`) — encapsulan ahí el chequeo que antes repetían las 4 funciones por separado. Sin `SECURITY DEFINER`, y con `REVOKE EXECUTE ... FROM PUBLIC, anon` desde #154: solo se llaman desde adentro de otras funciones de este dominio, nunca directo desde la API (mismo criterio que `is_stock_tracked()`/`get_combo_effective_stock()`, dominio Stock/Combos).

## Funciones trigger (no se llaman directo)

| Archivo | Cuándo dispara |
|---|---|
| `validate_order_item_store.sql` | Al INSERT/UPDATE de `product_id`/`store_id` en `order_items` — rechaza si el producto no pertenece a esa Store (#103, incidente en producción: nada lo impedía antes). |
| `recalculate_order_total.sql` | Al INSERT/UPDATE/DELETE en `order_items` — recalcula `orders.total`. |
| `update_orders_updated_at.sql` | Al UPDATE en `orders`. |
| `adjust_stock_on_item_update.sql` | Al UPDATE de `quantity` en `order_items` (orden `pending`) — ajusta stock por la diferencia, combo-aware, vía `reserve_order_stock()`/`return_order_stock()` (#73). Desde #97: no-op si `stock:false` para esa Store. Desde #161 nunca rechaza: una suba que no alcanza descuenta igual, y no toca el Faltante del ítem (es la foto de la creación del pedido). |
| `return_stock_on_item_delete.sql` | Al DELETE en `order_items` (orden `pending`) — devuelve stock vía `return_order_stock()` (#73), combo-aware. Desde #97: no-op si `stock:false` para esa Store. Desde #164: si la orden ya no existe (cascade de un DELETE sobre `orders`) no devuelve nada — antes devolvía en cualquier estado y duplicaba el stock de un pedido cancelado. |
| `return_stock_on_order_delete.sql` | Al DELETE en `orders` (BEFORE, con los ítems todavía vivos) — si la orden está `pending`, devuelve el stock de cada ítem vía `return_order_stock()`, combo-aware: eliminar un pendiente equivale a cancelarlo y borrarlo (#164). Confirmado y cancelado no mueven stock. No-op si `stock:false`. |
| `sync_order_items_unit_cost.sql` | Al cargar o cambiar el costo de un producto — sincroniza `order_items.unit_cost` en pedidos con `unit_cost = 0`. Desde #189 dispara sobre `product_costs` (ya no sobre `products.cost`, que se borró); el `CREATE TRIGGER` vive en `supabase/schema/products/product_costs.sql`. |
| `set_order_item_unit_cost.sql` | BEFORE INSERT en `order_items` (#189): fija el `unit_cost` del ítem desde `product_costs`, normalizado por el precio efectivo, cuando el ítem llega sin costo. Corre `SECURITY DEFINER` porque el checkout público crea pedidos con la sesión del visitante, que no puede leer el Costo. |
| `log_price_change.sql` | Al INSERT/UPDATE en `products` — registra en `product_price_history`. Mismo caso: el `CREATE TRIGGER` vive en `supabase/schema/products/products.sql`. Setea `store_id` desde `NEW.store_id` (#46) — antes no lo seteaba, dejando cada cambio de precio real con `store_id NULL`. |

## Archivos compartidos entre dominios

Ninguno de estos se descarta hasta que el otro dominio confirme su parte:

- **`supabase_combos.sql`** (Combos, #86 — ✅ completado) — de acá se extrajeron las versiones combo-aware de `cancel_order`/`adjust_stock_on_item_update`/`return_stock_on_item_delete`. #86 extrajo `combo_components`/`sync_combo_cost`/`get_combo_effective_stock`, último dominio en confirmar su parte — este archivo se archivó completo en #86.
- **`supabase_pricing.sql`** (Products, #85 — ✅ completado) — de acá se extrajo `product_price_history`, `log_price_change`, `sync_order_items_unit_cost`, columna `order_items.unit_cost`. #85 extrajo la columna `products.cost` que faltaba — este archivo puede archivarse ahora que ambos dominios confirmaron su parte.
- **`supabase_recommendations.sql`** (Recomendaciones, #90 — ✅ completado) — de acá se extrajo la columna `order_items.from_suggestion`. #90 extrajo `product_affinity`, `category_affinity_rules`, `get_recommendations`, `refresh_product_affinity` — este archivo (y sus dos fixes) se archivaron completos en #90.
- **`supabase_clients.sql`** (Clients, #88 — ✅ completado) — de acá se extrajo la columna `orders.client_id`. #88 extrajo la tabla `clients` en sí y sus policies — este archivo se archivó completo en #88.
- **`supabase_fix_super_admin_remaining_policies.sql`** (fix pre-existente, 2026-08-19, toca 6 tablas de 3 dominios — ✅ completado) — de acá se extrajo la policy vigente de `product_price_history` (reconoce `super_admin` además de `admin`). Sus partes de `product_stock`/`stock_movement_log` ya estaban muertas (superseded por #83), y las de `combo_components`/`clients`/`category_affinity_rules` fueron extraídas por #18/#88/#90 respectivamente — último dominio en confirmar (#90), archivo archivado completo.
- **`supabase_store_scoping_orders.sql`** (#16, Clients #88 — ✅ completado) — de acá se extrajeron las policies de `orders`/`order_items`/`order_payments`. #88 extrajo los índices únicos `clients_unique_lot`/`clients_unique_otros_sin_desc` que faltaban — este archivo se archivó completo en #88.

## Gaps conocidos, no corregidos acá

- `product_price_history`: su policy de lectura no filtra por `is_store_admin(store_id)`, a pesar de tener `store_id` con FK e índice propios — chequea rol global (`admin`/`super_admin`). Mismo tipo de gap que `get_avg_stock_per_product`/`get_stock_value_per_day` en el dominio Stock.
- `order_item_variedades` (#95): se llena best-effort desde `POST /api/orders`, en un segundo paso después de `create_order()` (a propósito, ver `add_order_item_variedades.sql`). Si ese segundo paso falla, la orden queda creada igual pero sin el detalle de Variedades de esa línea — no hay reintento automático ni alerta; el caller solo loguea el error. Aceptado a cambio de no acoplar el checkout core (#73) a este detalle.
