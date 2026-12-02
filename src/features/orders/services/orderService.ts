import type { SupabaseClient } from '@supabase/supabase-js';
import type { Order, OrderWithItems, OrderItem, OrderStatus } from '@/features/admin/types/order.types';
import type { Client } from '@/features/admin/types/client.types';
import type { OrderPayment } from '@/features/admin/types/payment.types';
import type { CreateOrderSchemaInput, UpdateOrderSchemaInput, AddOrderItemSchemaInput, UpdateOrderItemSchemaInput } from '../schemas/orderSchemas';
import type { SetPaymentsSchema } from '../schemas/paymentSchemas';
import type { AssignClientSchema } from '../schemas/clientSchemas';
import { NotFoundError, ValidationError } from '@/lib/api/errors';
import { omitItemCost, orderCostFields, type CostCoverage } from '../utils/orderMargin';
import { NO_COSTS, type CostOptions } from '@/lib/store/costOptions';
import { omitClientesData, type ClientesOptions } from '@/lib/store/clientesOptions';

/** Opciones de lectura de un pedido: módulos `costos` (#186) y `clientes` (#198, ADR-0019). */
type OrderReadOptions = CostOptions & ClientesOptions;

/**
 * Service de Orders (#119 núcleo + #120 items/payments/client) — ver
 * ADR-0013, mismo patrón que productService.ts. Cada función recibe
 * storeId explícito. POS (#121) sigue llamando a create_order() por su
 * cuenta, sin pasar por acá todavía.
 */

/**
 * Costo y margen de un pedido (#186): solo con el módulo `costos`. Sin él la
 * respuesta no trae `total_cost`, `margin`, `margin_pct` ni `cost_coverage`.
 */
type OrderWithMargin = Order & {
  total_cost?: number | null;
  margin?: number | null;
  margin_pct?: number | null;
  cost_coverage?: CostCoverage;
  has_pending_shortfall: boolean;
};

type ListedOrderItem = { unit_cost?: number; unit_price: number; subtotal: number; product_name: string; shortfall: number | null };

export async function getOrders(
  supabase: SupabaseClient,
  storeId: number,
  options: OrderReadOptions = NO_COSTS
): Promise<OrderWithMargin[]> {
  // El Cliente (lote) se pide solo con `clientes` (#199). Tipado como string a propósito: el parser
  // de tipos de supabase-js no resuelve un select armado con un fragmento condicional.
  const clientsEmbed: string = options.clientesEnabled ? 'clients(id, barrio, manzana_lote, display_code, created_at), ' : '';
  const { data, error } = await supabase
    .from('orders')
    // Trae los ítems en la misma query (evita un segundo round-trip que
    // pueda fallar/devolver vacío de forma independiente del principal).
    .select(`*, order_items(${options.costsEnabled ? 'unit_cost, ' : ''}unit_price, subtotal, product_name, shortfall), ${clientsEmbed}order_payments(id, method, amount)`)
    .eq('store_id', storeId)
    .order('created_at', { ascending: false });

  if (error) throw new Error(error.message);

  // Margen por orden a partir de sus ítems anidados, solo con el módulo `costos`
  // y solo con los ítems que tienen costo registrado (ver computeOrderMargin).
  return ((data ?? []) as unknown as Record<string, unknown>[]).map((order) => {
    const { order_items, clients: client, order_payments, ...orderFields } = order;
    const items = (order_items as unknown as ListedOrderItem[]) ?? [];
    const product_names = items.map((i) => i.product_name).filter(Boolean);
    const costFields = orderCostFields(items, options.costsEnabled);
    // Marca "con faltante" (#162): solo pendientes, que es cuando el Store
    // admin todavía tiene que resolverlo. El Faltante en sí queda en el
    // detalle en cualquier estado. Sin Control de stock shortfall es NULL.
    const has_pending_shortfall = orderFields.status === 'pending' && items.some((i) => Number(i.shortfall) > 0);
    // Sin `clientes` ni el Cliente (lote) ni su client_id salen del servidor (#198, #199).
    return { ...omitClientesData(orderFields, options), ...costFields, ...(options.clientesEnabled ? { client: client ?? null } : {}), order_payments: order_payments ?? [], product_names, has_pending_shortfall } as OrderWithMargin;
  });
}

