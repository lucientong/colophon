import assert from "node:assert/strict";
import test from "node:test";
import { parseTheme, readOwnerView, readTheme, remember } from "../src/client/preferences.ts";

test("legacy manual choices are preserved and unknown themes use automatic mode", () => {
  for (const value of [null, "system", "auto", "unknown"]) assert.equal(parseTheme(value), "auto");
  for (const value of ["day", "light"]) assert.equal(parseTheme(value), "light");
  for (const value of ["night", "dark"]) assert.equal(parseTheme(value), "dark");
});

test("owner view is independent of visitor preferences and defaults to catalog", (t) => {
  const entries = new Map([
    ["colophon.public.view", "study"],
    ["colophon.owner.view", "bad"],
  ]);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => entries.get(key) ?? null,
        setItem: (key: string, value: string) => entries.set(key, value),
      },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  assert.equal(readOwnerView(), "catalog");
  remember("colophon.owner.view", "study");
  remember("colophon.theme", "dark");
  assert.equal(readOwnerView(), "study");
  remember("colophon.owner.view", "catalog");
  assert.equal(readTheme(), "dark");
  assert.equal(entries.get("colophon.public.view"), "study");
  assert.equal(entries.size, 3);
});

test("preferences tolerate inaccessible storage", () => {
  assert.equal(readTheme(), "auto");
  assert.equal(readOwnerView(), "catalog");
  assert.doesNotThrow(() => remember("colophon.theme", "light"));
});
