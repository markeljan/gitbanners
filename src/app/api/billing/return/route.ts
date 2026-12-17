/**
 * GET /api/billing/return?session_id=cs_...
 *
 * Where Stripe Checkout sends the browser after payment. The session is read
 * back from Stripe with the secret key (never trusted from the URL alone),
 * checked to belong to the signed-in user, and its subscription stored, so
 * Plus starts at once even before the webhook arrives. Then redirects to
 * /pricing.
 */
import { requestOrigin } from "@/lib/auth/env";
import { requireUser } from "@/lib/auth/session";
import { billingAvailable } from "@/lib/billing/available";
import {
  retrieveCheckoutSession,
  retrieveSubscription,
} from "@/lib/billing/stripe";
import {
  saveBillingState,
  stateFromSubscription,
} from "@/lib/billing/subscription";
import { PRIVATE_NO_STORE } from "@/lib/http/cache-headers";

const SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;

function back(request: Request, outcome: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      ...PRIVATE_NO_STORE,
      Location: `${requestOrigin(request)}/pricing?checkout=${outcome}#plus`,
    },
  });
}

export async function GET(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("session_id") ?? "";
  if (!billingAvailable() || !SESSION_ID_RE.test(id)) {
    return back(request, "unknown");
  }
  const auth = await requireUser().catch(() => null);
  if (!auth) return back(request, "signed-out");
  try {
    const session = await retrieveCheckoutSession(id);
    if (
      session.client_reference_id !== auth.user.id ||
      session.mode !== "subscription" ||
      !session.subscription
    ) {
      return back(request, "unknown");
    }
    const subscription = await retrieveSubscription(session.subscription);
    await saveBillingState(
      auth.user.id,
      stateFromSubscription(subscription, Date.now()),
    );
    return back(request, "success");
  } catch (error) {
    console.error(
      "[billing] return sync failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    // The webhook or the next re-check will still pick it up.
    return back(request, "pending");
  }
}
