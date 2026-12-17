import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import {
  createAppJwt,
  getInstallationToken,
  normalizePem,
  readAppConfig,
  resetAppTokenCache,
} from "./app-auth";
import { hasGitHubToken, resolveServerToken } from "./token";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PKCS1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

const ENV_KEYS = [
  "GITHUB_APP_ID",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_APP_INSTALLATION_ID",
  "GITHUB_TOKEN",
] as const;

const realFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[] = [];

function configureApp() {
  process.env.GITHUB_APP_ID = "12345";
  process.env.GITHUB_APP_INSTALLATION_ID = "678";
  process.env.GITHUB_APP_PRIVATE_KEY = PKCS1.replace(/\n/g, "\\n");
}

function respondWith(make: () => Response) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return make();
  }) as typeof fetch;
}

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  resetAppTokenCache();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of ENV_KEYS) delete process.env[key];
  resetAppTokenCache();
});

describe("configuration", () => {
  test("needs all three variables and a numeric installation id", () => {
    expect(readAppConfig({})).toBeNull();
    expect(
      readAppConfig({ GITHUB_APP_ID: "1", GITHUB_APP_PRIVATE_KEY: "k" }),
    ).toBeNull();
    expect(
      readAppConfig({
        GITHUB_APP_ID: "1",
        GITHUB_APP_PRIVATE_KEY: "k",
        GITHUB_APP_INSTALLATION_ID: "abc",
      }),
    ).toBeNull();
    expect(
      readAppConfig({
        GITHUB_APP_ID: " 1 ",
        GITHUB_APP_PRIVATE_KEY: "k",
        GITHUB_APP_INSTALLATION_ID: "2",
      }),
    ).toEqual({ appId: "1", installationId: "2", privateKey: "k" });
  });

  test("accepts the PEM with escaped newlines or base64-encoded", () => {
    expect(normalizePem(PKCS1.replace(/\n/g, "\\n"))).toBe(PKCS1.trim());
    expect(normalizePem(Buffer.from(PKCS1).toString("base64"))).toBe(
      PKCS1.trim(),
    );
  });

  test("an app counts as a token even without GITHUB_TOKEN", () => {
    expect(hasGitHubToken()).toBe(false);
    configureApp();
    expect(hasGitHubToken()).toBe(true);
  });
});

describe("app JWT", () => {
  test("is RS256, signed with the key, issued by the app, short-lived", () => {
    const config = readAppConfig({
      GITHUB_APP_ID: "12345",
      GITHUB_APP_INSTALLATION_ID: "1",
      GITHUB_APP_PRIVATE_KEY: PKCS1,
    });
    if (!config) throw new Error("config expected");
    const now = 1_800_000_000_000;
    const jwt = createAppJwt(config, now);
    const [header = "", payload = "", signature = ""] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims).toEqual({
      iat: now / 1000 - 60,
      exp: now / 1000 + 540,
      iss: "12345",
    });
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        createPublicKey(privateKey),
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
  });
});

describe("installation token", () => {
  test("is minted once and cached until shortly before it expires", async () => {
    configureApp();
    let now = Date.parse("2026-12-17T00:00:00Z");
    respondWith(() =>
      Response.json(
        { token: "ghs_first", expires_at: "2026-12-17T01:00:00Z" },
        { status: 201 },
      ),
    );
    const clock = { now: () => now };
    const [a, b] = await Promise.all([
      getInstallationToken(clock),
      getInstallationToken(clock),
    ]);
    expect([a, b]).toEqual(["ghs_first", "ghs_first"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      "https://api.github.com/app/installations/678/access_tokens",
    );
    expect(calls[0]?.init?.method).toBe("POST");

    now = Date.parse("2026-12-17T00:50:00Z");
    expect(await getInstallationToken(clock)).toBe("ghs_first");
    expect(calls).toHaveLength(1);

    // Within five minutes of expiry: a new token.
    now = Date.parse("2026-12-17T00:56:00Z");
    expect(await getInstallationToken(clock)).toBe("ghs_first");
    expect(calls).toHaveLength(2);
  });

  test("the server credential prefers the app and falls back to GITHUB_TOKEN", async () => {
    process.env.GITHUB_TOKEN = "pat";
    expect(await resolveServerToken()).toBe("pat");

    configureApp();
    respondWith(() =>
      Response.json(
        { token: "ghs_app", expires_at: "2099-01-01T00:00:00Z" },
        { status: 201 },
      ),
    );
    expect(await resolveServerToken()).toBe("ghs_app");
  });

  test("a failed mint falls back and is not retried for a minute", async () => {
    configureApp();
    process.env.GITHUB_TOKEN = "pat";
    let now = 1_000_000;
    respondWith(() => Response.json({ message: "nope" }, { status: 401 }));
    const clock = { now: () => now };
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await getInstallationToken(clock)).toBeNull();
      expect(await getInstallationToken(clock)).toBeNull();
      expect(calls).toHaveLength(1);
      now += 61_000;
      expect(await getInstallationToken(clock)).toBeNull();
      expect(calls).toHaveLength(2);
      resetAppTokenCache();
      expect(await resolveServerToken()).toBe("pat");
    } finally {
      console.warn = warn;
    }
  });
});

describe("during next build", () => {
  test("no credential is used, so prerendering never calls GitHub", async () => {
    process.env.GITHUB_TOKEN = "pat";
    configureApp();
    process.env.NEXT_PHASE = "phase-production-build";
    try {
      expect(hasGitHubToken()).toBe(false);
      expect(await resolveServerToken()).toBeNull();
    } finally {
      delete process.env.NEXT_PHASE;
    }
    expect(hasGitHubToken()).toBe(true);
  });
});
