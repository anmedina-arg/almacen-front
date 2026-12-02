import type { RouteContext } from '@/lib/api/createApiRoute';
import { getStoreFeatureFlags } from './getStoreFeatureFlags';

/**
 * Si la Store de la ruta tiene el módulo `clientes` (ADR-0019). Las rutas que
 * devuelven un pedido lo llaman una vez y le pasan el resultado al servicio:
 * sin el módulo, la Cuenta y la foto de nombre y email del Comprador registrado
 * no salen del servidor. Una sola lectura por request, comparte el cache() de
 * getStoreFeatureFlags.
 */
export async function getClientesEnabled(ctx: Pick<RouteContext, 'supabase' | 'storeSlug'>): Promise<boolean> {
  return (await getStoreFeatureFlags(ctx.supabase, ctx.storeSlug)).clientes;
}
