/**
 * Server credentials from a GitHub App installation.
 *
 * Why: a personal access token shares one 5,000 requests/hour budget with
 * everything else its owner does on GitHub. An installation token has its
 * own budget, owned by the app, so banner traffic can never lock the
 * maintainer out of their own account (and vice versa).
 *
 * Configured with three variables, all required:
 *
 * - `GITHUB_APP_ID`: the numeric App ID (or the Client ID, both work as `iss`).
 * - `GITHUB_APP_PRIVATE_KEY`: the PEM GitHub generated. Real newlines,
 *   `\n` escapes and base64 of the whole PEM are all accepted, so it can be
 *   pasted into any dashboard field.
 * - `GITHUB_APP_INSTALLATION_ID`: the installation whose token is used.
 *
 * An installation token lives one hour. It is cached in this process until
 * five minutes before it expires, and concurrent callers share one mint.
 * Minting needs no installation quota, only the app's JWT.
 *
 * Never logs or throws a token or the key; errors name the step that failed.
 */
import { createPrivateKey, type KeyObject, sign } from "node:crypto";

const API_ORIGIN = "https://api.github.com";
const API_VERSION = "2026-03-10";
/** Refresh this long before GitHub's `expires_at`. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** After a failed mint, do not try again for this long. */
const FAILURE_BACKOFF_MS = 60 * 1000;
const MINT_TIMEOUT_MS = 5_000;

export interface AppConfig {
  appId: string;
  installationId: string;
  privateKey: string;
}

/** The three variables, or `null` unless all of them are set. */
export function readAppConfig(
  env: Record<string, string | undefined> = process.env,
): AppConfig | null {
  const appId = env.GITHUB_APP_ID?.trim();
  const installationId = env.GITHUB_APP_INSTALLATION_ID?.trim();
  const privateKey = env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!appId || !installationId || !privateKey) return null;
  if (!/^\d+$/.test(installationId)) return null;
  return { appId, installationId, privateKey };
}

/** Whether a GitHub App is configured (says nothing about whether it works). */
export function hasAppConfig(): boolean {
  return readAppConfig() !== null;
}

/** Accepts the PEM as pasted, with `\n` escapes, or base64-encoded. */
export function normalizePem(raw: string): string {
  const value = raw.trim();
  if (value.includes("-----BEGIN")) return value.replace(/\\n/g, "\n").trim();
  return Buffer.from(value, "base64").toString("utf8").trim();
}

const base64url = (input: Buffer | string): string =>
  Buffer.from(input).toString("base64url");

let keyCache: { pem: string; key: KeyObject } | null = null;

function privateKeyFor(pem: string): KeyObject {
  if (keyCache?.pem !== pem) {
    // Accepts both PKCS#1 ("BEGIN RSA PRIVATE KEY", what GitHub hands out)
    // and PKCS#8.
    keyCache = { pem, key: createPrivateKey(normalizePem(pem)) };
  }
  return keyCache.key;
}

/**
 * The app's own JWT (RS256), valid for nine minutes. `iat` is backdated a
 * minute against clock drift, as GitHub recommends.
 */
export function createAppJwt(config: AppConfig, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: config.appId }),
  );
  const input = `${header}.${payload}`;
  const signature = sign(
    "RSA-SHA256",
    Buffer.from(input),
    privateKeyFor(config.privateKey),
  );
  return `${input}.${base64url(signature)}`;
}

interface CachedToken {
  token: string;
  /** Epoch ms after which the token must not be used any more. */
  refreshAt: number;
  /** Which configuration minted it, so a changed variable takes effect. */
  configKey: string;
}

let cached: CachedToken | null = null;
let pending: Promise<string> | null = null;
let failedUntil = 0;

const configKeyOf = (config: AppConfig) =>
  `${config.appId}:${config.installationId}`;

async function mint(config: AppConfig, now: () => number): Promise<string> {
  const response = await fetch(
    `${API_ORIGIN}/app/installations/${config.installationId}/access_tokens`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${createAppJwt(config, now())}`,
        "User-Agent": "gitbanners",
        "X-GitHub-Api-Version": API_VERSION,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    },
  );
  if (response.status !== 201) {
    throw new Error(
      `GitHub App installation token request answered HTTP ${response.status}`,
    );
  }
  const body = (await response.json()) as {
    token?: unknown;
    expires_at?: unknown;
  };
  if (typeof body.token !== "string" || !body.token) {
    throw new Error("GitHub App installation token response had no token");
  }
  const expires =
    typeof body.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  const expiresAt = Number.isFinite(expires) ? expires : now() + 60 * 60_000;
  cached = {
    token: body.token,
    refreshAt: expiresAt - REFRESH_MARGIN_MS,
    configKey: configKeyOf(config),
  };
  return body.token;
}

/**
 * A valid installation token, or `null` when no app is configured or GitHub
 * would not issue one (the caller then falls back to `GITHUB_TOKEN`).
 * A failed mint is not retried for a minute, so an app misconfiguration does
 * not add a doomed request to every page view.
 */
export async function getInstallationToken(
  options: { now?: () => number } = {},
): Promise<string | null> {
  const config = readAppConfig();
  if (!config) return null;
  const now = options.now ?? Date.now;
  if (
    cached &&
    cached.configKey === configKeyOf(config) &&
    now() < cached.refreshAt
  ) {
    return cached.token;
  }
  if (now() < failedUntil) return null;
  if (!pending) {
    pending = mint(config, now).finally(() => {
      pending = null;
    });
  }
  try {
    return await pending;
  } catch (error) {
    failedUntil = now() + FAILURE_BACKOFF_MS;
    console.warn(
      `[github] app token unavailable, falling back to GITHUB_TOKEN: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
    return null;
  }
}

/** Tests only: forget the cached token, key and back-off. */
export function resetAppTokenCache(): void {
  cached = null;
  pending = null;
  failedUntil = 0;
  keyCache = null;
}
