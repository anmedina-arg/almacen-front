import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { assignClient, createOrder, getOrderById, getOrders, updateOrder } from '@/features/orders/services/orderService';
import { getPendingPayments } from '@/features/dashboard/services/dashboardService';

// #199 (spec #195, ADR-0012): el Cliente (lote) pertenece al módulo `clientes`.
// Antes de este ticket el listado de pedidos y el dashboard de pagos pendientes lo
// traían embebido aunque la Store no tuviera el módulo, y solo la pantalla lo
// escondía: una Store podía ver gratis, desde la respuesta de red, lo que se cobra.
// Sin la flag el servidor no manda ni el Cliente ni el `client_id` que lo delata;
// con la flag, todo sigue igual. Mismo patrón y misma opción que el Comprador
// registrado (#198).
const url = process.env.TEST_SUPABASE_URL;
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const hasCredentials = Boolean(url && serviceRoleKey);

describe.skipIf(!hasCredentials)('Cliente (lote) visible solo con clientes (#199)', { timeout: 30_000 }, () => {
  const admin = createClient(url ?? '', serviceRoleKey ?? '');
  const storeIds: number[] = [];
  const productIds: number[] = [];
  const orderIds: number[] = [];

  async function createStore(flags: Record<string, boolean>) {
    const slug = `test-client-vis-${randomUUID().slice(0, 8)}`;
    const { data, error } = await admin.from('stores').insert({ slug, name: slug, feature_flags: flags }).select('id').single();
    expect(error).toBeNull();
    storeIds.push(data!.id);
    const { data: product, error: productError } = await admin
      .from('products')
      .insert({ name: `p-${slug}`, price: 100, image: '', store_id: data!.id, active: false })
      .select('id')
      .single();
    expect(productError).toBeNull();
    productIds.push(product!.id);
    return { storeId: data!.id as number, productId: product!.id as number };
  }

  // Pedido con Cliente (lote) asignado, sin pagos: aparece en pagos pendientes.
  async function orderWithClient(store: { storeId: number; productId: number }) {
    const result = await createOrder(admin, store.storeId, {
      whatsapp_message: 'pedido de prueba #199',
      items: [{ product_id: store.productId, product_name: 'x', quantity: 1, unit_price: 100, is_by_weight: false, from_suggestion: false }],
    });
    orderIds.push(result.order_id);
    await assignClient(admin, store.storeId, result.order_id, { barrio: 'AC1', manzana_lote: 'B07' });
    return result.order_id;
  }

  afterAll(async () => {
    if (!hasCredentials) return;
    if (orderIds.length) {
      await admin.from('order_items').delete().in('order_id', orderIds);
      await admin.from('orders').delete().in('id', orderIds);
    }
    if (productIds.length) {
      await admin.from('product_stock').delete().in('product_id', productIds);
      await admin.from('products').delete().in('id', productIds);
    }
    await admin.from('clients').delete().in('store_id', storeIds);
    if (storeIds.length) await admin.from('stores').delete().in('id', storeIds);
  });

  it('el listado sin clientes no trae el Cliente (lote) ni su client_id', async () => {
    const store = await createStore({ clientes: false });
    const orderId = await orderWithClient(store);

    const order = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: false })).find((o) => o.id === orderId);

    expect(order).toBeDefined();
    expect(order).not.toHaveProperty('client');
    expect(order).not.toHaveProperty('client_id');
  });

  it('el listado con clientes sigue trayendo el Cliente (lote)', async () => {
    const store = await createStore({ clientes: true });
    const orderId = await orderWithClient(store);

    const order = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: true })).find((o) => o.id === orderId);

    expect(order).toMatchObject({ client: { display_code: 'AC1-B07' } });
    expect(order?.client_id).toEqual(expect.any(Number));
  });

  it('el detalle sin clientes no trae el client_id; con clientes sí', async () => {
    const store = await createStore({ clientes: true });
    const orderId = await orderWithClient(store);

    const off = await getOrderById(admin, store.storeId, orderId, { costsEnabled: false, clientesEnabled: false });
    const on = await getOrderById(admin, store.storeId, orderId, { costsEnabled: false, clientesEnabled: true });

    expect(off).not.toHaveProperty('client_id');
    expect(on?.client_id).toEqual(expect.any(Number));
  });

  it('la respuesta del PUT sin clientes tampoco trae el client_id', async () => {
    const store = await createStore({ clientes: false });
    const orderId = await orderWithClient(store);

    const off = await updateOrder(admin, store.storeId, orderId, { notes: 'sin módulo' }, { clientesEnabled: false });
    const on = await updateOrder(admin, store.storeId, orderId, { notes: 'con módulo' }, { clientesEnabled: true });

    expect(off).not.toHaveProperty('client_id');
    expect(on.client_id).toEqual(expect.any(Number));
  });

  it('pagos pendientes sin clientes no trae el Cliente (lote); con clientes sí', async () => {
    const store = await createStore({ pagos: true, clientes: false });
    const orderId = await orderWithClient(store);

    const off = (await getPendingPayments(admin, store.storeId, 1, { costsEnabled: false, clientesEnabled: false })).orders.find((o) => o.id === orderId);
    const on = (await getPendingPayments(admin, store.storeId, 1, { costsEnabled: false, clientesEnabled: true })).orders.find((o) => o.id === orderId);

    expect(off).toBeDefined();
    expect(off).not.toHaveProperty('client');
    expect(off).not.toHaveProperty('client_id');
    expect(on).toMatchObject({ client: { display_code: 'AC1-B07' } });
  });

  it('un pedido sin Cliente asignado sigue funcionando igual en las dos configuraciones', async () => {
    const store = await createStore({ clientes: false });
    const result = await createOrder(admin, store.storeId, {
      whatsapp_message: 'sin cliente',
      items: [{ product_id: store.productId, product_name: 'x', quantity: 1, unit_price: 100, is_by_weight: false, from_suggestion: false }],
    });
    orderIds.push(result.order_id);

    const off = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: false })).find((o) => o.id === result.order_id);
    const on = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: true })).find((o) => o.id === result.order_id);

    expect(off).toMatchObject({ id: result.order_id, status: 'pending' });
    expect(on).toMatchObject({ id: result.order_id, client: null });
  });
});
