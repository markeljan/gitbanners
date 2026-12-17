/**
 * Stripe webhooks: signature verification and the events Plus listens to.
 *
 * Endpoint: `POST /api/billing/webhook`. Events:
 *   checkout.session.completed,
 *   customer.subscription.created / updated / deleted.
 * Anything else is acknowledged and ignored.
 */
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getStore, type Store } from "@/lib/store";
import type { StripeCheckoutSession, StripeSubscription } from "./stripe";
import {
  saveBillingState,
  stateFromSubscription,
  userForCustomer,
} from "./subscription";

/** Stripe's default: reject signatures older than five minutes (replays). */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * Verifies a `Stripe-Signature` header (`t=...,v1=...`) over the raw body:
 * HMAC-SHA256 of `${t}.${body}` with the endpoint secret, compared in
 * constant time, with the timestamp inside the tolerance.
 */
export function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  tolerance = SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  if (!header) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (!key || !value) continue;
    if (key.trim() === "t") timestamp = Number(value);
    if (key.trim() === "v1") signatures.push(value.trim());
  }
  if (timestamp === null || !Number.isFinite(timestamp)) return false;
  if (Math.abs(nowSeconds - timestamp) > tolerance) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`, "utf8")
    .digest();
  return signatures.some((signature) => {
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export interface StripeEvent {
  id: string;
  type: string;
  /** Epoch seconds. */
  created: number;
  data: { object: unknown };
}

export function parseEvent(payload: string): StripeEvent | null {
  try {
    const event = JSON.parse(payload) as Partial<StripeEvent>;
    if (
      typeof event.id !== "string" ||
      typeof event.type !== "string" ||
      typeof event.created !== "number" ||
      typeof event.data !== "object" ||
      event.data === null
    ) {
      return null;
    }
    return event as StripeEvent;
  } catch {
    return null;
  }
}

export interface WebhookDeps {
  store: Store;
  /** Reads a subscription from Stripe (checkout completion carries only its id). */
  retrieve: (id: string) => Promise<StripeSubscription>;
}

export type WebhookOutcome =
  | { handled: true; userId: string }
  | { handled: false; reason: string };

async function owner(
  subscription: StripeSubscription,
  store: Store,
): Promise<string | null> {
  const fromMetadata = subscription.metadata?.userId;
  if (fromMetadata && /^\d+$/.test(fromMetadata)) return fromMetadata;
  return userForCustomer(subscription.customer, store);
}

/** Applies one verified event to the account store. */
export async function handleStripeEvent(
  event: StripeEvent,
  deps: Partial<WebhookDeps> = {},
): Promise<WebhookOutcome> {
  const store = deps.store ?? getStore();
  const observedAt = event.created * 1000;

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as StripeCheckoutSession;
    const userId = session.client_reference_id;
    if (session.mode !== "subscription" || !session.subscription) {
      return { handled: false, reason: "not a subscription checkout" };
    }
    if (!userId || !/^\d+$/.test(userId)) {
      return { handled: false, reason: "no user on the session" };
    }
    const retrieve =
      deps.retrieve ??
      (async (id: string) => {
        const { retrieveSubscription } = await import("./stripe");
        return retrieveSubscription(id);
      });
    const subscription = await retrieve(session.subscription);
    await saveBillingState(
      userId,
      stateFromSubscription(subscription, observedAt),
      store,
    );
    return { handled: true, userId };
  }

  if (
    event.type === "customer.subscription.created" ||
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const subscription = event.data.object as StripeSubscription;
    const userId = await owner(subscription, store);
    if (!userId) return { handled: false, reason: "unknown customer" };
    await saveBillingState(
      userId,
      stateFromSubscription(subscription, observedAt),
      store,
    );
    return { handled: true, userId };
  }

  return { handled: false, reason: `ignored ${event.type}` };
}
