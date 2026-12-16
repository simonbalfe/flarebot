import { type Api, type Credential, type CredentialInfo, type CredentialStore, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { createModels, createProvider, type MutableModels, type Provider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { googleProvider } from "@earendil-works/pi-ai/providers/google";
import { groqProvider } from "@earendil-works/pi-ai/providers/groq";
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter";
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai";
import { claudeProviderId } from "./claude";
import { modelLabels, models as claudeModels } from "./env";

export const builtinProviderIds = [
  "openai-codex",
  "github-copilot",
  "cloudflare-workers-ai",
  "google",
  "anthropic",
  "openai",
  "openrouter",
  "xai",
  "deepseek",
  "groq",
  "mistral",
] as const;

export type BuiltinProviderId = (typeof builtinProviderIds)[number];

interface BuiltinSpec {
  id: BuiltinProviderId;
  name: string;
  authType: "api_key" | "oauth";
  needsAccountId: boolean;
  create: () => Provider;
}

const builtinSpecs: readonly BuiltinSpec[] = [
  { id: "openai-codex", name: "ChatGPT Plus / Pro", authType: "oauth", needsAccountId: false, create: openaiCodexProvider },
  { id: "github-copilot", name: "GitHub Copilot", authType: "oauth", needsAccountId: false, create: githubCopilotProvider },
  { id: "cloudflare-workers-ai", name: "Cloudflare Workers AI", authType: "api_key", needsAccountId: true, create: cloudflareWorkersAIProvider },
  { id: "google", name: "Google Gemini", authType: "api_key", needsAccountId: false, create: googleProvider },
  { id: "anthropic", name: "Anthropic", authType: "api_key", needsAccountId: false, create: () => anthropicProvider() },
  { id: "openai", name: "OpenAI", authType: "api_key", needsAccountId: false, create: openaiProvider },
  { id: "openrouter", name: "OpenRouter", authType: "api_key", needsAccountId: false, create: openrouterProvider },
  { id: "xai", name: "xAI", authType: "api_key", needsAccountId: false, create: xaiProvider },
  { id: "deepseek", name: "DeepSeek", authType: "api_key", needsAccountId: false, create: deepseekProvider },
  { id: "groq", name: "Groq", authType: "api_key", needsAccountId: false, create: groqProvider },
  { id: "mistral", name: "Mistral", authType: "api_key", needsAccountId: false, create: mistralProvider },
];

const builtinById = new Map<string, BuiltinSpec>(builtinSpecs.map((spec) => [spec.id, spec]));

export interface StoredBuiltinProvider {
  id: BuiltinProviderId;
  kind: "builtin";
  accountId?: string;
  iv: string;
  data: string;
  updatedAt: number;
}

export interface StoredCustomProvider {
  id: string;
  kind: "custom";
  name: string;
  baseUrl: string;
  models: string[];
  iv: string | null;
  data: string | null;
  updatedAt: number;
}

export interface StoredOAuthProvider {
  id: BuiltinProviderId;
  kind: "oauth";
  iv: string;
  data: string;
  updatedAt: number;
}

export type StoredProvider = StoredBuiltinProvider | StoredOAuthProvider | StoredCustomProvider;

export interface CustomProviderSpec {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  hasKey: boolean;
}

export interface ModelOption {
  id: string;
  label: string;
}

export interface ProviderSummary {
  id: string;
  kind: "builtin" | "custom";
  authType: "api_key" | "oauth";
  name: string;
  configured: boolean;
  needsAccountId: boolean;
  accountId: string | null;
  baseUrl: string | null;
  modelCount: number;
  models: string[];
}

export const customProviderSlugPattern = /^[a-z0-9][a-z0-9-]{0,31}$/;

const customContextWindow = 128_000;
const customMaxTokens = 16_384;

export function isBuiltinProviderId(id: string): id is BuiltinProviderId {
  return builtinById.has(id);
}

export function customProviderId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `custom:${slug || "provider"}`;
}

export function customProviderSpecOf(stored: StoredCustomProvider): CustomProviderSpec {
  return { id: stored.id, name: stored.name, baseUrl: stored.baseUrl, models: stored.models, hasKey: stored.iv !== null && stored.data !== null };
}

function customModel(spec: CustomProviderSpec, modelId: string): Model<"openai-completions"> {
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: spec.id,
    baseUrl: spec.baseUrl,
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: customContextWindow,
    maxTokens: customMaxTokens,
  };
}

