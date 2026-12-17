/**
 * GitBanners Plus: the paid plan, billed by Stripe.
 *
 * Plain data and environment checks with no server imports, so the pricing
 * copy can quote the same prices the checkout charges.
 *
 * Environment:
 *
 * - `STRIPE_SECRET_KEY`: required. Without it the pricing page shows
 *   "Coming soon" instead of a checkout button, and nothing calls Stripe.
 * - `STRIPE_WEBHOOK_SECRET`: recommended. Subscription changes then arrive
 *   at once; without it they are picked up on return from checkout and by a
 *   re-check every few hours.
 * - `STRIPE_LIVE_MODE=1`: required before a live key (`sk_live_`,
 *   `rk_live_`) is used at all. Any other value keeps billing in test mode, so
 *   a live key pasted by mistake cannot charge anyone.
 */

export type BillingInterval = "month" | "year";

export interface PlusPrice {
  interval: BillingInterval;
  /** Smallest currency unit (cents). */
  amount: number;
  currency: "usd";
  /** As shown in copy, "$5". */
  label: string;
  /** Stripe price lookup key, so prices are found again instead of duplicated. */
  lookupKey: string;
}

export const PLUS_PRICES: Readonly<Record<BillingInterval, PlusPrice>> =
  Object.freeze({
    month: {
      interval: "month",
      amount: 500,
      currency: "usd",
      label: "$5",
      lookupKey: "gitbanners_plus_monthly_usd_500",
    },
    year: {
      interval: "year",
      amount: 4800,
      currency: "usd",
      label: "$48",
      lookupKey: "gitbanners_plus_yearly_usd_4800",
    },
  });

/** "$5 a month or $48 a year". */
export function plusPriceText(): string {
  return `${PLUS_PRICES.month.label} a month or ${PLUS_PRICES.year.label} a year`;
}

/** How many months a yearly subscription saves, for copy: 2.4 -> "2". */
export function yearlySavingMonths(): number {
  return Math.floor(
    (PLUS_PRICES.month.amount * 12 - PLUS_PRICES.year.amount) /
      PLUS_PRICES.month.amount,
  );
}

export const PLUS_PRODUCT_NAME = "GitBanners Plus";

export type StripeMode = "test" | "live";

/**
 * The Stripe key to use and its mode, or `null` when billing is off:
 * no key, a key of unknown shape, or a live key without `STRIPE_LIVE_MODE=1`.
 */
export function stripeKey(
  env: Record<string, string | undefined> = process.env,
): { key: string; mode: StripeMode } | null {
  const key = env.STRIPE_SECRET_KEY?.trim();
  if (!key) return null;
  if (/^(sk|rk)_test_/.test(key)) return { key, mode: "test" };
  if (/^(sk|rk)_live_/.test(key)) {
    return env.STRIPE_LIVE_MODE === "1" ? { key, mode: "live" } : null;
  }
  return null;
}

/** The webhook signing secret, or `null`. */
export function webhookSecret(
  env: Record<string, string | undefined> = process.env,
): string | null {
  return env.STRIPE_WEBHOOK_SECRET?.trim() || null;
}

/** Subscription states that keep Plus on. `past_due`: Stripe is still retrying. */
const ACTIVE = new Set(["active", "trialing", "past_due"]);

export function isActiveStatus(status: string | null | undefined): boolean {
  return typeof status === "string" && ACTIVE.has(status);
}
