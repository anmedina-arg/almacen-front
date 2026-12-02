import { NextResponse } from 'next/server';
import { createApiRoute } from '@/lib/api/createApiRoute';
import { requireAdmin } from '@/lib/auth/requireAdmin';
import { handleServiceError } from '@/lib/api/handleServiceError';
import { createOrderSchema } from '@/features/orders/schemas/orderSchemas';
import { getOrders, createOrder } from '@/features/orders/services/orderService';
import { invalidateProductStockTags } from '@/features/products/services/invalidateProductStock';
import { getCostsEnabled } from '@/lib/store/getCostsEnabled';
import { getClientesEnabled } from '@/lib/store/getClientesEnabled';

/**
 * GET /api/orders
 * List all orders. Con el módulo `costos`, con costo y margen calculados. Admin only.
 */
export const GET = createApiRoute(requireAdmin)(async (ctx) => {
  try {
    const orders = await getOrders(ctx.supabase, ctx.storeId, {
      costsEnabled: await getCostsEnabled(ctx),
      clientesEnabled: await getClientesEnabled(ctx),
    });
    return NextResponse.json(orders, {
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate, max-age=0',
        Pragma: 'no-cache',
        Expires: '0',
      },
    });
  } catch (error) {
    return handleServiceError(error, 'GET /api/orders');
  }
});

/**
 * POST /api/orders
 * Create a new order. Público — sin login, sostiene el checkout por
 * WhatsApp (excepción documentada en docs/agents/admin-routes.md).
 */
export const POST = createApiRoute()(async (ctx) => {
  try {
    const body = await ctx.request.json();
    const parsed = createOrderSchema.safeParse(body);
    if (!parsed.success) {
      const firstError = parsed.error.errors[0];
      return NextResponse.json(
        { error: firstError?.message || 'Datos invalidos', details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    // Comprador registrado (#197, ADR-0019): si hay sesión, el pedido queda asociado a esa
    // Cuenta. getUser() valida el token contra Auth; sin sesión, o si Auth falla, el pedido
    // se crea igual como anónimo — esto nunca puede impedir una compra.
    const buyerId = await ctx.supabase.auth
      .getUser()
      .then(({ data }) => data.user?.id ?? null)
      .catch(() => null);

    const result = await createOrder(ctx.supabase, ctx.storeId, parsed.data, { buyerId });
    // Invalida solo el stock de los productos de esta orden, combos
    // incluidos (#146, spec #139) — el resto del catálogo sigue
    // sirviéndose de cache.
    await invalidateProductStockTags(ctx.supabase, ctx.storeId, parsed.data.items.map((item) => item.product_id));
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleServiceError(error, 'POST /api/orders');
  }
});
