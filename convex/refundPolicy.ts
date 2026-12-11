// The 14-day money-back guarantee: pure rules, shared by refunds.ts and tests.

export const REFUND_WINDOW_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

// One refund per person: the same mailbox under different spellings counts
// once. Lowercased; "+tag" removed; dots removed for Gmail addresses (Gmail
// ignores them).
export function normalizeEmailKey(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

export type RefundableOrder = {
  id: string;
  createdAt: string;
  status: string;
  /** What the order charged, in cents. A $0 order (e.g. at the start of a trial) is not a payment. */
  totalAmount: number;
  refundableAmount: number;
};

export type RefundDecision =
  { kind: "eligible"; order: RefundableOrder } | { kind: "rejected"; reason: string };

// Only the team's first payment, within the window, can be refunded.
// Renewals are not covered. "First payment" means the first order that
// charged money: after a trial it can carry any billing reason, and a $0
// order at checkout doesn't count.
export function decideRefund(orders: RefundableOrder[], now: number): RefundDecision {
  const paid = orders
    .filter((order) => order.status === "paid" || order.status === "partially_refunded")
    .filter((order) => order.totalAmount > 0)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (orders.some((order) => order.status === "refunded")) {
    return { kind: "rejected", reason: "This team has already been refunded." };
  }
  const first = paid[0];
  if (!first) {
    return { kind: "rejected", reason: "There is no payment on this team to refund." };
  }
  if (paid.length > 1) {
    return {
      kind: "rejected",
      reason: "Only the first payment can be refunded. Renewals are not covered.",
    };
  }
  const paidAt = Date.parse(first.createdAt);
  if (!Number.isFinite(paidAt) || now - paidAt > REFUND_WINDOW_DAYS * DAY_MS) {
    return {
      kind: "rejected",
      reason: `Refunds are available for ${REFUND_WINDOW_DAYS} days after the first payment.`,
    };
  }
  if (first.refundableAmount <= 0) {
    return { kind: "rejected", reason: "This payment has nothing left to refund." };
  }
  return { kind: "eligible", order: first };
}
