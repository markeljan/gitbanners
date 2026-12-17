/**
 * Plus subscription state in the account store, and the rules that turn
 * Stripe's subscription objects into it.
 *
 * `billing:{userId}` holds the last state Stripe told us about. Webhooks keep
 * it current; without a webhook secret the return from checkout writes it and
 * a re-check every few hours picks up renewals and cancellations. When Stripe
 * cannot be asked, the last known state stays: an outage never takes Plus
 * away from someone who paid.
 */
import "server-only";
import { getStore, keys, type Store } from "@/lib/store";
import { isActiveStatus, stripeKey } from "./config";
import type { StripeSubscription } from "./stripe";

export interface BillingState {
  customerId: string;
  subscriptionId: string | null;
  /** Stripe's subscription status (`active`, `canceled`, ...). */
  status: string;
  interval: "month" | "year" | null;
  cancelAtPeriodEnd: boolean;
  /** Epoch seconds, `null` when unknown. */
  periodEnd: number | null;
  /** Epoch ms of the Stripe event or read this state comes from. */
  observedAt: number;
  /** Epoch ms of the last confirmation from Stripe. */
  checkedAt: number;
}

/** How long a stored state is trusted before Stripe is asked again. */
export const BILLING_RECHECK_MS = 6 * 60 * 60 * 1000;

export function parseBillingState(doc: unknown): BillingState | null {
  if (typeof doc !== "object" || doc === null) return null;
  const value = doc as Partial<BillingState>;
  if (
    typeof value.customerId !== "string" ||
    typeof value.status !== "string" ||
    typeof value.observedAt !== "number"
  ) {
    return null;
  }
  return {
    customerId: value.customerId,
    subscriptionId:
      typeof value.subscriptionId === "string" ? value.subscriptionId : null,
    status: value.status,
    interval:
      value.interval === "month" || value.interval === "year"
        ? value.interval
        : null,
    cancelAtPeriodEnd: value.cancelAtPeriodEnd === true,
    periodEnd: typeof value.periodEnd === "number" ? value.periodEnd : null,
    observedAt: value.observedAt,
    checkedAt:
      typeof value.checkedAt === "number" ? value.checkedAt : value.observedAt,
  };
}

/** A Stripe subscription as the state we keep. */
export function stateFromSubscription(
  subscription: StripeSubscription,
  observedAt: number,
): BillingState {
  const item = subscription.items?.data?.[0];
  const interval = item?.price?.recurring?.interval;
  return {
    customerId: subscription.customer,
    subscriptionId: subscription.id,
    status: subscription.status,
    interval: interval === "month" || interval === "year" ? interval : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
    periodEnd:
      item?.current_period_end ?? subscription.current_period_end ?? null,
    observedAt,
    checkedAt: observedAt,
  };
}

export async function getBillingState(
  userId: string,
  store: Store = getStore(),
): Promise<BillingState | null> {
  return parseBillingState(await store.get(keys.billing(userId)));
}

/**
 * Stores a state unless a newer one is already there: webhooks can arrive out
 * of order, and a late `updated` must not undo a `deleted`.
 * Returns whether it was written.
 */
export async function saveBillingState(
  userId: string,
  state: BillingState,
  store: Store = getStore(),
): Promise<boolean> {
  const current = await getBillingState(userId, store);
  if (
    current &&
    current.observedAt > state.observedAt &&
    current.subscriptionId === state.subscriptionId
  ) {
    return false;
  }
  await store.atomic([
    { op: "set", key: keys.billing(userId), value: state },
    {
      op: "set",
      key: keys.stripeCustomer(state.customerId),
      value: { userId },
    },
  ]);
  return true;
}

/** The user a Stripe customer belongs to, or `null`. */
export async function userForCustomer(
  customerId: string,
  store: Store = getStore(),
): Promise<string | null> {
  const doc = await store.get(keys.stripeCustomer(customerId));
  if (typeof doc !== "object" || doc === null) return null;
  const { userId } = doc as { userId?: unknown };
  return typeof userId === "string" ? userId : null;
}

export interface PlusDeps {
  store: Store;
  now: () => number;
  /** Reads a subscription from Stripe; injectable for tests. */
  retrieve: (id: string) => Promise<StripeSubscription>;
}

const retrieveLazily = async (id: string) => {
  const { retrieveSubscription } = await import("./stripe");
  return retrieveSubscription(id);
};

/**
 * Whether the user has Plus right now. One store read while the state is
 * fresh; after {@link BILLING_RECHECK_MS} Stripe is asked once more (only
 * when billing is configured), keeping the last state if it does not answer.
 */
export async function hasPlus(
  userId: string,
  deps: Partial<PlusDeps> = {},
): Promise<boolean> {
  const store = deps.store ?? getStore();
  const now = deps.now ?? Date.now;
  const state = await getBillingState(userId, store);
  if (!state) return false;
  const stale = now() - state.checkedAt >= BILLING_RECHECK_MS;
  if (!stale || !state.subscriptionId || !stripeKey()) {
    return isActiveStatus(state.status);
  }
  try {
    const subscription = await (deps.retrieve ?? retrieveLazily)(
      state.subscriptionId,
    );
    const fresh = stateFromSubscription(subscription, now());
    await saveBillingState(userId, fresh, store);
    return isActiveStatus(fresh.status);
  } catch {
    await store.set(keys.billing(userId), { ...state, checkedAt: now() });
    return isActiveStatus(state.status);
  }
}
