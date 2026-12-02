'use client';

import { useState } from 'react';
import { useOrderDetail } from '../../hooks/useOrderDetail';
import { useConfirmOrder } from '../../hooks/useConfirmOrder';
import { useCancelOrder } from '../../hooks/useCancelOrder';
import { useDeleteOrder } from '../../hooks/useDeleteOrder';
import { useUpdateOrder } from '../../hooks/useUpdateOrder';
import { useFeatureFlags } from '../../context/FeatureFlagsContext';
import type { OrderStatus } from '../../types/order.types';
import { OrderStatusBadge } from './OrderStatusBadge';
import { OrderItemsEditor } from './OrderItemsEditor';
import { MarginDisplay } from './MarginDisplay';
import { computeOrderMargin } from '@/features/orders/utils/orderMargin';
import { getBuyerDisplay } from '../../utils/buyerDisplay';
import { formatAdminDate } from '../../utils/formatDate';
import { Spinner } from '@/components/ui/Spinner';
import { formatPrice } from '@/utils/formatPrice';

interface OrderDetailModalProps {
  orderId: number;
  onClose: () => void;
}

// Qué pasa con el stock al eliminar lo decide la base (#164, trigger
// return_stock_on_order_delete): solo un pendiente devuelve. El aviso tiene
// que decir lo mismo, y solo se muestra con Control de stock (ADR-0012).
const DELETE_STOCK_NOTE: Record<OrderStatus, string> = {
  pending: ' Se devolverá el stock de sus productos.',
  confirmed: ' El stock descontado NO se restaurará automáticamente.',
  cancelled: ' El stock ya se devolvió al cancelar y no se mueve.',
};

function BuyerSection({ order }: { order: { buyer_name?: string | null; buyer_email?: string | null } }) {
  const buyer = getBuyerDisplay(order);
  return (
    <div className="text-sm">
      <span className="text-gray-500">Comprador:</span>
      {buyer ? (
        <p className="font-medium text-gray-800">
          {buyer.name ?? buyer.email}
          {buyer.name && buyer.email && (
            <span className="block text-xs font-normal text-gray-500">{buyer.email}</span>
          )}
        </p>
      ) : (
        <p className="text-gray-500">Anónimo</p>
      )}
    </div>
  );
}

