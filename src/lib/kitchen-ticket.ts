import { LIVE_FLOW } from "@/lib/order-flow";
import { orderCode, type Order, type OrderStatus, type ServiceRequest } from "@/lib/types";

/** Only preparation facts cross the kitchen boundary, including nested extras. */
export interface KitchenLine {
  name: string;
  emoji: string;
  qty: number;
  mods?: Record<string, string | string[]>;
  notes?: string;
  skipsKitchen?: boolean;
  station?: "bar";
  extras?: { name: string; emoji: string }[];
  components?: KitchenLine[];
}

export interface KitchenTicket {
  /** Separate from the diner lookup credential in orders.id. */
  id: string;
  code: string;
  restaurant_id: string;
  table_label: string | null;
  customer_name?: string | null;
  status: OrderStatus;
  stations_ready?: string[];
  /** The preparation cycle a station's "done" must name (orders.prep_revision). */
  prep_revision?: number;
  items: KitchenLine[];
  note: string | null;
  created_at: string;
  /** 'pickup' for an order-ahead pickup (kitchen_tickets.fulfilment). */
  fulfilment?: "standard" | "pickup";
  /** The reference the customer reads out at the counter; pickups only. */
  pickup_ref?: string | null;
  /** When the pickup was promised for; pickups only. */
  pickup_promised_at?: string | null;
}

export type BoardOrder = Order | KitchenTicket;
/** The table UUID opens the public bill, so kitchen calls carry its label only. */
export interface KitchenRequest extends Omit<ServiceRequest, "table_id"> { table_id?: never }
export type BoardRequest = ServiceRequest | KitchenRequest;
export const hasOrderMoney = (order: BoardOrder): order is Order => "total" in order;
export const boardOrderCode = (order: BoardOrder): string => orderCode("code" in order ? order.code : order.id);

/** A write-off ends preparation without rewriting the original order status. */
export const isPreparationOrder = (order: BoardOrder): boolean =>
  LIVE_FLOW.includes(order.status) && !("written_off" in order && order.written_off);

/** Whether this board order is an order-ahead pickup, from either feed. */
export const isPickupOrder = (order: BoardOrder): boolean => order.fulfilment === "pickup";

/** A pickup's reference and promise, where the feed carries them (the pass's). */
export function pickupLabel(order: BoardOrder): { ref: string | null; promisedAt: string | null } | null {
  if (!isPickupOrder(order)) return null;
  return "pickup_ref" in order
    ? { ref: order.pickup_ref ?? null, promisedAt: order.pickup_promised_at ?? null }
    : { ref: null, promisedAt: null };
}
