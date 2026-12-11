export const LOYALTY_REQUIRED_ORDERS = 5;
export const LOYALTY_PROMO_CODE = "STAMP6FREE";
export const FIRST_ORDER_DISCOUNT_PERCENT = 10;

export interface LoyaltyProgress {
  stampsCount: number;
  stampsFilled: number;
  ordersNeeded: number;
  eligibleForFreeOrder: boolean;
  rewardsClaimed: number;
  isFirstOrder: boolean;
}

export function computeFirstOrderDiscount(subtotalCents: number): number {
  if (subtotalCents <= 0) return 0;
  return Math.round((subtotalCents * FIRST_ORDER_DISCOUNT_PERCENT) / 100);
}

export interface LoyaltyOrderInput {
  payment_status: string;
  fulfillment_status: string;
  total_cents?: number;
  created_at?: string;
  shipping_details?: unknown;
}

/**
 * Computes how many qualifying paid orders a customer has completed since their
 * last free 6th-order reward (`STAMP6FREE`). After 5 qualifying orders, the 6th is free.
 */
export function computeLoyaltyProgress(orders: LoyaltyOrderInput[]): LoyaltyProgress {
  const qualifying = (orders ?? [])
    .filter(
      (o) =>
        o.payment_status === "paid" &&
        o.fulfillment_status !== "cancelled",
    )
    .sort((a, b) => {
      const ta = a.created_at ? new Date(a.created_at).getTime() : 0;
      const tb = b.created_at ? new Date(b.created_at).getTime() : 0;
      return ta - tb;
    });

  let stampsSinceReward = 0;
  let rewardsClaimed = 0;

  for (const order of qualifying) {
    const details = (order.shipping_details ?? {}) as Record<string, unknown>;
    const isFreeRewardOrder =
      details?.loyalty_reward === LOYALTY_PROMO_CODE || order.total_cents === 0;

    if (isFreeRewardOrder) {
      rewardsClaimed += 1;
      stampsSinceReward = 0;
    } else {
      stampsSinceReward += 1;
    }
  }

  const stampsFilled = Math.min(LOYALTY_REQUIRED_ORDERS, stampsSinceReward);
  const eligibleForFreeOrder = stampsSinceReward >= LOYALTY_REQUIRED_ORDERS;
  const ordersNeeded = Math.max(0, LOYALTY_REQUIRED_ORDERS - stampsSinceReward);
  const isFirstOrder = qualifying.length === 0;

  return {
    stampsCount: stampsSinceReward,
    stampsFilled,
    ordersNeeded,
    eligibleForFreeOrder,
    rewardsClaimed,
    isFirstOrder,
  };
}