export function OrderDetailModal({ orderId, onClose }: OrderDetailModalProps) {
  const { data: order, isLoading, error } = useOrderDetail(orderId);
  const confirmOrder = useConfirmOrder();
  const cancelOrder = useCancelOrder();
  const deleteOrder = useDeleteOrder();
  const updateOrder = useUpdateOrder();
  const { stock: stockEnabled, costos: costosEnabled, clientes: clientesEnabled } = useFeatureFlags();

  const [showWhatsAppMessage, setShowWhatsAppMessage] = useState(false);
  const [editingDate, setEditingDate] = useState(false);
  const [newDateStr, setNewDateStr] = useState('');

  const handleDelete = () => {
    const stockNote = stockEnabled && order ? DELETE_STOCK_NOTE[order.status] : '';
    const msg = `Eliminar pedido #${orderId}? Esta acción es irreversible.${stockNote}`;
    if (!confirm(msg)) return;
    deleteOrder.mutate(orderId, { onSuccess: onClose });
  };

  const handleConfirm = () => {
    if (!confirm('Confirmar este pedido?')) return;
    confirmOrder.mutate(orderId);
  };

  const handleCancel = () => {
    if (!confirm('Cancelar este pedido? Se devolverá el stock de todos los productos.')) return;
    cancelOrder.mutate(orderId);
  };

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Detalle de pedido"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="bg-white rounded-lg w-full max-w-lg max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-lg">
          <h3 className="text-lg font-bold text-gray-800">
            Pedido #{orderId}
          </h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 transition-colors"
            aria-label="Cerrar"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-6 w-6"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        {/* Content */}
        <div className="px-6 py-4 space-y-5">
          {isLoading && (
            <div className="flex justify-center py-8">
              <Spinner size="sm" />
            </div>
          )}

          {error && (
            <div className="rounded-md bg-red-50 p-4">
              <p className="text-red-800 text-sm">
                Error: {(error as Error).message}
              </p>
            </div>
          )}

          {order && (
            <>
              {/* Order info */}
              <div className="space-y-3">
                {(() => {
                  // Solo con el módulo `costos` (#186) y solo con los ítems que tienen costo.
                  const orderMargin = costosEnabled
                    ? computeOrderMargin(
                        order.order_items.map((item) => ({ unit_price: item.unit_price, unit_cost: item.unit_cost ?? 0, subtotal: item.subtotal }))
                      )
                    : null;
                  return (
                    <div className="flex items-start justify-between">
                      <OrderStatusBadge status={order.status} />
                      <div className="text-right">
                        <p className="text-2xl font-bold text-gray-800">
                          {formatPrice(order.total)}
                        </p>
                        {orderMargin && (
                          <p className="text-sm mt-0.5">
                            <MarginDisplay
                              label="Margen"
                              margin={orderMargin.margin}
                              marginPct={orderMargin.margin_pct}
                              partial={orderMargin.cost_coverage === 'partial'}
                            />
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })()}

                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <span className="text-gray-500">Creado:</span>
                    {editingDate ? (
                      <div className="flex items-center gap-1 mt-0.5">
                        <input
                          type="date"
                          value={newDateStr}
                          onChange={(e) => setNewDateStr(e.target.value)}
                          className="text-sm border border-gray-300 rounded px-1 py-0.5 text-gray-800"
                        />
                        <button
                          onClick={() => {
                            if (!newDateStr) return;
                            const original = new Date(order.created_at);
                            const [y, m, d] = newDateStr.split('-').map(Number);
                            const updated = new Date(Date.UTC(y, m - 1, d, original.getUTCHours(), original.getUTCMinutes(), original.getUTCSeconds()));
                            updateOrder.mutate(
                              { orderId, updates: { created_at: updated.toISOString() } },
                              { onSuccess: () => setEditingDate(false) }
                            );
                          }}
                          disabled={updateOrder.isPending}
                          className="text-green-600 hover:text-green-700 disabled:opacity-50"
                          aria-label="Guardar fecha"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                          </svg>
                        </button>
                        <button
                          onClick={() => setEditingDate(false)}
                          className="text-gray-400 hover:text-gray-600"
                          aria-label="Cancelar edición de fecha"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                          </svg>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1">
                        <p className="font-medium text-gray-800">
                          {formatAdminDate(order.created_at)}
                        </p>
                        <button
                          onClick={() => {
                            setNewDateStr(new Date(order.created_at).toISOString().split('T')[0]);
                            setEditingDate(true);
                          }}
                          className="text-gray-400 hover:text-gray-600 transition-colors"
                          aria-label="Editar fecha"
                        >
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
                          </svg>
                        </button>
                      </div>
                    )}
                  </div>
                  {order.confirmed_at && (
                    <div>
                      <span className="text-gray-500">Confirmado:</span>
                      <p className="font-medium text-gray-800">
                        {formatAdminDate(order.confirmed_at)}
                      </p>
                    </div>
                  )}
                </div>

                {/* Comprador registrado (#198, ADR-0019): solo con el módulo `clientes`; sin él el
                    servidor ni manda estos datos. Siempre la foto de cuando compró. */}
                {clientesEnabled && <BuyerSection order={order} />}

                {order.notes && (
                  <div>
                    <span className="text-xs text-gray-500">Notas:</span>
                    <p className="text-sm text-gray-700 bg-gray-50 rounded p-2">
                      {order.notes}
                    </p>
                  </div>
                )}
              </div>

              {/* Divider */}
              <hr className="border-gray-200" />

              {/* Items editor */}
              <OrderItemsEditor
                orderId={orderId}
                items={order.order_items || []}
                orderStatus={order.status}
              />

              {/* Divider */}
              <hr className="border-gray-200" />

              {/* WhatsApp message toggle */}
              {order.whatsapp_message && (
                <div>
                  <button
                    onClick={() => setShowWhatsAppMessage(!showWhatsAppMessage)}
                    className="text-sm text-green-600 hover:text-green-700 font-medium transition-colors"
                  >
                    {showWhatsAppMessage
                      ? 'Ocultar mensaje de WhatsApp'
                      : 'Ver mensaje de WhatsApp original'}
                  </button>
                  {showWhatsAppMessage && (
                    <div className="mt-2 bg-green-50 border-l-4 border-green-500 rounded p-3">
                      <pre className="text-xs text-gray-700 whitespace-pre-wrap font-mono">
                        {order.whatsapp_message}
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* Action buttons */}
              {order.status === 'pending' && (
                <div className="flex gap-3 pt-2">
                  <button
                    onClick={handleConfirm}
                    disabled={confirmOrder.isPending}
                    className="flex-1 px-4 py-2.5 bg-green-600 text-white rounded-md hover:bg-green-700 transition-colors font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {confirmOrder.isPending
                      ? 'Confirmando...'
                      : 'Confirmar pedido'}
                  </button>
                  <button
                    onClick={handleCancel}
                    disabled={cancelOrder.isPending}
                    className="flex-1 px-4 py-2.5 bg-red-600 text-white rounded-md hover:bg-red-700 transition-colors font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {cancelOrder.isPending
                      ? 'Cancelando...'
                      : 'Cancelar pedido'}
                  </button>
                </div>
              )}

              {/* Delete order */}
              <div className="pt-1 border-t border-gray-100">
                <button
                  onClick={handleDelete}
                  disabled={deleteOrder.isPending}
                  className="w-full px-4 py-2 text-red-600 border border-red-200 rounded-md hover:bg-red-50 transition-colors font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {deleteOrder.isPending ? 'Eliminando...' : 'Eliminar pedido'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