export function buildCustomProvider(spec: CustomProviderSpec): Provider<"openai-completions"> {
  return createProvider({
    id: spec.id,
    name: spec.name,
    baseUrl: spec.baseUrl,
    auth: {
      apiKey: {
        name: `${spec.name} API key`,
        resolve: async ({ credential }) => {
          if (credential?.type === "api_key" && credential.key) return { auth: { apiKey: credential.key }, source: "stored credential" };
          return spec.hasKey ? undefined : { auth: { apiKey: "none" }, source: "none" };
        },
      },
    },
    models: spec.models.map((modelId) => customModel(spec, modelId)),
    api: openAICompletionsApi(),
  });
}

let catalogCache: Map<BuiltinProviderId, readonly Model<Api>[]> | null = null;

function builtinCatalog(): Map<BuiltinProviderId, readonly Model<Api>[]> {
  if (catalogCache !== null) return catalogCache;
  const temp = createModels();
  const map = new Map<BuiltinProviderId, readonly Model<Api>[]>();
  for (const spec of builtinSpecs) {
    temp.setProvider(spec.create());
    map.set(spec.id, temp.getModels(spec.id));
  }
  catalogCache = map;
  return map;
}

export function registerProviders(registry: MutableModels, customSpecs: readonly CustomProviderSpec[]): void {
  for (const spec of builtinSpecs) registry.setProvider(spec.create());
  for (const spec of customSpecs) registry.setProvider(buildCustomProvider(spec));
}

export function providerSummaries(stored: readonly StoredProvider[]): ProviderSummary[] {
  const byId = new Map(stored.map((item) => [item.id, item]));
  const catalog = builtinCatalog();
  const builtins: ProviderSummary[] = builtinSpecs.map((spec) => {
    const saved = byId.get(spec.id);
    const models = catalog.get(spec.id) ?? [];
    return {
      id: spec.id,
      kind: "builtin",
      authType: spec.authType,
      name: spec.name,
      configured: saved !== undefined,
      needsAccountId: spec.needsAccountId,
      accountId: saved?.kind === "builtin" ? (saved.accountId ?? null) : null,
      baseUrl: null,
      modelCount: models.length,
      models: [],
    };
  });
  const customs: ProviderSummary[] = stored
    .filter((item): item is StoredCustomProvider => item.kind === "custom")
    .map((item) => ({
      id: item.id,
      kind: "custom",
      authType: "api_key",
      name: item.name,
      configured: true,
      needsAccountId: false,
      accountId: null,
      baseUrl: item.baseUrl,
      modelCount: item.models.length,
      models: item.models,
    }));
  return [...builtins, ...customs];
}

export function availableModels(stored: readonly StoredProvider[]): ModelOption[] {
  const result: ModelOption[] = claudeModels.map((id) => ({ id, label: modelLabels[id] }));
  const catalog = builtinCatalog();
  for (const item of stored) {
    if (item.kind === "builtin" || item.kind === "oauth") {
      const spec = builtinById.get(item.id);
      if (spec === undefined) continue;
      for (const model of catalog.get(item.id) ?? []) {
        result.push({ id: `${item.id}/${model.id}`, label: `${spec.name} · ${model.name}` });
      }
    } else {
      for (const modelId of item.models) {
        result.push({ id: `${item.id}/${modelId}`, label: `${item.name} · ${modelId}` });
      }
    }
  }
  return result;
}

export function parseModelRef(model: string): { provider: string; modelId: string } {
  if ((claudeModels as readonly string[]).includes(model)) return { provider: claudeProviderId, modelId: model };
  const slash = model.indexOf("/");
  if (slash <= 0 || slash === model.length - 1) return { provider: claudeProviderId, modelId: model };
  return { provider: model.slice(0, slash), modelId: model.slice(slash + 1) };
}

export function userCredentialStore(store: {
  read: (providerId: string) => Promise<Credential | null>;
  write: (providerId: string, credential: Credential) => Promise<void>;
  remove: (providerId: string) => Promise<void>;
}): CredentialStore {
  return {
    async read(providerId: string): Promise<Credential | undefined> {
      return (await store.read(providerId)) ?? undefined;
    },
    async list(): Promise<readonly CredentialInfo[]> {
      return [];
    },
    async modify(providerId: string, fn: (current: Credential | undefined) => Promise<Credential | undefined>): Promise<Credential | undefined> {
      const current = (await store.read(providerId)) ?? undefined;
      const next = await fn(current);
      if (next !== undefined) await store.write(providerId, next);
      return next ?? current;
    },
    async delete(providerId: string): Promise<void> {
      await store.remove(providerId);
    },
  };
}
