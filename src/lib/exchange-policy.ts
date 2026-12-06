export const EXCHANGE_WINDOW_DAYS = 3;
export const EXCHANGE_WINDOW_MS = EXCHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export const EXCHANGE_REASONS = [
  "Size doesn't fit",
  "Wrong item or color delivered",
  "Print or manufacturing defect",
  "Damaged in transit",
] as const;

export const EXCHANGE_STATUSES = [
  "requested",
  "approved",
  "pickup_scheduled",
  "completed",
  "rejected",
] as const;

export type ExchangeStatus = (typeof EXCHANGE_STATUSES)[number];
export type ExchangeReason = (typeof EXCHANGE_REASONS)[number];

export interface ExchangeRequestRecord {
  id: string;
  order_id: string;
  user_id: string;
  item_id?: string | null;
  item_title: string;
  current_size: string;
  requested_size: string;
  requested_color?: string | null;
  reason: string;
  notes: string;
  status: ExchangeStatus;
  admin_note: string;
  exchange_tracking_number?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExchangeEligibility {
  eligible: boolean;
  reason?: string;
  daysRemaining: number;
  hoursRemaining: number;
  deadlineAt: string | null;
  deliveredAt: string | null;
}

/**
 * Evaluates whether a customer order is eligible under the 3-day exchange policy.
 */
export function getExchangeEligibility(
  order: {
    fulfillment_status: string;
    delivered_at?: string | null;
    created_at: string;
  },
  existingExchange?: ExchangeRequestRecord | null,
  nowMs = Date.now(),
): ExchangeEligibility {
  if (existingExchange) {
    return {
      eligible: false,
      reason: `Exchange ${existingExchange.status.replace("_", " ")}`,
      daysRemaining: 0,
      hoursRemaining: 0,
      deadlineAt: null,
      deliveredAt: order.delivered_at ?? null,
    };
  }

  if (order.fulfillment_status !== "delivered") {
    return {
      eligible: false,
      reason: "Available after delivery",
      daysRemaining: 0,
      hoursRemaining: 0,
      deadlineAt: null,
      deliveredAt: null,
    };
  }

  const deliveredAt = order.delivered_at ?? order.created_at;
  const deliveredMs = new Date(deliveredAt).getTime();
  if (!Number.isFinite(deliveredMs)) {
    return {
      eligible: false,
      reason: "Delivery date unavailable",
      daysRemaining: 0,
      hoursRemaining: 0,
      deadlineAt: null,
      deliveredAt: null,
    };
  }

  const deadlineMs = deliveredMs + EXCHANGE_WINDOW_MS;
  const remainingMs = deadlineMs - nowMs;
  const deadlineAt = new Date(deadlineMs).toISOString();

  if (remainingMs <= 0) {
    return {
      eligible: false,
      reason: "3-day exchange window expired",
      daysRemaining: 0,
      hoursRemaining: 0,
      deadlineAt,
      deliveredAt,
    };
  }

  const hoursRemaining = Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000)));
  const daysRemaining = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));

  return {
    eligible: true,
    daysRemaining,
    hoursRemaining,
    deadlineAt,
    deliveredAt,
  };
}
