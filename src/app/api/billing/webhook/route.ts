/**
 * POST /api/billing/webhook
 *
 * Stripe webhook endpoint. The body is verified against `Stripe-Signature`
 * with `STRIPE_WEBHOOK_SECRET` before anything is read from it; an
 * unverified request gets 400 and changes nothing.
 */
import { webhookSecret } from "@/lib/billing/config";
import {
  handleStripeEvent,
  parseEvent,
  verifyStripeSignature,
} from "@/lib/billing/webhook";
import { StoreUnavailableError } from "@/lib/store";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const secret = webhookSecret();
  if (!secret) {
    return Response.json(
      { error: "Webhooks are not configured" },
      { status: 503, headers: NO_STORE },
    );
  }
  const payload = await request.text();
  if (
    !verifyStripeSignature(
      payload,
      request.headers.get("stripe-signature"),
      secret,
    )
  ) {
    return Response.json(
      { error: "Invalid signature" },
      { status: 400, headers: NO_STORE },
    );
  }
  const event = parseEvent(payload);
  if (!event) {
    return Response.json(
      { error: "Malformed event" },
      { status: 400, headers: NO_STORE },
    );
  }
  try {
    const outcome = await handleStripeEvent(event);
    return Response.json(
      { received: true, handled: outcome.handled },
      { headers: NO_STORE },
    );
  } catch (error) {
    // Non-2xx makes Stripe retry with back-off, which is what a store or
    // Stripe outage needs.
    if (!(error instanceof StoreUnavailableError)) {
      console.error(
        `[billing] webhook ${event.type} failed:`,
        error instanceof Error ? error.message : "unknown error",
      );
    }
    return Response.json(
      { error: "Temporarily unavailable" },
      { status: 503, headers: NO_STORE },
    );
  }
}
