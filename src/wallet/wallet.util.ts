export const REFERRAL_RATE_PERCENT = 3;
export const NEW_CUSTOMER_DELIVERY_DISCOUNT = 500;
export const NEW_CUSTOMER_DELIVERY_ORDERS = 3;
export const REFUND_WINDOW_MS = 24 * 60 * 60 * 1000;
export const CREDIT_DELAY_MS = 24 * 60 * 60 * 1000;
// A valid order that is not yet delivered keeps its reward pending. If it is
// still undelivered this long after its credit time, the reward is voided.
export const UNDELIVERED_REWARD_CUTOFF_MS = 14 * 24 * 60 * 60 * 1000;

export function naira(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function eligibleGoodsValue(subtotal: number, discountAmount: number): number {
  return naira(Math.max(subtotal - discountAmount, 0));
}

export function referralRewardAmount(eligibleGoods: number, ratePercent = REFERRAL_RATE_PERCENT): number {
  if (eligibleGoods <= 0) return 0;
  return naira(eligibleGoods * (ratePercent / 100));
}

export function deliveryDiscountFor(fee: number, discount = NEW_CUSTOMER_DELIVERY_DISCOUNT): number {
  if (fee <= 0) return 0;
  return naira(Math.min(fee, discount));
}
