/**
 * Server credential for the GitHub API.
 *
 * Production prefers a GitHub App (`GITHUB_APP_*`, see `app-auth.ts` and
 * docs/github-app.md) and otherwise reads `GITHUB_TOKEN`. In local development the
 * GitHub CLI's token is used as a fallback so `bun dev` and the scripts work
 * with zero configuration. Unit tests never shell out: they must behave the
 * same on a laptop with `gh` signed in and on a CI runner without it.
 *
 * The token is never logged, never put into an error message and never
 * leaves this process except in the `Authorization` header to api.github.com.
 *
 * Which token: one of a dedicated account (or a GitHub App installation)
 * with no scopes beyond public access. The queries are public-only whoever
 * owns the token, with one exception GitHub offers no switch for: its schema
 * documents that a token with the `read:user` scope includes its OWN owner's
 * private contributions in that owner's calendar. A token that belongs to
 * nobody with a banner cannot leak anything.
 */
import { execFileSync } from "node:child_process";
import { getInstallationToken, hasAppConfig } from "./app-auth";

/**
 * True inside `next build`. The build never calls GitHub: prerendered pages
 * are drawn from the bundled samples (as on a CI runner without a token) and
 * refreshed from GitHub at runtime. Next records any error thrown inside a
 * `'use cache'` function as a render error, so a throttled or refused token
 * during the build would otherwise fail the whole deployment.
 */
function building(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

/** `undefined` = not looked up yet, `null` = looked up and unavailable. */
let cliToken: string | null | undefined;

function readCliToken(): string | null {
  try {
    const out = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      // stderr is dropped: `gh` prints sign-in hints there when logged out.
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3_000,
    });
    return out.trim() || null;
  } catch {
    // `gh` is not installed, not signed in, or too slow: no token, no noise.
    return null;
  }
}

/**
 * The server's GitHub token, or `null` when none is configured.
 *
 * `GITHUB_TOKEN` wins. Only when it is unset and `NODE_ENV` is neither
 * `production` nor `test`, `gh auth token` is consulted once per process.
 */
export function getServerToken(): string | null {
  if (building()) return null;
  const fromEnv = process.env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const mode = process.env.NODE_ENV;
  if (mode === "production" || mode === "test") return null;
  if (cliToken === undefined) cliToken = readCliToken();
  return cliToken;
}

/**
 * The credential every server request uses: a GitHub App installation token
 * when an app is configured (`app-auth.ts`), so banner traffic has its own
 * rate limit, otherwise {@link getServerToken}. When the app cannot issue a
 * token, `GITHUB_TOKEN` takes over, so a broken app never takes the site down.
 */
export async function resolveServerToken(): Promise<string | null> {
  if (building()) return null;
  return (await getInstallationToken()) ?? getServerToken();
}

/**
 * Whether authenticated requests are possible. When false the data layer
 * degrades to bundled samples and the tokenless fallback (`fallback.ts`).
 */
export function hasGitHubToken(): boolean {
  if (building()) return false;
  return hasAppConfig() || getServerToken() !== null;
}
