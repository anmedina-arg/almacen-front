import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrder } from '@/features/orders/services/orderService';

// #197 (spec #195, ADR-0019): un pedido confirmado desde el catálogo con la
// sesión de una Cuenta iniciada queda asociado a ella (Comprador registrado) y
// guarda una foto de su nombre y email del momento de la compra. Se registra
// siempre, sin mirar ninguna flag. Sin sesión, o con un id que no es el de la
// sesión, el pedido queda anónimo y nunca se rechaza.
//
// Nota de entorno: la base local no tiene la FK orders.user_id -> auth.users
// (supabase/local-only/), así que "al eliminar la Cuenta, user_id pasa a nulo"
// (ON DELETE SET NULL, solo en producción) no se puede probar acá; sí que la
// foto sobrevive, que es lo que importa para un reclamo posterior.
const url = process.env.TEST_SUPABASE_URL;
const anonKey = process.env.TEST_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.TEST_SUPABASE_SERVICE_ROLE_KEY;
const hasCredentials = Boolean(url && anonKey && serviceRoleKey);

// Timeout holgado: cada Cuenta con sesión real son varias llamadas a Auth local.
describe('Comprador registrado en el pedido (#197)', { timeout: 30_000 }, () => {
  const admin = createClient(url ?? '', serviceRoleKey ?? '');
  const storeIds: number[] = [];
  const productIds: number[] = [];
  const orderIds: number[] = [];
  const userIds: string[] = [];
  let storeA: number;
  let storeB: number;
  let productA: number;
  let productB: number;

  type Buyer = { id: string; email: string; fullName: string | null; client: SupabaseClient };

  async function createStore(flags: Record<string, boolean> = {}): Promise<number> {
    const slug = `test-buyer-${randomUUID().slice(0, 8)}`;
    const { data, error } = await admin
      .from('stores')
      .insert({ slug, name: slug, feature_flags: flags })
      .select('id')
      .single();
    expect(error).toBeNull();
    storeIds.push(data!.id);
    return data!.id;
  }

  async function createProduct(storeId: number): Promise<number> {
    const { data, error } = await admin
      .from('products')
      .insert({ name: `p-${randomUUID().slice(0, 8)}`, price: 100, image: '', store_id: storeId, active: false })
      .select('id')
      .single();
    expect(error).toBeNull();
    productIds.push(data!.id);
    return data!.id;
  }

  // Cuenta con sesión real: usuario de auth + fila de profiles (la base local no
  // tiene el trigger on_auth_user_created) + sign in.
  async function signedInBuyer(fullName: string | null, role: 'user' | 'admin' = 'user'): Promise<Buyer> {
    const email = `__test_buyer_${randomUUID()}@example.invalid`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    expect(error).toBeNull();
    const id = data!.user!.id;
    userIds.push(id);
    const { error: profileError } = await admin.from('profiles').insert({ id, email, full_name: fullName, role });
    expect(profileError).toBeNull();
    const client = createClient(url ?? '', anonKey ?? '');
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
    return { id, email, fullName, client };
  }

  function input(productId: number, idempotencyKey?: string) {
    return {
      whatsapp_message: 'pedido de prueba #197',
      items: [
        { product_id: productId, product_name: 'x', quantity: 1, unit_price: 100, is_by_weight: false, from_suggestion: false },
      ],
      idempotency_key: idempotencyKey,
    };
  }

  async function orderRow(orderId: number) {
    const { data, error } = await admin
      .from('orders')
      .select('user_id, buyer_name, buyer_email, store_id')
      .eq('id', orderId)
      .single();
    expect(error).toBeNull();
    return data!;
  }

  async function place(client: SupabaseClient, storeId: number, productId: number, buyerId: string | null, key?: string) {
    const result = await createOrder(client, storeId, input(productId, key), { buyerId });
    orderIds.push(result.order_id);
    return result;
  }

  beforeAll(async () => {
    if (!hasCredentials) return;
    storeA = await createStore();
    storeB = await createStore();
    productA = await createProduct(storeA);
    productB = await createProduct(storeB);
  });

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
    if (storeIds.length) await admin.from('stores').delete().in('id', storeIds);
    if (userIds.length) {
      await admin.from('profiles').delete().in('id', userIds);
      for (const id of userIds) await admin.auth.admin.deleteUser(id);
    }
  });

  it.runIf(hasCredentials)('checkout con la sesión de un Comprador registrado guarda su Cuenta y la foto de nombre y email', async () => {
    const buyer = await signedInBuyer('Juan Pérez');

    const result = await place(buyer.client, storeA, productA, buyer.id);

    const row = await orderRow(result.order_id);
    expect(row.user_id).toBe(buyer.id);
    expect(row.buyer_name).toBe('Juan Pérez');
    expect(row.buyer_email).toBe(buyer.email);
  });

  it.runIf(hasCredentials)('checkout sin sesión queda anónimo, sin foto', async () => {
    const anon = createClient(url ?? '', anonKey ?? '');

    const result = await place(anon, storeA, productA, null);

    expect(await orderRow(result.order_id)).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it.runIf(hasCredentials)('un id de Cuenta ajeno pasado al servicio sin sesión se ignora: el pedido se crea y queda anónimo', async () => {
    const victim = await signedInBuyer('Víctima');
    const anon = createClient(url ?? '', anonKey ?? '');

    const result = await place(anon, storeA, productA, victim.id);

    expect(await orderRow(result.order_id)).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it.runIf(hasCredentials)('un comprador con sesión no puede atribuir su pedido a otra Cuenta: queda anónimo', async () => {
    const attacker = await signedInBuyer('Atacante');
    const victim = await signedInBuyer('Víctima');

    const result = await place(attacker.client, storeA, productA, victim.id);

    expect(await orderRow(result.order_id)).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it.runIf(hasCredentials)('llamar la RPC create_order directo con la anon key y el id de otra Cuenta no atribuye el pedido', async () => {
    const victim = await signedInBuyer('Víctima');
    const anon = createClient(url ?? '', anonKey ?? '');

    const { data, error } = await anon.rpc('create_order', {
      p_user_id: victim.id,
      p_notes: null,
      p_whatsapp_message: 'intento de atribución',
      p_items: [{ product_id: productA, product_name: 'x', quantity: 1, unit_price: 100, is_by_weight: false }],
      p_store_id: storeA,
    });
    expect(error).toBeNull();
    orderIds.push(data.order_id);

    expect(await orderRow(data.order_id)).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it.runIf(hasCredentials)('el camino del POS (Store admin con sesión, sin buyerId) deja el pedido anónimo', async () => {
    const storeAdmin = await signedInBuyer('Almacenero', 'admin');
    expect(
      (await admin.from('store_admins').insert({ profile_id: storeAdmin.id, store_id: storeA, role: 'admin' })).error
    ).toBeNull();

    // Igual que POST /api/pos/orders: misma createOrder(), sin la opción buyerId.
    const result = await createOrder(storeAdmin.client, storeA, input(productA));
    orderIds.push(result.order_id);

    expect(await orderRow(result.order_id)).toMatchObject({ user_id: null, buyer_name: null, buyer_email: null });
  });

  it.runIf(hasCredentials)('un admin que compra desde el catálogo con su sesión queda registrado como cualquier comprador', async () => {
    const adminBuyer = await signedInBuyer('Dueño Comprador', 'admin');

    const result = await place(adminBuyer.client, storeA, productA, adminBuyer.id);

    expect(await orderRow(result.order_id)).toMatchObject({
      user_id: adminBuyer.id,
      buyer_name: 'Dueño Comprador',
      buyer_email: adminBuyer.email,
    });
  });

  it.runIf(hasCredentials)('la misma Cuenta compra en dos Stores: cada pedido queda en su Store', async () => {
    const buyer = await signedInBuyer('Compradora Multi-Store');

    const inA = await place(buyer.client, storeA, productA, buyer.id);
    const inB = await place(buyer.client, storeB, productB, buyer.id);

    expect(await orderRow(inA.order_id)).toMatchObject({ user_id: buyer.id, store_id: storeA });
    expect(await orderRow(inB.order_id)).toMatchObject({ user_id: buyer.id, store_id: storeB });
    for (const [store, expected] of [
      [storeA, inA.order_id],
      [storeB, inB.order_id],
    ] as const) {
      const { data } = await admin.from('orders').select('id').eq('store_id', store).eq('user_id', buyer.id);
      expect((data ?? []).map((r) => r.id)).toEqual([expected]);
    }
  });

  it.runIf(hasCredentials)('si la Cuenta cambia de nombre después de comprar, el pedido conserva el nombre de ese momento', async () => {
    const buyer = await signedInBuyer('Nombre Original');
    const result = await place(buyer.client, storeA, productA, buyer.id);

    expect((await admin.from('profiles').update({ full_name: 'Nombre Nuevo' }).eq('id', buyer.id)).error).toBeNull();

    expect(await orderRow(result.order_id)).toMatchObject({ buyer_name: 'Nombre Original' });
  });

  it.runIf(hasCredentials)('una Cuenta sin nombre cargado guarda solo el email', async () => {
    const buyer = await signedInBuyer(null);

    const result = await place(buyer.client, storeA, productA, buyer.id);

    expect(await orderRow(result.order_id)).toMatchObject({
      user_id: buyer.id,
      buyer_name: null,
      buyer_email: buyer.email,
    });
  });

  it.runIf(hasCredentials)('una sesión válida sin fila en profiles igual queda registrada, con el email de la Cuenta de auth', async () => {
    const email = `__test_buyer_${randomUUID()}@example.invalid`;
    const password = randomUUID();
    const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    expect(error).toBeNull();
    const id = data!.user!.id;
    userIds.push(id);
    const client = createClient(url ?? '', anonKey ?? '');
    expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();

    const result = await place(client, storeA, productA, id);

    expect(await orderRow(result.order_id)).toMatchObject({ user_id: id, buyer_name: null, buyer_email: email });
  });

  it.runIf(hasCredentials)('si la Cuenta se elimina, el pedido conserva la foto de nombre y email', async () => {
    const buyer = await signedInBuyer('Se Va De La App');
    const result = await place(buyer.client, storeA, productA, buyer.id);

    // En producción la FK ON DELETE SET NULL además pone user_id en NULL; la base local
    // no tiene esa FK (ver nota arriba), así que acá solo se afirma lo que sí aplica.
    expect((await admin.from('profiles').delete().eq('id', buyer.id)).error).toBeNull();
    expect((await admin.auth.admin.deleteUser(buyer.id)).error).toBeNull();

    expect(await orderRow(result.order_id)).toMatchObject({
      buyer_name: 'Se Va De La App',
      buyer_email: buyer.email,
    });
  });

  it.runIf(hasCredentials)('el reintento con la misma clave de idempotencia devuelve el mismo pedido, con la misma Cuenta y foto', async () => {
    const buyer = await signedInBuyer('Doble Click');
    const key = randomUUID();

    const first = await place(buyer.client, storeA, productA, buyer.id, key);
    const retry = await createOrder(buyer.client, storeA, input(productA, key), { buyerId: buyer.id });

    expect(retry.order_id).toBe(first.order_id);
    expect(retry.deduplicated).toBe(true);
    const { data } = await admin.from('orders').select('id').eq('store_id', storeA).eq('idempotency_key', key);
    expect(data).toHaveLength(1);
    expect(await orderRow(first.order_id)).toMatchObject({
      user_id: buyer.id,
      buyer_name: 'Doble Click',
      buyer_email: buyer.email,
    });
  });

  it.runIf(hasCredentials)('se registra aunque la Store tenga la flag clientes apagada: guardar no depende de ninguna flag', async () => {
    const noFlagsStore = await createStore({ clientes: false, stock: false, pagos: false });
    const product = await createProduct(noFlagsStore);
    const buyer = await signedInBuyer('Sin Modulo');

    const result = await place(buyer.client, noFlagsStore, product, buyer.id);

    expect(await orderRow(result.order_id)).toMatchObject({
      user_id: buyer.id,
      buyer_name: 'Sin Modulo',
      buyer_email: buyer.email,
    });
  });
});
