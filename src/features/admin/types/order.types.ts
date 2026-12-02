// ============================================================================
// Order Domain Types
// ============================================================================
// Types for the orders management feature.
// Mirror the Supabase database schema for orders and order_items.

import type { Client } from './client.types';
import type { OrderPayment } from './payment.types';

/**
 * Valid statuses for an order.
 * Must match the order_status enum in the database.
 */
export type OrderStatus = 'pending' | 'confirmed' | 'cancelled';

/**
 * Represents a row from the orders table.
 * total_cost, margin and margin_pct are computed server-side and injected in the list endpoint.
 */
export interface Order {
  id: number;
  // Cuenta y foto del Comprador registrado (#197, ADR-0019). Solo con el módulo `clientes`:
  // sin él el servidor los omite (#198), por eso son opcionales.
  user_id?: string | null;
  buyer_name?: string | null;
  buyer_email?: string | null;
  status: OrderStatus;
  total: number;
  notes: string | null;
  whatsapp_message: string | null;
  created_at: string;
  updated_at: string;
  confirmed_at: string | null;
  confirmed_by: string | null;
  // Costo y margen: solo con el módulo `costos` (#186). Se calculan con los ítems que
  // tienen costo registrado; null = el pedido no tiene ningún ítem con costo ("sin costo").
  total_cost?: number | null;
  margin?: number | null;
  margin_pct?: number | null;
  cost_coverage?: 'complete' | 'partial' | 'none';
  // Client assignment (nullable — orders can exist without a client)
  client_id?: number | null;
  client?: Client | null;
  // Payment methods (0, 1 or 2 records)
  order_payments?: OrderPayment[];
  // Product names from items (for client-side search)
  product_names?: string[];
  // Pendiente con al menos un ítem con Faltante (#162). Computado en la lista.
  has_pending_shortfall?: boolean;
}

/**
 * Una Variedad elegida para una línea de Producto Surtido (#95).
 * variedad_name es un snapshot congelado al momento del pedido — sobrevive
 * a que la Variedad original se deshabilite o se borre. variedad_id es
 * nullable (ON DELETE SET NULL) por el mismo motivo.
 */
export interface OrderItemVariedad {
  id: number;
  variedad_id: number | null;
  variedad_name: string;
}

/**
 * Represents a row from the order_items table.
 */
export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number | null;
  product_name: string;
  quantity: number;
  unit_price: number;
  // Solo con el módulo `costos` (#186). 0 = el ítem no tiene costo registrado.
  unit_cost?: number;
  subtotal: number;
  is_by_weight: boolean;
  created_at: string;
  // Faltante al crear el pedido (#160), mismas unidades que quantity.
  // null = sin Control de stock; 0 = sin Faltante.
  shortfall: number | null;
  // Cantidad pedida al crear el pedido (#162); las ediciones no la cambian.
  // null = ítem anterior a #162 o agregado desde el admin.
  ordered_quantity: number | null;
  // Solo presente en líneas de Producto Surtido (#95).
  order_item_variedades?: OrderItemVariedad[];
}

/**
 * Order with its items included (for detail view).
 */
export interface OrderWithItems extends Order {
  order_items: OrderItem[];
}

/**
 * Input for creating an order item (sent from cart).
 */
export interface CreateOrderItemInput {
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  is_by_weight: boolean;
  from_suggestion?: boolean;
  // Producto Surtido (#95): Variedades elegidas para esta línea, si
  // corresponde. El nombre viaja acá (no solo el id) porque es lo que se
  // congela como snapshot en order_item_variedades.variedad_name.
  variedades?: { id: number; name: string }[];
}

/**
 * Input for creating a new order via the API.
 */
export interface CreateOrderInput {
  notes?: string;
  whatsapp_message: string;
  items: CreateOrderItemInput[];
  /** #193: UUID por intento de envío, para que un reintento no cree otro pedido. */
  idempotency_key?: string;
}

/**
 * Response from the create_order RPC function.
 */
export interface CreateOrderResponse {
  order_id: number;
  total: number;
  status: OrderStatus;
  items_count: number;
  /** #193: true si la clave de idempotencia ya tenía pedido y se devolvió ese. */
  deduplicated?: boolean;
}

/**
 * Input for adding a new item to an existing order (admin).
 */
export interface AddOrderItemInput {
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  is_by_weight?: boolean;
}

/**
 * Input for updating an existing order item (admin).
 */
export interface UpdateOrderItemInput {
  quantity?: number;
  unit_price?: number;
}

/**
 * Filters for the orders table in admin panel.
 */
export interface OrderFilters {
  search: string;
  statusFilter: OrderStatus | 'all';
  clientFilter: string; // display_code | 'all' | 'unassigned'
  paymentFilter: 'all' | 'debe';
}
