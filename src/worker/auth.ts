import { betterAuth } from "better-auth";
import { emailOTP } from "better-auth/plugins";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { renderSignInEmail } from "./emails";
import type { AppEnv } from "./env";

const codeLifetimeSeconds = 10 * 60;
const sessionLifetimeSeconds = 30 * 24 * 60 * 60;
const accessCertsTtlMs = 10 * 60 * 1000;

interface AccessJwk extends JsonWebKey {
  kid: string;
}

const accessCertsCache = new Map<string, { keys: AccessJwk[]; expiresAt: number }>();

const jwtHeaderSchema = z.object({ alg: z.literal("RS256"), kid: z.string().min(1) });
const jwtPayloadSchema = z.object({
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  nbf: z.number().optional(),
  email: z.string().email().optional(),
});

function base64UrlBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
  const decoded = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
  for (let i = 0; i < decoded.length; i += 1) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

function decodeBase64UrlJson(input: string): unknown {
  return JSON.parse(new TextDecoder().decode(base64UrlBytes(input)));
}

function normalizeTeamDomain(raw: string): string {
  return raw.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

async function fetchAccessCerts(teamDomain: string, forceRefresh = false): Promise<AccessJwk[]> {
  const cached = accessCertsCache.get(teamDomain);
  if (!forceRefresh && cached !== undefined && cached.expiresAt > Date.now()) return cached.keys;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) return cached?.keys ?? [];
  const json = (await response.json()) as { keys?: AccessJwk[] };
  const keys = Array.isArray(json.keys) ? json.keys.filter((key) => typeof key?.kid === "string") : [];
  accessCertsCache.set(teamDomain, { keys, expiresAt: Date.now() + accessCertsTtlMs });
  return keys;
}

async function verifyCloudflareAccess(env: Env, token: string | undefined): Promise<boolean> {
  const teamRaw = env.CF_ACCESS_TEAM_DOMAIN?.trim() ?? "";
  const expectedAud = env.CF_ACCESS_AUD?.trim() ?? "";
  if (teamRaw === "" || expectedAud === "" || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerPart, payloadPart, signaturePart] = parts;
  if (!headerPart || !payloadPart || !signaturePart) return false;
  let header: z.infer<typeof jwtHeaderSchema>;
  let payload: z.infer<typeof jwtPayloadSchema>;
  try {
    header = jwtHeaderSchema.parse(decodeBase64UrlJson(headerPart));
    payload = jwtPayloadSchema.parse(decodeBase64UrlJson(payloadPart));
  } catch {
    return false;
  }
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now || (payload.nbf !== undefined && payload.nbf > now + 60)) return false;
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(expectedAud)) return false;
  if (!payload.email || !isAllowed(env, payload.email)) return false;
  const teamDomain = normalizeTeamDomain(teamRaw);
  let keys = await fetchAccessCerts(teamDomain);
  let jwk = keys.find((candidate) => candidate.kid === header.kid);
  if (jwk === undefined) {
    keys = await fetchAccessCerts(teamDomain, true);
    jwk = keys.find((candidate) => candidate.kid === header.kid);
  }
  if (jwk === undefined) return false;
  try {
    const cryptoKey = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const data = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    return await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, base64UrlBytes(signaturePart), data);
  } catch {
    return false;
  }
}

function isAllowed(env: Env, email: string): boolean {
  const allowed = (env.FLAREBOT_ALLOWED_EMAILS ?? "").split(",").map((address) => address.trim().toLowerCase());
  return allowed.includes(email.trim().toLowerCase());
}

const authByEnv = new WeakMap<Env, ReturnType<typeof buildAuth>>();

export function createAuth(env: Env) {
  const cached = authByEnv.get(env);
  if (cached !== undefined) return cached;
  const auth = buildAuth(env);
  authByEnv.set(env, auth);
  return auth;
}

function buildAuth(env: Env) {
  return betterAuth({
    baseURL: env.FLAREBOT_APP_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.AUTH_DB,
    telemetry: { enabled: false },
    rateLimit: { enabled: true, storage: "database" },
    session: { expiresIn: sessionLifetimeSeconds },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!isAllowed(env, user.email)) return false;
            return { data: user };
          },
        },
      },
    },
    plugins: [
      emailOTP({
        expiresIn: codeLifetimeSeconds,
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in" || !isAllowed(env, email)) return;
          await env.EMAIL.send({
            to: email,
            from: { email: env.FLAREBOT_MAIL_FROM, name: "flarebot" },
            subject: `${otp} is your flarebot code`,
            ...(await renderSignInEmail({ code: otp, logoUrl: `${env.FLAREBOT_APP_URL}/flare-logo.png`, expiresInMinutes: codeLifetimeSeconds / 60 })),
          });
        },
      }),
    ],
  });
}

async function holdsApiKey(env: Env, authorization: string | undefined): Promise<boolean> {
  const expected = env.FLAREBOT_API_KEY ?? "";
  const given = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
  if (expected === "" || given === "") return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([crypto.subtle.digest("SHA-256", encoder.encode(given)), crypto.subtle.digest("SHA-256", encoder.encode(expected))]);
  const expectedDigest = new Uint8Array(right);
  return new Uint8Array(left).reduce((difference, byte, index) => difference | (byte ^ (expectedDigest[index] ?? 0)), 0) === 0;
}

export const requireApp = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("apiKey") === true) throw new HTTPException(403, { message: "This action is only available in the app" });
  await next();
});

export const requireSession = createMiddleware<AppEnv>(async (c, next) => {
  if (await holdsApiKey(c.env, c.req.header("authorization"))) {
    c.set("apiKey", true);
    await next();
    return;
  }
  if (c.env.FLAREBOT_LOCAL_DEV === "1") {
    await next();
    return;
  }
  if (await verifyCloudflareAccess(c.env, c.req.header("cf-access-jwt-assertion"))) {
    await next();
    return;
  }
  const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
  if (session === null || !isAllowed(c.env, session.user.email)) {
    throw new HTTPException(401, { message: "Sign in required" });
  }
  await next();
});
