/**
 * Si la Store tiene el módulo `clientes` (ADR-0019), resuelto por la ruta con
 * `getClientesEnabled`. Los servicios que devuelven un pedido lo reciben junto
 * con las opciones de costos. Sin indicación se trata como apagado: la Cuenta y
 * la foto del Comprador registrado no salen (falla cerrada), así que una ruta que
 * se olvida de pasarlo no filtra datos del comprador.
 */
export interface ClientesOptions {
  clientesEnabled?: boolean;
}

/** Los campos del Comprador registrado que solo ve una Store con `clientes`. */
const BUYER_FIELDS = ['user_id', 'buyer_name', 'buyer_email'] as const;

/**
 * Saca de un pedido la Cuenta y la foto del Comprador registrado cuando la Store
 * no tiene el módulo `clientes`. No toca el Cliente (lote), que es de otro ticket.
 */
export function omitBuyer<T extends object>(order: T, options: ClientesOptions): T {
  if (options.clientesEnabled) return order;
  const copy = { ...order } as Record<string, unknown>;
  for (const field of BUYER_FIELDS) delete copy[field];
  return copy as T;
}
