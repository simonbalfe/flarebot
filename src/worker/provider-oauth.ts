import type { OAuthCredential } from "@earendil-works/pi-ai";
import { z } from "zod";

export const oauthProviderIds = ["openai-codex", "github-copilot"] as const;
export type OAuthProviderId = (typeof oauthProviderIds)[number];

export interface PendingDeviceLogin {
  providerId: OAuthProviderId;
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  intervalSeconds: number;
  expiresAt: number;
}

export type DevicePollResult =
  | { status: "pending" }
  | { status: "expired" }
  | { status: "error"; error: string }
  | { status: "complete"; credential: OAuthCredential };

const openaiClientId = "app_EMoamEEZ73f0CkXaXp7hrann";
const openaiAuthBase = "https://auth.openai.com";
const openaiDeviceUserCodeUrl = `${openaiAuthBase}/api/accounts/deviceauth/usercode`;
const openaiDeviceTokenUrl = `${openaiAuthBase}/api/accounts/deviceauth/token`;
const openaiTokenUrl = `${openaiAuthBase}/oauth/token`;
const openaiDeviceVerifyUrl = `${openaiAuthBase}/codex/device`;
const openaiDeviceRedirectUri = `${openaiAuthBase}/deviceauth/callback`;
const openaiClaimPath = "https://api.openai.com/auth";

const copilotClientId = atob("SXYxLmI1MDdhMDhjODdlY2ZlOTg=");
const copilotHeaders = {
  Accept: "application/json",
  "User-Agent": "GitHubCopilotChat/0.35.0",
  "Editor-Version": "vscode/1.107.0",
  "Editor-Plugin-Version": "copilot-chat/0.35.0",
  "Copilot-Integration-Id": "vscode-chat",
};

const openaiDeviceStartSchema = z.object({
  device_auth_id: z.string().min(1),
  user_code: z.string().min(1),
  interval: z.union([z.number(), z.string()]).optional(),
});

const openaiDevicePollSchema = z.object({
  authorization_code: z.string().min(1),
  code_verifier: z.string().min(1),
});

const openaiTokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number(),
});

const githubDeviceStartSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1),
  verification_uri: z.string().url(),
  interval: z.number().optional(),
  expires_in: z.number(),
});

const copilotTokenSchema = z.object({
  token: z.string().min(1),
  expires_at: z.number(),
});

export function isOAuthProviderId(id: string): id is OAuthProviderId {
  return (oauthProviderIds as readonly string[]).includes(id);
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const padded = part.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const parsed: unknown = JSON.parse(atob(padded));
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function openaiAccountId(accessToken: string): string | null {
  const payload = decodeJwtPayload(accessToken);
  const auth = payload?.[openaiClaimPath];
  if (typeof auth !== "object" || auth === null || !("chatgpt_account_id" in auth)) return null;
  return typeof auth.chatgpt_account_id === "string" && auth.chatgpt_account_id !== "" ? auth.chatgpt_account_id : null;
}

export async function startDeviceLogin(providerId: OAuthProviderId): Promise<PendingDeviceLogin> {
  if (providerId === "openai-codex") {
    const response = await fetch(openaiDeviceUserCodeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: openaiClientId }),
    });
    if (!response.ok) throw new Error(`OpenAI sign-in failed (HTTP ${response.status})`);
    const parsed = openaiDeviceStartSchema.parse(await response.json());
    const interval = typeof parsed.interval === "string" ? Number(parsed.interval.trim()) : (parsed.interval ?? 5);
    return {
      providerId,
      deviceCode: parsed.device_auth_id,
      userCode: parsed.user_code,
      verificationUrl: openaiDeviceVerifyUrl,
      intervalSeconds: Number.isFinite(interval) && interval > 0 ? interval : 5,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
  }
  const response = await fetch("https://github.com/login/device/code", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": copilotHeaders["User-Agent"] },
    body: new URLSearchParams({ client_id: copilotClientId, scope: "read:user" }),
  });
  if (!response.ok) throw new Error(`GitHub sign-in failed (HTTP ${response.status})`);
  const parsed = githubDeviceStartSchema.parse(await response.json());
  return {
    providerId,
    deviceCode: parsed.device_code,
    userCode: parsed.user_code,
    verificationUrl: parsed.verification_uri,
    intervalSeconds: parsed.interval ?? 5,
    expiresAt: Date.now() + parsed.expires_in * 1000,
  };
}

export async function pollDeviceLogin(pending: PendingDeviceLogin): Promise<DevicePollResult> {
  if (Date.now() >= pending.expiresAt) return { status: "expired" };
  if (pending.providerId === "openai-codex") {
    const response = await fetch(openaiDeviceTokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_auth_id: pending.deviceCode, user_code: pending.userCode }),
    });
    if (response.status === 403 || response.status === 404) return { status: "pending" };
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      if (body.includes("deviceauth_authorization_pending") || body.includes("slow_down")) return { status: "pending" };
      return { status: "error", error: `OpenAI sign-in failed (HTTP ${response.status})` };
    }
    const auth = openaiDevicePollSchema.parse(await response.json());
    const tokenRes = await fetch(openaiTokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: openaiClientId,
        code: auth.authorization_code,
        code_verifier: auth.code_verifier,
        redirect_uri: openaiDeviceRedirectUri,
      }),
    });
    if (!tokenRes.ok) return { status: "error", error: `OpenAI token exchange failed (HTTP ${tokenRes.status})` };
    const tokens = openaiTokenSchema.parse(await tokenRes.json());
    const accountId = openaiAccountId(tokens.access_token);
    if (accountId === null) return { status: "error", error: "Could not read ChatGPT account ID from token" };
    return {
      status: "complete",
      credential: {
        type: "oauth",
        access: tokens.access_token,
        refresh: tokens.refresh_token,
        expires: Date.now() + tokens.expires_in * 1000,
        accountId,
      },
    };
  }
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded", "User-Agent": copilotHeaders["User-Agent"] },
    body: new URLSearchParams({
      client_id: copilotClientId,
      device_code: pending.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  });
  if (!response.ok) return { status: "error", error: `GitHub sign-in failed (HTTP ${response.status})` };
  const raw = (await response.json()) as Record<string, unknown>;
  if (typeof raw.error === "string") {
    if (raw.error === "authorization_pending" || raw.error === "slow_down") return { status: "pending" };
    if (raw.error === "expired_token") return { status: "expired" };
    return { status: "error", error: typeof raw.error_description === "string" ? raw.error_description : raw.error };
  }
  if (typeof raw.access_token !== "string") return { status: "pending" };
  const copilotRes = await fetch("https://api.github.com/copilot_internal/v2/token", {
    headers: { ...copilotHeaders, Authorization: `Bearer ${raw.access_token}` },
  });
  if (!copilotRes.ok) return { status: "error", error: `GitHub Copilot token failed (HTTP ${copilotRes.status})` };
  const copilot = copilotTokenSchema.parse(await copilotRes.json());
  return {
    status: "complete",
    credential: {
      type: "oauth",
      refresh: raw.access_token,
      access: copilot.token,
      expires: copilot.expires_at * 1000 - 5 * 60 * 1000,
    },
  };
}
