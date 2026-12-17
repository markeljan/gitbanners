"use client";

import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { useState } from "react";
import { GithubMark } from "@/components/github-mark";
import {
  useBillingAvailable,
  useSignInAvailable,
} from "@/components/providers";
import { signInHref } from "@/components/site/links";
import { ApiProblem } from "@/hooks/api";
import { useMe } from "@/hooks/use-me";
import { type BillingInterval, PLUS_PRICES } from "@/lib/billing/config";

const RETURN_TO = "/pricing#plus";

/** POSTs to a billing route and follows the `{ url }` it answers with. */
async function goTo(path: string, body?: object): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    credentials: "same-origin",
  });
  const data: unknown = await response.json().catch(() => null);
  const url =
    typeof data === "object" && data !== null && "url" in data
      ? data.url
      : null;
  if (!response.ok || typeof url !== "string" || !url.startsWith("https://")) {
    const detail =
      typeof data === "object" && data !== null && "detail" in data
        ? String(data.detail)
        : "Something went wrong. Try again shortly.";
    throw new ApiProblem(response.status, "billing", detail);
  }
  window.location.assign(url);
}

function periodEndText(seconds: number | null): string {
  if (seconds === null) return "";
  return new Date(seconds * 1000).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * The Plus plan's action, by who is looking:
 *
 * - billing not configured on this deployment: "Coming soon", no button;
 * - signed out: "Sign in with GitHub" first, so the subscription has an
 *   account to belong to;
 * - signed in without Plus: monthly and yearly checkout;
 * - on Plus: its state and "Manage subscription" (Stripe Customer Portal).
 */
export function PlusAction() {
  const billingAvailable = useBillingAvailable();
  const signInAvailable = useSignInAvailable();
  const { status, entitlements, subscription, user } = useMe();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!billingAvailable || !signInAvailable) {
    return (
      <div className="gb-plan-state">
        <StatusDot variant="neutral" label="Coming soon" />
        <span>
          <strong>Coming soon.</strong> Plus is not on sale yet. Pro, for one
          star, is available now.
        </span>
      </div>
    );
  }

  const run = (key: string, action: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    action().catch((cause: unknown) => {
      setBusy(null);
      setError(
        cause instanceof Error
          ? cause.message
          : "Something went wrong. Try again shortly.",
      );
    });
  };

  const errorNote = error ? (
    <Text as="p" type="supporting" color="secondary" role="alert">
      {error}
    </Text>
  ) : null;

  if (status === "signed-in" && entitlements.plan === "plus") {
    const ends = subscription?.cancelAtPeriodEnd
      ? `Ends on ${periodEndText(subscription.periodEnd)}.`
      : subscription?.periodEnd
        ? `Renews on ${periodEndText(subscription.periodEnd)}.`
        : "";
    return (
      <div className="gb-plan-actions">
        <div className="gb-plan-state">
          <StatusDot variant="success" label="Plus is active" />
          <span>
            <strong>You are on Plus</strong>
            {user ? `, signed in as ${user.login}. ` : ". "}
            {ends}
          </span>
        </div>
        <Button
          label="Manage subscription"
          width="100%"
          isLoading={busy === "portal"}
          onClick={() => run("portal", () => goTo("/api/billing/portal"))}
        />
        {errorNote}
      </div>
    );
  }

  if (status === "signed-in") {
    const subscribe = (interval: BillingInterval) =>
      run(interval, () => goTo("/api/billing/checkout", { interval }));
    return (
      <div className="gb-plan-actions">
        <Button
          label={`Subscribe for ${PLUS_PRICES.month.label} a month`}
          variant="primary"
          width="100%"
          isLoading={busy === "month"}
          isDisabled={busy !== null}
          onClick={() => subscribe("month")}
        />
        <Button
          label={`Or ${PLUS_PRICES.year.label} a year`}
          width="100%"
          isLoading={busy === "year"}
          isDisabled={busy !== null}
          onClick={() => subscribe("year")}
        />
        {subscription && subscription.status !== "canceled" ? (
          <Button
            label="Manage billing"
            width="100%"
            isDisabled={busy !== null}
            onClick={() => run("portal", () => goTo("/api/billing/portal"))}
          />
        ) : null}
        {errorNote}
      </div>
    );
  }

  return (
    <div className="gb-plan-actions">
      <Button
        label="Sign in with GitHub to subscribe"
        variant="primary"
        href={signInHref(RETURN_TO)}
        as="a"
        icon={<Icon icon={GithubMark} />}
        isLoading={status === "loading"}
        width="100%"
      />
    </div>
  );
}
