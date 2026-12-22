import assert from "node:assert/strict";
import test from "node:test";
import { build } from "vite";

test("production CSS overrides system colors in both manual themes", async () => {
  const result = await build({ mode: "web", logLevel: "silent", build: { write: false } });
  assert("output" in result);
  const css = result.output
    .flatMap((file) =>
      file.type === "asset" && file.fileName.endsWith(".css") ? [String(file.source)] : [],
    )
    .join("\n");
  const paper = css.match(/--paper:([^;}]+)/)?.[1];
  assert(paper);
  // When light-dark() is lowered, the override must switch the same properties
  // that select the paper color. Discover them from the build, independent of names.
  const gates = Array.from(paper.matchAll(/var\((--[\w-]+),/g), (match) => match[1]);
  if (!paper.includes("light-dark(")) assert.equal(gates.length, 2);
  for (const mode of ["light", "dark"]) {
    const rule = css.match(new RegExp(`:root\\[data-theme=["']?${mode}["']?\\]\\{([^}]+)`))?.[1];
    assert(rule);
    assert(rule.includes(`color-scheme:${mode}`));
    for (const [index, name] of gates.entries()) {
      const value: string | undefined = rule.split(`${name}:`)[1]?.split(";")[0]?.trim();
      assert.equal(value, mode === ["light", "dark"][index] ? "initial" : "");
    }
  }
});
