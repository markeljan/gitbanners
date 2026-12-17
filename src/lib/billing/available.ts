import "server-only";
import { accountsAvailable } from "@/lib/auth/env";
import { stripeKey } from "./config";

/**
 * Whether Plus can be bought on this deployment: a usable Stripe key (test,
 * or live with `STRIPE_LIVE_MODE=1`) and working accounts to attach it to.
 * When false the pricing page shows "Coming soon" and the billing routes
 * answer 503, so a deployment without keys never errors.
 */
export function billingAvailable(): boolean {
  return stripeKey() !== null && accountsAvailable();
}
