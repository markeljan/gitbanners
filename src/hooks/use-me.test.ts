import { describe, expect, test } from "bun:test";
import { FREE, PLUS, PRO } from "@/lib/pro/entitlements";
import { hasSessionHint, parseMe } from "./use-me";

describe("hasSessionHint", () => {
  test("finds the hint cookie, with or without the __Host- prefix", () => {
    expect(hasSessionHint("gb_in=1")).toBe(true);
    expect(hasSessionHint("theme=dark; gb_in=1; other=2")).toBe(true);
    expect(hasSessionHint("a=b; __Host-gb_in=1")).toBe(true);
  });
  test("ignores look-alikes", () => {
    expect(hasSessionHint("")).toBe(false);
    expect(hasSessionHint("gb_in=0")).toBe(false);
    expect(hasSessionHint("xgb_in=1")).toBe(false);
    expect(hasSessionHint("gb_session=abc")).toBe(false);
  });
});

describe("parseMe", () => {
  const banners = { count: 2, max: 50 };
  test("reads a signed-in body, with the id as the store keeps it", () => {
    const me = parseMe({
      user: {
        id: "12901349",
        login: "markeljan",
        name: null,
        avatarUrl: "https://avatars.githubusercontent.com/u/12901349?v=4",
      },
      pro: true,
      entitlements: PRO,
      banners,
    });
    expect(me.user?.id).toBe("12901349");
    expect(me.user?.login).toBe("markeljan");
    expect(me.pro).toBe(true);
    expect(me.entitlements.maxSavedBanners).toBe(50);
  });
  test("a numeric id is accepted and normalised", () => {
    const me = parseMe({
      user: { id: 7, login: "a", name: "A", avatarUrl: "" },
      pro: false,
      entitlements: FREE,
      banners,
    });
    expect(me.user?.id).toBe("7");
  });
  test("reads the anonymous body", () => {
    const me = parseMe({
      user: null,
      pro: false,
      entitlements: FREE,
      banners: { count: 0, max: 3 },
    });
    expect(me.user).toBeNull();
    expect(me.entitlements.plan).toBe("free");
  });
  test("reads a Plus subscription", () => {
    const me = parseMe({
      user: { id: "7", login: "a", name: null, avatarUrl: "" },
      pro: true,
      entitlements: PLUS,
      banners: { count: 0, max: 200 },
      billing: {
        available: true,
        subscription: {
          status: "active",
          interval: "year",
          cancelAtPeriodEnd: false,
          periodEnd: 1_900_000_000,
        },
      },
    });
    expect(me.entitlements.plan).toBe("plus");
    expect(me.subscription).toEqual({
      status: "active",
      interval: "year",
      cancelAtPeriodEnd: false,
      periodEnd: 1_900_000_000,
    });
  });
  test("a body without billing has no subscription", () => {
    const me = parseMe({
      user: null,
      pro: false,
      entitlements: FREE,
      banners: { count: 0, max: 3 },
    });
    expect(me.subscription).toBeNull();
  });
  test("rejects a problem document", () => {
    expect(() =>
      parseMe({ status: 503, code: "unavailable", title: "Unavailable" }),
    ).toThrow();
  });
  test("rejects bodies with a missing or mistyped part", () => {
    const good = { user: null, pro: false, entitlements: FREE, banners };
    expect(() => parseMe(null)).toThrow();
    expect(() => parseMe("me")).toThrow();
    expect(() => parseMe({ ...good, pro: "yes" })).toThrow();
    expect(() => parseMe({ ...good, banners: { count: 1 } })).toThrow();
    expect(() =>
      parseMe({ ...good, banners: { count: -1, max: 3 } }),
    ).toThrow();
    expect(() =>
      parseMe({ ...good, entitlements: { ...FREE, plan: "team" } }),
    ).toThrow();
    expect(() =>
      parseMe({ ...good, entitlements: { ...FREE, canAnimate: 1 } }),
    ).toThrow();
    expect(() => parseMe({ ...good, user: { login: "a" } })).toThrow();
    expect(() =>
      parseMe({
        ...good,
        user: { id: {}, login: "a", name: null, avatarUrl: "" },
      }),
    ).toThrow();
  });
  test("drops fields it does not know", () => {
    const me = parseMe({
      user: { id: 1, login: "a", name: null, avatarUrl: "", email: "x@y.z" },
      pro: false,
      entitlements: { ...FREE, future: true },
      banners: { count: 0, max: 3, extra: 1 },
      debug: true,
    });
    expect(Object.keys(me).sort()).toEqual([
      "banners",
      "entitlements",
      "pro",
      "subscription",
      "user",
    ]);
    expect(me.user).toEqual({ id: "1", login: "a", name: null, avatarUrl: "" });
    expect(me.entitlements).toEqual({ ...FREE });
  });
});
