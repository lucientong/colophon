import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { app } from "../src/server/app.ts";

const env = {
  ADMIN_ORIGIN: "https://library.example",
  ACCESS_TEAM_DOMAIN: "library-test.cloudflareaccess.com",
  ACCESS_AUD: "test-app",
  OWNER_EMAIL: "owner@example.invalid",
  CSRF_SECRET: crypto.randomUUID(),
};
const now = Math.floor(Date.now() / 1000);
const iss = `https://${env.ACCESS_TEAM_DOMAIN}`;
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = await exportJWK(publicKey);
const certs = mock.method(globalThis, "fetch", async (url: string) => {
  if (url !== `${iss}/cdn-cgi/access/certs`) throw new Error("Not a trusted key set");
  return Response.json({ keys: [{ ...jwk, kid: "test" }] });
});
after(() => mock.restoreAll());

function sign(claims: JWTPayload = {}, key = privateKey) {
  return new SignJWT({
    iss,
    aud: [env.ACCESS_AUD],
    sub: "test-owner",
    exp: now + 600,
    type: "app",
    email: env.OWNER_EMAIL,
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(key);
}

const assertion = "Cf-Access-Jwt-Assertion";
const headers = { [assertion]: await sign() };
const sessionUrl = `${env.ADMIN_ORIGIN}/api/admin/session`;

async function denied(response: Response) {
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { error: "forbidden" });
}

test("wrong host or missing bindings close the app before contacting Access", async () => {
  const calls = certs.mock.callCount();
  for (const name of Object.keys(env)) {
    await denied(await app.request(sessionUrl, { headers }, { ...env, [name]: "" }));
  }
  for (const root of ["/admin", "/api/admin"]) {
    for (const path of [root, `${root}/`, `${root}/items/example`]) {
      await denied(await app.request(`${env.ADMIN_ORIGIN}${path}`, {}, env));
      await denied(
        await app.request(
          `https://preview.example${path}`,
          { headers: { ...headers, "X-Forwarded-Host": "library.example" } },
          env,
        ),
      );
    }
  }
  await denied(
    await app.request(
      sessionUrl,
      { headers: { "Cf-Access-Authenticated-User-Email": env.OWNER_EMAIL } },
      env,
    ),
  );
  assert.equal(certs.mock.callCount(), calls);
});

test("unknown public endpoints never require or consume Access credentials", async () => {
  const calls = certs.mock.callCount();
  for (const path of ["/api/public", "/api/public/", "/api/public/unknown/example"]) {
    for (const init of [{}, { headers }, { headers: { [assertion]: "invalid" } }]) {
      const response = await app.request(`${env.ADMIN_ORIGIN}${path}`, init, env);
      assert.equal(response.status, 404);
      assert.equal(response.headers.has("Location"), false);
      assert.deepEqual(await response.json(), { error: "not_found" });
    }
  }
  assert.equal(certs.mock.callCount(), calls);
});

test("reject non-owner sessions, malformed claims, invalid signatures and unavailable keys", async () => {
  const wrongKey = await generateKeyPair("RS256");
  const invalid = [
    "invalid",
    await sign({}, wrongKey.privateKey),
    await sign({ type: "org" }),
    await sign({ email: "other@example.invalid" }),
    await sign({ sub: "" }),
    await sign({ iss: "https://other.cloudflareaccess.com" }),
    await sign({ aud: "other-app" }),
    await sign({ exp: undefined }),
    await sign({ exp: now - 1 }),
    await sign({ nbf: now + 600 }),
  ];
  for (const token of invalid) {
    await denied(await app.request(sessionUrl, { headers: { [assertion]: token } }, env));
  }
  await denied(
    await app.request(
      sessionUrl,
      { headers },
      { ...env, ACCESS_TEAM_DOMAIN: "offline.cloudflareaccess.com" },
    ),
  );
});

test("serve only the shell on authenticated navigation, with no credentials or caching", async () => {
  const requests: Request[] = [];
  const ASSETS = {
    fetch: async (request: Request) => {
      requests.push(request);
      return new Response("shell", {
        headers: { "Content-Type": "text/html", "Cache-Control": "public" },
      });
    },
  };
  const bindings = { ...env, ASSETS };
  for (const path of ["/admin", "/admin/", "/admin/scan?q=example"]) {
    const url = env.ADMIN_ORIGIN + path;
    await denied(await app.request(url, {}, bindings));
    const res = await app.request(url, { headers }, bindings);
    assert.equal(await res.text(), "shell");
    assert.equal(res.headers.get("Cache-Control"), "no-store");
  }
  const missing = await app.request(`${env.ADMIN_ORIGIN}/api/admin/unknown`, { headers }, bindings);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "not_found" });
  assert.equal(requests.length, 3);
  for (const request of requests) {
    assert.equal(request.url, `${env.ADMIN_ORIGIN}/`);
    assert.equal(request.headers.has(assertion), false);
  }
  const fallback = await app.request(`${env.ADMIN_ORIGIN}/admin`, { headers }, env);
  assert.equal(fallback.status, 503);
  assert.equal(fallback.headers.get("Cache-Control"), "no-store");
});

test("only a same-origin write with a proof bound to the current assertion reaches routing", async () => {
  const session = await app.request(sessionUrl, { headers }, env);
  assert.equal(session.status, 200);
  assert.equal(session.headers.get("Cache-Control"), "no-store");
  const body = await session.json();
  assert.deepEqual(body, { csrfToken: body.csrfToken, expiresAt: now + 600 });
  assert.match(body.csrfToken, /^[\w-]{43}$/);

  const valid = { ...headers, Origin: env.ADMIN_ORIGIN, "X-CSRF-Token": body.csrfToken };
  const path = `${env.ADMIN_ORIGIN}/api/admin/unknown`;
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const invalid of [
      headers,
      { ...valid, Origin: "" },
      { ...valid, Origin: "https://other.example" },
      { ...valid, "X-CSRF-Token": "" },
      { ...valid, "X-CSRF-Token": "invalid" },
      { ...valid, [assertion]: await sign({ jti: "new-session" }) },
    ]) {
      await denied(await app.request(path, { method, headers: invalid }, env));
    }
    const response = await app.request(path, { method, headers: valid }, env);
    assert.equal(response.status, 404);
  }
});

test("session only advertises service availability to the authenticated owner", async () => {
  const configured = {
    ...env,
    GOOGLE_BOOKS_API: "fixture-only-key",
    GEMINI_API_KEY: "fixture",
    DISCOGS_TOKEN: "fixture",
  };
  await denied(await app.request(sessionUrl, {}, configured));
  const result = await app.request(sessionUrl, { headers }, configured);
  const body = await result.json();
  assert.deepEqual(body, {
    csrfToken: body.csrfToken,
    expiresAt: now + 600,
    googleBooks: true,
    gemini: true,
    discogs: true,
  });
});
