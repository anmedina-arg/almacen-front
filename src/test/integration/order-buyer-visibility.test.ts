import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import {
  assignClient,
  createOrder,
  getOrderById,
  getOrders,
  updateOrder,
} from '@/features/orders/services/orderService';
import { getPendingPayments } from '@/features/dashboard/services/dashboardService';
import { getClientesEnabled } from '@/lib/store/getClientesEnabled';

// #198 (spec #195, ADR-0019 y ADR-0012): el Comprador registrado se guarda
// siempre (#197), pero solo lo ve una Store con el módulo `clientes`. Sin la
// flag, el servidor ni siquiera manda la Cuenta (user_id) ni la foto de nombre y
// email: si solo se escondieran en pantalla, una Store podría ver gratis, desde
// la respuesta de red, lo que se cobra. Mismo patrón que el Costo con `costos`.
//
// Los servicios se llaman con service_role: acá se prueba la regla de la flag,
// no RLS (el aislamiento por Store de orders lo cubre store-scoping-orders.test.ts).
const url = process.env.TEST_SUPABASE_URL;
const anonKey = process.env.TEST_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const hasCredentials = Boolean(url && anonKey && serviceRoleKey);

describe.skipIf(!hasCredentials)('Comprador registrado visible solo con clientes (#198)', { timeout: 30_000 }, () => {
  const admin = createClient(url ?? '', serviceRoleKey ?? '');
  const storeIds: number[] = [];
  const productIds: number[] = [];
  const orderIds: number[] = [];
  const userIds: string[] = [];

  async function createStore(flags: Record<string, boolean>) {
    const slug = `test-buyer-vis-${randomUUID().slice(0, 8)}`;
    const { data, error } = await admin
      .from('stores')
      .insert({ slug, name: slug, feature_flags: flags })
      .select('id')
      .single();
    expect(error).toBeNull();
    storeIds.push(data!.id);
    const { data: product, error: productError } = await admin
      .from('products')
      .insert({ name: `p-${slug}`, price: 100, image: '', store_id: data!.id, active: false })
      .select('id')
      .single();
    expect(productError).toBeNull();
    productIds.push(product!.id);
    return { storeId: data!.id as number, slug, productId: product!.id as number };
  }

  async function buyer(fullName: string | null) {
    const email = `__test_buyer_vis_${randomUUID()}@example.invalid`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    expect(error).toBeNull();
    const id = data!.user!.id;
    userIds.push(id);
    expect((await admin.from('profiles').insert({ id, email, full_name: fullName, role: 'user' })).error).toBeNull();
    const client = createClient(url ?? '', anonKey ?? '');
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
    return { id, email, client };
  }

  // Pedido hecho por el camino real del checkout del catálogo (#197).
  async function placeOrder(
    store: { storeId: number; productId: number },
    b: { id: string; client: SupabaseClient } | null
  ) {
    const anon = createClient(url ?? '', anonKey ?? '');
    const result = await createOrder(
      b?.client ?? anon,
      store.storeId,
      {
        whatsapp_message: 'pedido de prueba #198',
        items: [{ product_id: store.productId, product_name: 'x', quantity: 1, unit_price: 100, is_by_weight: false, from_suggestion: false }],
      },
      { buyerId: b?.id ?? null }
    );
    orderIds.push(result.order_id);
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
    if (userIds.length) {
      await admin.from('profiles').delete().in('id', userIds);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });

  it('el detalle sin clientes no trae la Cuenta ni la foto de nombre y email', async () => {
    const store = await createStore({ clientes: false });
    const b = await buyer('Juan Pérez');
    const orderId = await placeOrder(store, b);

    const order = await getOrderById(admin, store.storeId, orderId, { costsEnabled: false, clientesEnabled: false });

    expect(order).not.toBeNull();
    expect(order).not.toHaveProperty('user_id');
    expect(order).not.toHaveProperty('buyer_name');
    expect(order).not.toHaveProperty('buyer_email');
  });

  it('el detalle con clientes trae la Cuenta y la foto de nombre y email', async () => {
    const store = await createStore({ clientes: true });
    const b = await buyer('Juan Pérez');
    const orderId = await placeOrder(store, b);

    const order = await getOrderById(admin, store.storeId, orderId, { costsEnabled: false, clientesEnabled: true });

    expect(order).toMatchObject({ user_id: b.id, buyer_name: 'Juan Pérez', buyer_email: b.email });
  });

  it('sin indicación de la flag se trata como apagado: no filtra (falla cerrada)', async () => {
    const store = await createStore({ clientes: true });
    const orderId = await placeOrder(store, await buyer('Juan Pérez'));

    const order = await getOrderById(admin, store.storeId, orderId);

    expect(order).not.toHaveProperty('buyer_email');
    expect(order).not.toHaveProperty('buyer_name');
    expect(order).not.toHaveProperty('user_id');
  });

  it('el listado respeta la flag: sin clientes no trae al comprador, con clientes sí', async () => {
    const store = await createStore({ clientes: true });
    const b = await buyer('Ana López');
    const orderId = await placeOrder(store, b);

    const off = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: false })).find((o) => o.id === orderId);
    const on = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: true })).find((o) => o.id === orderId);

    expect(off).toBeDefined();
    expect(off).not.toHaveProperty('buyer_name');
    expect(off).not.toHaveProperty('buyer_email');
    expect(off).not.toHaveProperty('user_id');
    expect(on).toMatchObject({ user_id: b.id, buyer_name: 'Ana López', buyer_email: b.email });
  });

  it('la respuesta de editar el pedido (PUT) tampoco filtra al comprador sin clientes', async () => {
    const store = await createStore({ clientes: false });
    const b = await buyer('Juan Pérez');
    const orderId = await placeOrder(store, b);

    const off = await updateOrder(admin, store.storeId, orderId, { notes: 'sin módulo' }, { clientesEnabled: false });
    const on = await updateOrder(admin, store.storeId, orderId, { notes: 'con módulo' }, { clientesEnabled: true });

    expect(off).not.toHaveProperty('buyer_email');
    expect(off).not.toHaveProperty('buyer_name');
    expect(off).not.toHaveProperty('user_id');
    expect(on).toMatchObject({ user_id: b.id, buyer_name: 'Juan Pérez', buyer_email: b.email });
  });

  it('un pedido anónimo con clientes encendida no trae datos de comprador', async () => {
    const store = await createStore({ clientes: true });
    const orderId = await placeOrder(store, null);

    const order = await getOrderById(admin, store.storeId, orderId, { costsEnabled: false, clientesEnabled: true });

    expect(order).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it('apagar y volver a encender clientes no pierde al comprador, ni de pedidos anteriores a la contratación', async () => {
    const store = await createStore({ clientes: false });
    const b = await buyer('Juan Pérez');
    // El pedido se hace con el módulo apagado: se guarda igual (ADR-0019).
    const orderId = await placeOrder(store, b);
    const flagFor = async () => ({ costsEnabled: false, clientesEnabled: await getClientesEnabled({ supabase: admin, storeSlug: store.slug }) });

    expect(await getOrderById(admin, store.storeId, orderId, await flagFor())).not.toHaveProperty('buyer_email');

    expect((await admin.from('stores').update({ feature_flags: { clientes: true } }).eq('id', store.storeId)).error).toBeNull();
    expect(await getOrderById(admin, store.storeId, orderId, await flagFor())).toMatchObject({ buyer_name: 'Juan Pérez', buyer_email: b.email });

    expect((await admin.from('stores').update({ feature_flags: { clientes: false } }).eq('id', store.storeId)).error).toBeNull();
    expect(await getOrderById(admin, store.storeId, orderId, await flagFor())).not.toHaveProperty('buyer_email');

    expect((await admin.from('stores').update({ feature_flags: { clientes: true } }).eq('id', store.storeId)).error).toBeNull();
    expect(await getOrderById(admin, store.storeId, orderId, await flagFor())).toMatchObject({ buyer_email: b.email });
  });

  it('un Store admin solo ve los compradores de pedidos de su Store, aunque la Cuenta haya comprado en otra', async () => {
    const storeA = await createStore({ clientes: true });
    const storeB = await createStore({ clientes: true });
    const b = await buyer('Compradora Multi-Store');
    const inA = await placeOrder(storeA, b);
    const inB = await placeOrder(storeB, b);
    const on = { costsEnabled: false, clientesEnabled: true };

    expect((await getOrders(admin, storeA.storeId, on)).map((o) => o.id)).toEqual([inA]);
    expect((await getOrders(admin, storeB.storeId, on)).map((o) => o.id)).toEqual([inB]);
    // Pedir con el id de la otra Store no lo encuentra: ni el pedido ni el comprador.
    expect(await getOrderById(admin, storeA.storeId, inB, on)).toBeNull();
  });

  it('el Cliente (lote) y el Comprador registrado conviven en el mismo pedido', async () => {
    const store = await createStore({ clientes: true });
    const b = await buyer('Juan Pérez');
    const orderId = await placeOrder(store, b);

    await assignClient(admin, store.storeId, orderId, { barrio: 'AC1', manzana_lote: 'B07' });

    const order = (await getOrders(admin, store.storeId, { costsEnabled: false, clientesEnabled: true })).find((o) => o.id === orderId);
    expect(order).toMatchObject({ buyer_email: b.email, client: { display_code: 'AC1-B07' } });
  });

  it('el dashboard de pagos pendientes también respeta la flag: sin clientes no trae al comprador', async () => {
    // Una Store con `pagos` pero sin `clientes`: ve sus deudas, no quién compró.
    const store = await createStore({ pagos: true, clientes: false });
    const b = await buyer('Juan Pérez');
    const orderId = await placeOrder(store, b); // sin pagos registrados: "debe"

    const off = await getPendingPayments(admin, store.storeId, 1, { costsEnabled: false, clientesEnabled: false });
    const on = await getPendingPayments(admin, store.storeId, 1, { costsEnabled: false, clientesEnabled: true });

    const offOrder = off.orders.find((o) => o.id === orderId);
    const onOrder = on.orders.find((o) => o.id === orderId);
    expect(offOrder).toBeDefined();
    expect(offOrder).not.toHaveProperty('buyer_name');
    expect(offOrder).not.toHaveProperty('buyer_email');
    expect(offOrder).not.toHaveProperty('user_id');
    expect(onOrder).toMatchObject({ user_id: b.id, buyer_name: 'Juan Pérez', buyer_email: b.email });
  });

  it('getClientesEnabled lee la flag clientes de la Store y es independiente de las demás', async () => {
    const withClientes = await createStore({ clientes: true });
    const withoutClientes = await createStore({ clientes: false, stock: true, costos: true, pagos: true });

    expect(await getClientesEnabled({ supabase: admin, storeSlug: withClientes.slug })).toBe(true);
    expect(await getClientesEnabled({ supabase: admin, storeSlug: withoutClientes.slug })).toBe(false);
  });
});
