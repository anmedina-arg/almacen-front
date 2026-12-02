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

/**
 * Lo que de un pedido pertenece al módulo `clientes`: la Cuenta y la foto del Comprador
 * registrado (#198) y el Cliente (lote) con el `client_id` que lo delata (#199).
 */
const CLIENTES_FIELDS = ['user_id', 'buyer_name', 'buyer_email', 'client_id'] as const;

/**
 * Saca de un pedido lo que pertenece al módulo `clientes` cuando la Store no lo tiene. Es lista
 * negra sobre `select('*')`: toda lectura nueva de `orders` que llegue a un admin tiene que
 * pasar por acá. El Cliente embebido (`client`) no está en la fila: quien lo trae lo pide
 * solo con la flag (ver getOrders y getPendingPayments).
 */
export function omitClientesData<T extends object>(order: T, options: ClientesOptions): T {
  if (options.clientesEnabled) return order;
  const copy = { ...order } as Record<string, unknown>;
  for (const field of CLIENTES_FIELDS) delete copy[field];
  return copy as T;
}
