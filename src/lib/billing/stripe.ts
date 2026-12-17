/**
 * The few Stripe API calls Plus needs, over `fetch`. No SDK: four endpoints
 * do not justify a dependency in every server bundle.
 *
 * The secret key only ever travels in the `Authorization` header to
 * api.stripe.com and is never logged.
 */
import "server-only";
import {
  type BillingInterval,
  PLUS_PRICES,
  PLUS_PRODUCT_NAME,
  stripeKey,
} from "./config";

const API = "https://api.stripe.com/v1";
const TIMEOUT_MS = 8_000;

export class StripeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "StripeError";
  }
}

type Params = Record<string, string | number | boolean | null | undefined>;

/** `application/x-www-form-urlencoded` as Stripe expects; nulls are left out. */
export function formBody(params: Params): string {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    body.append(key, String(value));
  }
  return body.toString();
}

async function call<T>(
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Params = {},
  options: { idempotencyKey?: string } = {},
): Promise<T> {
  const credentials = stripeKey();
  if (!credentials) throw new StripeError("Billing is not configured", 503);
  const query = method === "GET" ? `?${formBody(params)}` : "";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${credentials.key}`,
  };
  if (method !== "GET") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  const response = await fetch(`${API}${path}${query}`, {
    method,
    headers,
    body: method === "GET" ? undefined : formBody(params),
    cache: "no-store",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { error?: { message?: string } })
    | null;
  if (!response.ok || body === null) {
    const message = body?.error?.message ?? `HTTP ${response.status}`;
    throw new StripeError(
      `Stripe ${method} ${path.split("?")[0]}: ${message}`,
      response.status,
    );
  }
  return body;
}

interface StripeList<T> {
  data: T[];
}

/** The fields of a Stripe subscription this app reads. */
export interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  cancel_at_period_end?: boolean;
  /** Older API versions. */
  current_period_end?: number;
  metadata?: Record<string, string>;
  items?: {
    data?: {
      current_period_end?: number;
      price?: { recurring?: { interval?: string } | null };
    }[];
  };
}

/** The fields of a Checkout Session this app reads. */
export interface StripeCheckoutSession {
  id: string;
  url: string | null;
  mode: string;
  status?: string;
  client_reference_id: string | null;
  customer: string | null;
  subscription: string | null;
}

/** Price ids by interval, per process: found once by lookup key. */
const priceIds = new Map<BillingInterval, Promise<string>>();

/**
 * The Stripe price of an interval, created with its product on first use and
 * found by lookup key afterwards, so the catalog never fills with duplicates.
 */
export function ensurePrice(interval: BillingInterval): Promise<string> {
  let pending = priceIds.get(interval);
  if (!pending) {
    pending = findOrCreatePrice(interval).catch((error: unknown) => {
      priceIds.delete(interval);
      throw error;
    });
    priceIds.set(interval, pending);
  }
  return pending;
}

async function findOrCreatePrice(interval: BillingInterval): Promise<string> {
  const price = PLUS_PRICES[interval];
  const found = await call<StripeList<{ id: string }>>("GET", "/prices", {
    "lookup_keys[]": price.lookupKey,
    active: true,
    limit: 1,
  });
  const existing = found.data[0];
  if (existing) return existing.id;
  const product = await call<{ id: string }>(
    "POST",
    "/products",
    { name: PLUS_PRODUCT_NAME, "metadata[app]": "gitbanners" },
    { idempotencyKey: "gitbanners-plus-product-v1" },
  );
  const created = await call<{ id: string }>(
    "POST",
    "/prices",
    {
      product: product.id,
      currency: price.currency,
      unit_amount: price.amount,
      "recurring[interval]": price.interval,
      lookup_key: price.lookupKey,
      transfer_lookup_key: true,
    },
    { idempotencyKey: `gitbanners-plus-price-${price.lookupKey}` },
  );
  return created.id;
}

export interface CheckoutInput {
  userId: string;
  login: string;
  interval: BillingInterval;
  /** An existing customer of this user, so one person stays one customer. */
  customerId: string | null;
  /** Absolute URLs. `{CHECKOUT_SESSION_ID}` is filled in by Stripe. */
  successUrl: string;
  cancelUrl: string;
}

/** The parameters of the Checkout Session, separate so they can be tested. */
export function checkoutParams(input: CheckoutInput, priceId: string): Params {
  return {
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": 1,
    client_reference_id: input.userId,
    customer: input.customerId,
    "metadata[userId]": input.userId,
    "metadata[login]": input.login,
    "subscription_data[metadata][userId]": input.userId,
    "subscription_data[metadata][login]": input.login,
    allow_promotion_codes: true,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
  };
}

export async function createCheckoutSession(
  input: CheckoutInput,
): Promise<StripeCheckoutSession> {
  const priceId = await ensurePrice(input.interval);
  return call<StripeCheckoutSession>(
    "POST",
    "/checkout/sessions",
    checkoutParams(input, priceId),
  );
}

export function retrieveCheckoutSession(
  id: string,
): Promise<StripeCheckoutSession> {
  return call<StripeCheckoutSession>(
    "GET",
    `/checkout/sessions/${encodeURIComponent(id)}`,
  );
}

export function retrieveSubscription(id: string): Promise<StripeSubscription> {
  return call<StripeSubscription>(
    "GET",
    `/subscriptions/${encodeURIComponent(id)}`,
  );
}

/** Ends a subscription at once. Used when an account is deleted. */
export function cancelSubscription(id: string): Promise<StripeSubscription> {
  return call<StripeSubscription>(
    "DELETE",
    `/subscriptions/${encodeURIComponent(id)}`,
  );
}

let portalConfiguration: Promise<string> | null = null;

/**
 * A Customer Portal configuration: the account's default when it has one,
 * otherwise one created here, so the portal works on a fresh account
 * without a visit to the dashboard.
 */
function ensurePortalConfiguration(): Promise<string> {
  portalConfiguration ??= (async () => {
    const found = await call<StripeList<{ id: string }>>(
      "GET",
      "/billing_portal/configurations",
      { is_default: true, active: true, limit: 1 },
    );
    const existing = found.data[0];
    if (existing) return existing.id;
    const created = await call<{ id: string }>(
      "POST",
      "/billing_portal/configurations",
      {
        "features[invoice_history][enabled]": true,
        "features[payment_method_update][enabled]": true,
        "features[subscription_cancel][enabled]": true,
        "features[subscription_cancel][mode]": "at_period_end",
        "features[customer_update][enabled]": true,
        "features[customer_update][allowed_updates][0]": "email",
        "features[customer_update][allowed_updates][1]": "address",
        "features[customer_update][allowed_updates][2]": "tax_id",
      },
      { idempotencyKey: "gitbanners-portal-config-v1" },
    );
    return created.id;
  })().catch((error: unknown) => {
    portalConfiguration = null;
    throw error;
  });
  return portalConfiguration;
}

export async function createPortalSession(
  customerId: string,
  returnUrl: string,
): Promise<{ url: string }> {
  const configuration = await ensurePortalConfiguration();
  return call<{ url: string }>("POST", "/billing_portal/sessions", {
    customer: customerId,
    return_url: returnUrl,
    configuration,
  });
}

/** Tests only. */
export function resetStripeCaches(): void {
  priceIds.clear();
  portalConfiguration = null;
}
