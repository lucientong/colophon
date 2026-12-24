import type { Handler, MiddlewareHandler } from "hono";
import { base64url, createRemoteJWKSet, jwtVerify } from "jose";

export type AccessEnv = {
  Bindings: {
    ADMIN_ORIGIN: string;
    ACCESS_TEAM_DOMAIN: string;
    ACCESS_AUD: string;
    OWNER_EMAIL: string;
    CSRF_SECRET: string;
    GOOGLE_BOOKS_API?: string;
    GEMINI_API_KEY?: string;
    DISCOGS_TOKEN?: string;
    ASSETS?: { fetch(request: Request): Promise<Response> };
  };
  Variables: { expiresAt: number };
};

const assertionHeader = "Cf-Access-Jwt-Assertion";
const encoder = new TextEncoder();

// Reuse only public signing keys across requests. Never select an issuer from the JWT.
let publicKeys: { issuer: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;

function keysFor(issuer: string) {
  if (publicKeys?.issuer !== issuer) {
    const keys = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer));
    publicKeys = { issuer, keys };
  }
  return publicKeys.keys;
}

async function csrfKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function authorize(request: Request, env: AccessEnv["Bindings"]) {
  const token = request.headers.get(assertionHeader);
  const url = new URL(request.url);
  if (
    !token ||
    url.protocol !== "https:" ||
    url.origin !== env?.ADMIN_ORIGIN ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(env.ACCESS_TEAM_DOMAIN) ||
    !env.ACCESS_AUD?.trim() ||
    !env.OWNER_EMAIL?.trim() ||
    !env.CSRF_SECRET ||
    env.CSRF_SECRET.trim().length < 32
  )
    return;

  const issuer = `https://${env.ACCESS_TEAM_DOMAIN}`;
  const { payload } = await jwtVerify(token, keysFor(issuer), {
    algorithms: ["RS256"],
    issuer,
    audience: env.ACCESS_AUD,
    requiredClaims: ["exp", "sub", "email", "type"],
  });
  if (
    payload.type !== "app" ||
    typeof payload.sub !== "string" ||
    !payload.sub ||
    typeof payload.email !== "string" ||
    payload.email.toLowerCase() !== env.OWNER_EMAIL.toLowerCase()
  )
    return;

  if (request.method !== "GET" && request.method !== "HEAD") {
    const proof = request.headers.get("X-CSRF-Token");
    if (request.headers.get("Origin") !== url.origin || !proof) return;
    const verified = await crypto.subtle.verify(
      "HMAC",
      await csrfKey(env.CSRF_SECRET),
      new Uint8Array(base64url.decode(proof)),
      encoder.encode(token),
    );
    if (!verified) return;
  }
  return payload.exp;
}

export const accessGuard: MiddlewareHandler<AccessEnv> = async (c, next) => {
  const expiresAt = await authorize(c.req.raw, c.env).catch(() => undefined);
  if (!expiresAt) return c.json({ error: "forbidden" }, 403);
  c.set("expiresAt", expiresAt);
  await next();
  c.header("Cache-Control", "no-store");
};

export const session: Handler<AccessEnv> = async (c) => {
  // Bind the proof to the exact verified session without disclosing the assertion.
  const proof = await crypto.subtle.sign(
    "HMAC",
    await csrfKey(c.env.CSRF_SECRET),
    encoder.encode(c.req.header(assertionHeader)),
  );
  return c.json({
    expiresAt: c.get("expiresAt"),
    ...(c.env.GEMINI_API_KEY?.trim() ? { gemini: true } : {}),
    ...(c.env.DISCOGS_TOKEN?.trim() ? { discogs: true } : {}),
    ...(c.env.GOOGLE_BOOKS_API?.trim() ? { googleBooks: true } : {}),
    csrfToken: base64url.encode(new Uint8Array(proof)),
  });
};

export const adminPage: Handler<AccessEnv> = async (c) => {
  // Serve only the application shell. Do not forward credentials or query strings.
  const shell = await c.env.ASSETS?.fetch(new Request(new URL("/", c.req.url)));
  if (shell?.status !== 200 || !shell.headers.get("Content-Type")?.startsWith("text/html")) {
    return c.json({ error: "unavailable" }, 503);
  }
  return new Response(shell.body, shell);
};