export async function getOrderById(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  options: OrderReadOptions = NO_COSTS
): Promise<OrderWithItems | null> {
  const { data, error } = await supabase
    .from('orders')
    // order_item_variedades (#95): Variedades elegidas por línea de
    // Producto Surtido, si corresponde.
    .select('*, order_items(*, order_item_variedades(id, variedad_id, variedad_name))')
    .eq('id', orderId)
    .eq('store_id', storeId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  const found = (data as unknown as OrderWithItems) ?? null;
  if (!found) return null;
  // Sin `clientes` la Cuenta, la foto del Comprador registrado y el Cliente (lote) no salen (#198, #199).
  const order = omitClientesData(found, options);
  if (options.costsEnabled) return order;
  return { ...order, order_items: order.order_items.map((item) => omitItemCost(item) as OrderItem) };
}

export async function createOrder(
  supabase: SupabaseClient,
  storeId: number,
  input: CreateOrderSchemaInput,
  // buyerId (#197, ADR-0019): solo el checkout del catálogo lo pasa; el POS no, y por eso sus
  // pedidos quedan anónimos. create_order() lo valida contra auth.uid(), no confía en el llamador.
  options: { buyerId?: string | null } = {}
): Promise<{ order_id: number; total: number; status: string; items_count: number; deduplicated?: boolean }> {
  const { notes, whatsapp_message, items, idempotency_key } = input;

  // El cliente solo manda unit_price (normalizado a precio-por-unidad-base en el carrito).
  // unit_cost lo fija la base al insertar el ítem (trigger set_order_item_unit_cost, #189): el
  // Costo ya no es público, y este checkout corre con la sesión del visitante, que no lo puede
  // leer. Un product_id de otra Store o inexistente queda con unit_cost 0.
  const { data, error } = await supabase.rpc('create_order', {
    p_user_id: options.buyerId ?? null,
    p_notes: notes || null,
    p_whatsapp_message: whatsapp_message,
    // price=0 (ej. promocional/regalo con costo real cargado) -> unit_cost 0, no el costo real
    // (decidido en #121, ahora lo resuelve el trigger).
    p_items: items.map((item) => ({
      product_id: item.product_id,
      product_name: item.product_name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      is_by_weight: item.is_by_weight,
      from_suggestion: item.from_suggestion ?? false,
    })),
    p_store_id: storeId,
    // #193: con clave repetida create_order() devuelve el pedido ya creado en
    // vez de crear otro. Sin clave (POS, clientes viejos) se comporta como antes.
    p_idempotency_key: idempotency_key ?? null,
  });

  // create_order() ya no rechaza por stock (#160, ADR-0016): un ítem que
  // pide de más se registra con su Faltante. Un error acá no es de stock.
  if (error) {
    throw new Error(error.message);
  }

  // Producto Surtido (#95): paso adicional posterior a create_order(), a
  // propósito no forma parte de su cuerpo (#73). Best-effort — la orden ya
  // quedó creada completa arriba; un fallo acá solo se loguea, no rompe la
  // respuesta al caller. p_selections viaja en el mismo orden que items
  // (sin reordenar/filtrar), que es el mismo orden en el que create_order()
  // insertó los order_items correspondientes.
  const orderId = (data as { order_id?: number } | null)?.order_id;
  // #193: con la clave repetida el pedido ya existe y este paso ya corrió (o
  // está corriendo) en la request que lo creó: repetirlo acá podría duplicar las
  // Variedades, porque add_order_item_variedades() chequea y escribe sin lock.
  // Lo único que se pierde es el caso de que aquella request muera justo entre
  // create_order() y este paso, y ahí el pedido igual queda completo salvo el
  // detalle de Variedades (ya es best-effort, ver arriba).
  const deduplicated = (data as { deduplicated?: boolean } | null)?.deduplicated === true;
  if (orderId != null && !deduplicated) {
    const { error: variedadesError } = await supabase.rpc('add_order_item_variedades', {
      p_order_id: orderId,
      p_store_id: storeId,
      p_selections: items.map((item) => item.variedades ?? []),
    });
    if (variedadesError) {
      console.error(
        '[createOrder] RPC add_order_item_variedades error (orden ya creada, solo falta el detalle de Variedades):',
        JSON.stringify(variedadesError, null, 2)
      );
    }
  }

  return data;
}

export async function updateOrder(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  updates: UpdateOrderSchemaInput,
  options: ClientesOptions = {}
): Promise<Order> {
  const { data, error } = await supabase
    .from('orders')
    .update(updates)
    .eq('id', orderId)
    .eq('store_id', storeId)
    .select()
    .single();

  if (error) {
    if (error.code === 'PGRST116') throw new NotFoundError('Orden no encontrada');
    throw new Error(error.message);
  }
  // La respuesta es la fila completa: sin `clientes` también omite al Comprador registrado y al Cliente (#198, #199).
  return omitClientesData(data, options);
}

/**
 * Borra un pedido y devuelve lo que la ruta necesita para invalidar la
 * caché de stock del catálogo (#163): el estado que tenía y los product_id
 * de sus ítems.
 *
 * Los ítems se leen ANTES del DELETE porque order_items se elimina en
 * cascada y después ya no hay nada que consultar — mismo motivo por el que
 * cancel/route.ts hace su propio lookup (allí no tira si falla, porque la
 * cancelación ya se aplicó; acá sí, porque todavía no se borró nada). Un
 * ítem agregado o quitado entre esa lectura y el DELETE queda a lo sumo
 * con su tag sin invalidar — tolerable según ADR-0014.
 *
 * El estado sale del RETURNING del propio DELETE, no de una lectura
 * previa: es exactamente la fila que vio el trigger, así que no hay
 * ventana para que un PUT cambie el status en el medio (code review de
 * #163). Stock (#164, trigger return_stock_on_order_delete): solo un pedido
 * *pendiente* devuelve el stock que descontó al crearse (equivale a
 * cancelar y borrar). Confirmado y cancelado no mueven stock — el cancelado
 * ya lo devolvió al cancelar. Por eso la ruta solo invalida si `status` era
 * 'pending'.
 */
export async function deleteOrder(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number
): Promise<{ status: OrderStatus; productIds: number[] }> {
  const { data: items, error: itemsError } = await supabase.from('order_items').select('product_id').eq('order_id', orderId);
  if (itemsError) throw new Error(itemsError.message);
  const productIds = (items ?? [])
    .map((item) => item.product_id)
    .filter((productId): productId is number => productId != null);

  // Sin .select(), un id de otra Store hubiera devuelto éxito sin borrar
  // nada (0 filas afectadas, sin error) — silencioso.
  const { data, error } = await supabase
    .from('orders')
    .delete()
    .eq('id', orderId)
    .eq('store_id', storeId)
    .select('id, status')
    .overrideTypes<{ id: number; status: OrderStatus }[], { merge: false }>();

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new NotFoundError('Orden no encontrada');

  return { status: data[0].status, productIds };
}

export async function confirmOrder(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  confirmedBy: string | null
): Promise<{ order_id: number; status: string; confirmed_at: string; confirmed_by: string | null }> {
  // confirm_order es SECURITY DEFINER y bypassea RLS. La función exige ser
  // admin de la Store de la orden, pero no de *esta* Store (la de la URL):
  // un admin de varias Stores pasaría el chequeo del RPC con una orden
  // ajena a la ruta — por eso se verifica acá, antes de invocarlo.
  await assertOrderInStore(supabase, storeId, orderId);

  // #155: confirmedBy tiene que ser el usuario de la sesión (la ruta manda
  // ctx.userId). Con un cliente de usuario, la función guarda auth.uid() si
  // llega NULL y rechaza con Forbidden cualquier otro UUID; solo el
  // service_role puede registrar a otra persona.
  const { data, error } = await supabase.rpc('confirm_order', {
    p_order_id: orderId,
    p_confirmed_by: confirmedBy,
  });

  if (error) {
    if (error.message.includes('not found')) throw new NotFoundError('Orden no encontrada');
    if (error.message.includes('not pending')) throw new ValidationError('Solo se pueden confirmar ordenes pendientes');
    throw new Error(error.message);
  }
  return data;
}

export async function cancelOrder(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number
): Promise<{ order_id: number; status: string; items_returned: number }> {
  // cancel_order es SECURITY DEFINER — mismo motivo que confirmOrder.
  await assertOrderInStore(supabase, storeId, orderId);

  const { data, error } = await supabase.rpc('cancel_order', { p_order_id: orderId });

  if (error) {
    if (error.message.includes('not found')) throw new NotFoundError('Orden no encontrada');
    if (error.message.includes('already cancelled')) throw new ValidationError('La orden ya está cancelada');
    throw new Error(error.message);
  }
  return data;
}

/**
 * Chequeo compartido "¿esta orden existe y es de esta Store?" — usado por
 * confirm/cancel/payments/client (solo existencia) y assertOrderIsPending
 * (existencia + status). Extraído en el code review de #120: vivía
 * copiado, sin variar, en 5 funciones distintas de este archivo.
 */
async function assertOrderInStore(supabase: SupabaseClient, storeId: number, orderId: number): Promise<{ id: number; status: string }> {
  const { data: order } = await supabase.from('orders').select('id, status').eq('id', orderId).eq('store_id', storeId).maybeSingle();
  if (!order) throw new NotFoundError('Orden no encontrada');
  return order;
}

async function assertOrderIsPending(supabase: SupabaseClient, storeId: number, orderId: number): Promise<void> {
  const order = await assertOrderInStore(supabase, storeId, orderId);
  if (order.status !== 'pending') throw new ValidationError('Solo se pueden editar ordenes pendientes');
}

export async function addOrderItem(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  input: AddOrderItemSchemaInput,
  options: CostOptions = NO_COSTS
): Promise<OrderItem> {
  // #103: el producto tiene que pertenecer a esta Store — el trigger
  // validate_order_item_store ya lo bloquearía a nivel de base, pero acá
  // cortamos antes con un mensaje claro en vez de un 500 genérico. En
  // paralelo con el chequeo de la orden (independientes entre sí) —
  // code review de #120.
  const [, productResult] = await Promise.all([
    assertOrderIsPending(supabase, storeId, orderId),
    supabase.from('products').select('id').eq('id', input.product_id).eq('store_id', storeId).maybeSingle(),
  ]);
  if (!productResult.data) throw new ValidationError('Producto no encontrado en esta Store');

  // unit_cost lo fija la base al insertar el ítem (trigger set_order_item_unit_cost, #189).
  const { data, error } = await supabase
    .from('order_items')
    .insert({
      order_id: orderId,
      product_id: input.product_id,
      product_name: input.product_name,
      quantity: input.quantity,
      unit_price: input.unit_price,
      is_by_weight: input.is_by_weight,
      store_id: storeId,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return options.costsEnabled ? data : (omitItemCost(data) as OrderItem);
}

export async function updateOrderItem(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  itemId: number,
  input: UpdateOrderItemSchemaInput,
  options: CostOptions = NO_COSTS
): Promise<OrderItem> {
  // Recalcula unit_cost desde el costo vigente del producto (corrige ítems
  // agregados sin costo en su momento). En paralelo con el chequeo de la
  // orden (independientes entre sí) — code review de #120.
  const [, existingItemResult] = await Promise.all([
    assertOrderIsPending(supabase, storeId, orderId),
    supabase.from('order_items').select('product_id, unit_price').eq('id', itemId).eq('order_id', orderId).maybeSingle(),
  ]);
  const existingItem = existingItemResult.data;

  let unit_cost: number | undefined;
  if (existingItem) {
    // El costo sale de product_costs (#189): sin fila es "sin costo registrado" y el ítem queda en 0.
    const [{ data: product }, { data: costRow }] = await Promise.all([
      supabase.from('products').select('price:effective_price').eq('id', existingItem.product_id).eq('store_id', storeId).maybeSingle(),
      supabase.from('product_costs').select('cost').eq('product_id', existingItem.product_id).eq('store_id', storeId).maybeSingle(),
    ]);
    if (product && Number(product.price) > 0) {
      const effectiveUnitPrice = input.unit_price ?? existingItem.unit_price;
      unit_cost = effectiveUnitPrice * (Number(costRow?.cost ?? 0) / Number(product.price));
    } else {
      unit_cost = 0;
    }
  }

  // Si esto sube la cantidad, adjust_stock_on_item_update() (trigger, #73)
  // descuenta la diferencia aunque no alcance: desde #161 la edición no
  // rechaza por stock (ADR-0016).
  const { data, error } = await supabase
    .from('order_items')
    .update({ ...input, ...(unit_cost !== undefined && { unit_cost }) })
    .eq('id', itemId)
    .eq('order_id', orderId)
    .select()
    .single();

  if (error) {
    if (error.code === 'PGRST116') throw new NotFoundError('Item no encontrado');
    throw new Error(error.message);
  }
  return options.costsEnabled ? data : (omitItemCost(data) as OrderItem);
}

/**
 * Devuelve el product_id del item borrado (#146, spec #139) — return_stock_on_item_delete
 * ya devuelve stock real al confirmar el borrado; el caller lo necesita
 * para invalidar el cache de stock de ese producto sin una query aparte
 * (.select() después de .delete() en la misma llamada).
 */
export async function removeOrderItem(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  itemId: number
): Promise<{ product_id: number | null } | null> {
  await assertOrderIsPending(supabase, storeId, orderId);

  const { data, error } = await supabase
    .from('order_items')
    .delete()
    .eq('id', itemId)
    .eq('order_id', orderId)
    .select('product_id')
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function setPayments(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  payments: SetPaymentsSchema['payments']
): Promise<OrderPayment[]> {
  await assertOrderInStore(supabase, storeId, orderId);

  // Replace: borrar todo e insertar de nuevo — operación admin-only, no
  // necesita una transacción real (RPC) para este volumen (0-2 filas).
  const { error: deleteError } = await supabase.from('order_payments').delete().eq('order_id', orderId);
  if (deleteError) throw new Error(deleteError.message);

  const { data, error: insertError } = await supabase
    .from('order_payments')
    .insert(payments.map((p) => ({ order_id: orderId, method: p.method, amount: p.amount ?? null, store_id: storeId })))
    .select('id, order_id, method, amount, created_at');

  if (insertError) throw new Error(insertError.message);
  return data;
}

export async function deletePayment(supabase: SupabaseClient, storeId: number, orderId: number, paymentId: number): Promise<void> {
  await assertOrderInStore(supabase, storeId, orderId);

  const { error: deleteError } = await supabase.from('order_payments').delete().eq('id', paymentId).eq('order_id', orderId);
  if (deleteError) throw new Error(deleteError.message);

  // Si queda un pago, se le limpia el monto (ahora cubre el total completo).
  const { error: clearError } = await supabase.from('order_payments').update({ amount: null }).eq('order_id', orderId);
  if (clearError) throw new Error(clearError.message);
}

export async function assignClient(
  supabase: SupabaseClient,
  storeId: number,
  orderId: number,
  input: AssignClientSchema
): Promise<{ id: number; client_id: number; client: Client }> {
  const { barrio, manzana_lote } = input;

  await assertOrderInStore(supabase, storeId, orderId);

  // Find-or-create, scoped a esta Store — barrio + manzana_lote no son
  // globalmente únicos entre Stores distintas. Partial unique indexes no
  // se pueden usar con upsert onConflict, de ahí el select-then-insert.
  let findQuery = supabase.from('clients').select('id, barrio, manzana_lote, display_code, created_at').eq('barrio', barrio).eq('store_id', storeId);
  findQuery = barrio === 'otros'
    ? (manzana_lote ? findQuery.eq('manzana_lote', manzana_lote) : findQuery.is('manzana_lote', null))
    : findQuery.eq('manzana_lote', manzana_lote!);

  const { data: existing, error: findError } = await findQuery.maybeSingle();
  if (findError) throw new Error(findError.message);

  let client: Client;
  if (existing) {
    client = existing;
  } else {
    const { data: created, error: insertError } = await supabase
      .from('clients')
      .insert({ barrio, manzana_lote: manzana_lote ?? null, store_id: storeId })
      .select('id, barrio, manzana_lote, display_code, created_at')
      .single();
    if (insertError) throw new Error(insertError.message);
    client = created;
  }

  const { data: updatedOrder, error: updateError } = await supabase
    .from('orders')
    .update({ client_id: client.id })
    .eq('id', orderId)
    .eq('store_id', storeId)
    .select('id, client_id')
    .single();
  if (updateError) throw new Error(updateError.message);

  return { ...updatedOrder, client };
}

export async function unassignClient(supabase: SupabaseClient, storeId: number, orderId: number): Promise<void> {
  // Mismo comportamiento que antes de #120: sin chequeo previo de
  // existencia — un orderId de otra Store no matchea el .eq('store_id'),
  // 0 filas afectadas sin error, "éxito" silencioso. No es parte de este
  // ticket cambiarlo.
  const { error } = await supabase.from('orders').update({ client_id: null }).eq('id', orderId).eq('store_id', storeId);
  if (error) throw new Error(error.message);
}
