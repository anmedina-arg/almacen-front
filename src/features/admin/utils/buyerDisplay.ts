/**
 * Qué mostrar del Comprador registrado de un pedido (#198, ADR-0019).
 * Siempre sale de la foto guardada al comprar (buyer_name / buyer_email), nunca del
 * perfil actual. Devuelve null cuando el pedido es anónimo; una Cuenta sin nombre
 * cargado devuelve solo el email.
 */
export interface BuyerDisplay {
  name: string | null;
  email: string | null;
}

export function getBuyerDisplay(order: { buyer_name?: string | null; buyer_email?: string | null }): BuyerDisplay | null {
  const name = order.buyer_name?.trim() || null;
  const email = order.buyer_email?.trim() || null;
  if (!name && !email) return null;
  return { name, email };
}
