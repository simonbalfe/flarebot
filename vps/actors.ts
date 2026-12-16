import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Credential, OAuthCredential } from "@earendil-works/pi-ai";
import { createModels, type MutableModels } from "@earendil-works/pi-ai/models";
import { type Conversation, createRegistry, defineExtension, defineTool, Harness, section, type SubmissionId, type Wake } from "@earendil-works/pi-durable";
import { map, obj, opt, str, unknown } from "@earendil-works/pi-schema";
import { defaultEffort, type Effort } from "../src/core/constants";
import type { ActorStorage, WorkspaceHost } from "../src/core/host";
import { callTool, listTools, type McpServerConfig, type McpServerSummary, serverSummary } from "../src/worker/mcp";
import { isOAuthProviderId, type PendingDeviceLogin, pollDeviceLogin, startDeviceLogin } from "../src/worker/provider-oauth";
import { availableModels, buildCustomProvider, type BuiltinProviderId, customProviderId, type CustomProviderSpec, customProviderSpecOf, isBuiltinProviderId, type ModelOption, parseModelRef, providerSummaries, type ProviderSummary, registerProviders, type StoredCustomProvider, type StoredOAuthProvider, type StoredProvider, userCredentialStore } from "../src/worker/providers";
import { seal, unseal, type VaultEnv } from "../src/worker/vault";
import { toTranscriptView, type TranscriptView } from "../src/worker/view";
import { vpsActorStorage } from "./storage";
import { vpsWorkspaceHost } from "./workspace";

const context = BACKGROUND_CONTEXT;

export interface VpsBotProfile {
  id: string;
  name: string;
  role: string;
  model: string;
  effort: Effort;
}

export interface VpsBotSummary {
  id: string;
  name: string;
  role: string;
  model: string;
  typing: boolean;
  last: string;
  lastAt: number;
  cost: number;
  needsYou: boolean;
  primary: boolean;
}

export interface VpsBotView extends TranscriptView {
  profile: VpsBotProfile;
  memory: string[];
  takeover: null;
  mailbox: { queued: number; failed: number };
  workspace: { path: string; repo: string; branch: null; project: null };
  mcpServers: McpServerSummary[];
  clis: never[];
  skills: never[];
  macAccess: false;
  threads: never[];
  routines: never[];
  approvals: never[];
  secretRequests: never[];
  connectionRequests: never[];
  askFirst: boolean;
  alwaysAllow: string[];
  secrets: string[];
  actions: never[];
}

export interface VpsConfig {
  dataDir: string;
  defaultModel: string;
  vaultEnv: VaultEnv;
}

function text(value: string) {
  return { output: [{ type: "text" as const, text: value }] };
}

export class VpsUser {
  #storage: ActorStorage;
  #config: VpsConfig;
  #workspace: WorkspaceHost;
  #bots = new Map<string, Promise<VpsBot>>();

  constructor(config: VpsConfig) {
    this.#config = config;
    this.#workspace = vpsWorkspaceHost(config.dataDir);
    this.#storage = vpsActorStorage(config.dataDir, "user", async () => {});
  }

  listBots(): VpsBotSummary[] {
    return this.#storedBots();
  }

  hasBot(id: string): boolean {
    return this.#storedBots().some((bot) => bot.id === id);
  }

  async bot(id: string): Promise<VpsBot> {
    const existing = this.#bots.get(id);
    if (existing !== undefined) return existing;
    const summary = this.#storedBots().find((candidate) => candidate.id === id);
    if (summary === undefined) throw new Error("Bot not found");
    const created = VpsBot.open(this.#config, this, this.#workspace, id);
    this.#bots.set(id, created);
    return created;
  }

  async createBot(input: { name: string; role: string }): Promise<VpsBotSummary> {
    const id = crypto.randomUUID();
    const model = this.availableModels()[0]?.id ?? this.#config.defaultModel;
    const summary: VpsBotSummary = {
      id,
      name: input.name,
      role: input.role,
      model,
      typing: false,
      last: "",
      lastAt: Date.now(),
      cost: 0,
      needsYou: false,
      primary: this.#storedBots().length === 0,
    };
    this.#storage.kv.put("bots", [...this.#storedBots(), summary]);
    const bot = await this.bot(id);
    await bot.init({ id, name: input.name, role: input.role, model, effort: defaultEffort });
    return summary;
  }

  updateBot(id: string, patch: Partial<VpsBotSummary>): void {
    this.#storage.kv.put("bots", this.#storedBots().map((bot) => (bot.id === id ? { ...bot, ...patch } : bot)));
  }

  async deleteBot(id: string): Promise<void> {
    const running = this.#bots.get(id);
    this.#bots.delete(id);
    if (running !== undefined) await (await running).destroy();
    this.#storage.kv.put("bots", this.#storedBots().filter((bot) => bot.id !== id));
  }

  providers(): ProviderSummary[] {
    return providerSummaries(this.#storedProviders());
  }

  availableModels(): ModelOption[] {
    return availableModels(this.#storedProviders());
  }

  customProviderSpecs(): CustomProviderSpec[] {
    return this.#storedProviders()
      .filter((item): item is StoredCustomProvider => item.kind === "custom")
      .map(customProviderSpecOf);
  }

  async setBuiltinProvider(id: string, input: { apiKey: string; accountId?: string }): Promise<ProviderSummary> {
    if (!isBuiltinProviderId(id)) throw new Error(`Unknown provider: ${id}`);
    if (id === "cloudflare-workers-ai" && !input.accountId?.trim()) throw new Error("Cloudflare Workers AI needs an Account ID");
    const sealed = await seal(this.#config.vaultEnv, `provider:${id}`, input.apiKey);
    const next: StoredProvider = {
      id: id as BuiltinProviderId,
      kind: "builtin",
      ...(input.accountId?.trim() ? { accountId: input.accountId.trim() } : {}),
      iv: sealed.iv,
      data: sealed.data,
      updatedAt: Date.now(),
    };
    this.#storage.kv.put("providers", [...this.#storedProviders().filter((item) => item.id !== id), next]);
    const summary = this.providers().find((item) => item.id === id);
    if (summary === undefined) throw new Error("Provider save failed");
    return summary;
  }

  async addCustomProvider(input: { name: string; baseUrl: string; apiKey?: string; models: string[] }): Promise<ProviderSummary> {
    const id = customProviderId(input.name);
    const models = [...new Set(input.models.map((model) => model.trim()).filter(Boolean))];
    if (models.length === 0) throw new Error("Give at least one model ID");
    const sealed = input.apiKey && input.apiKey.trim() !== "" ? await seal(this.#config.vaultEnv, `provider:${id}`, input.apiKey.trim()) : null;
    const next: StoredCustomProvider = {
      id,
      kind: "custom",
      name: input.name.trim(),
      baseUrl: input.baseUrl.trim().replace(/\/+$/, ""),
      models,
      iv: sealed?.iv ?? null,
      data: sealed?.data ?? null,
      updatedAt: Date.now(),
    };
    this.#storage.kv.put("providers", [...this.#storedProviders().filter((item) => item.id !== id), next]);
    const summary = this.providers().find((item) => item.id === id);
    if (summary === undefined) throw new Error("Provider save failed");
    return summary;
  }

  async startProviderDeviceLogin(id: string): Promise<{ userCode: string; verificationUrl: string; intervalSeconds: number }> {
    if (!isOAuthProviderId(id)) throw new Error(`Provider ${id} does not support device sign-in`);
    const pending = await startDeviceLogin(id);
    this.#storage.kv.put(`providerDevice:${id}`, pending);
    return { userCode: pending.userCode, verificationUrl: pending.verificationUrl, intervalSeconds: pending.intervalSeconds };
  }

  async pollProviderDeviceLogin(id: string): Promise<{ status: "pending" | "expired" | "complete" } | { status: "error"; error: string }> {
    if (!isOAuthProviderId(id)) return { status: "error", error: `Provider ${id} does not support device sign-in` };
    const pending = this.#storage.kv.get<PendingDeviceLogin>(`providerDevice:${id}`);
    if (pending === undefined) return { status: "expired" };
    const result = await pollDeviceLogin(pending);
    if (result.status === "pending") return { status: "pending" };
    this.#storage.kv.delete(`providerDevice:${id}`);
    if (result.status === "expired") return { status: "expired" };
    if (result.status === "error") return { status: "error", error: result.error };
    await this.saveProviderOAuthCredential(id, result.credential);
    return { status: "complete" };
  }

  async saveProviderOAuthCredential(id: BuiltinProviderId, credential: OAuthCredential): Promise<void> {
    const sealed = await seal(this.#config.vaultEnv, `provider:${id}`, JSON.stringify(credential));
    const next: StoredOAuthProvider = { id, kind: "oauth", iv: sealed.iv, data: sealed.data, updatedAt: Date.now() };
    this.#storage.kv.put("providers", [...this.#storedProviders().filter((item) => item.id !== id), next]);
  }

  async updateProviderCredential(id: string, credential: Credential): Promise<void> {
    if (credential.type === "oauth" && isBuiltinProviderId(id)) {
      await this.saveProviderOAuthCredential(id, credential);
      return;
    }
    if (credential.type === "api_key" && credential.key && isBuiltinProviderId(id)) {
      await this.setBuiltinProvider(id, { apiKey: credential.key, ...(credential.env?.CLOUDFLARE_ACCOUNT_ID ? { accountId: credential.env.CLOUDFLARE_ACCOUNT_ID } : {}) });
    }
  }

  removeProvider(id: string): void {
    this.#storage.kv.delete(`providerDevice:${id}`);
    this.#storage.kv.put("providers", this.#storedProviders().filter((item) => item.id !== id));
  }

  async providerCredential(id: string): Promise<Credential | null> {
    const item = this.#storedProviders().find((candidate) => candidate.id === id);
    if (item === undefined) return null;
    if (item.kind === "oauth") {
      const raw = await unseal(this.#config.vaultEnv, { name: `provider:${id}`, botIds: [], createdAt: item.updatedAt, iv: item.iv, data: item.data });
      return JSON.parse(raw) as OAuthCredential;
    }
    if (item.kind === "custom") {
      if (item.iv === null || item.data === null) return null;
      const key = await unseal(this.#config.vaultEnv, { name: `provider:${id}`, botIds: [], createdAt: item.updatedAt, iv: item.iv, data: item.data });
      return { type: "api_key", key };
    }
    const key = await unseal(this.#config.vaultEnv, { name: `provider:${id}`, botIds: [], createdAt: item.updatedAt, iv: item.iv, data: item.data });
    return item.id === "cloudflare-workers-ai" && item.accountId ? { type: "api_key", key, env: { CLOUDFLARE_ACCOUNT_ID: item.accountId } } : { type: "api_key", key };
  }

  mcpServers(): McpServerSummary[] {
    return this.#storedMcpServers().map(serverSummary);
  }

  mcpServer(id: string): McpServerConfig | null {
    return this.#storedMcpServers().find((server) => server.id === id) ?? null;
  }

  async addMcpServer(input: { name: string; url: string; description: string; token: string }): Promise<{ ok: true; server: McpServerSummary; tools: number } | { ok: false; error: string }> {
    const server: McpServerConfig = {
      id: crypto.randomUUID(),
      name: input.name,
      url: input.url,
      description: input.description,
      headers: input.token === "" ? {} : { authorization: `Bearer ${input.token}` },
    };
    try {
      const tools = await listTools(server);
      this.#storage.kv.put("mcpServers", [...this.#storedMcpServers(), server]);
      return { ok: true, server: serverSummary(server), tools: tools.length };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  removeMcpServer(id: string): void {
    this.#storage.kv.put("mcpServers", this.#storedMcpServers().filter((server) => server.id !== id));
  }

  #storedBots(): VpsBotSummary[] {
    return this.#storage.kv.get<VpsBotSummary[]>("bots") ?? [];
  }

  #storedProviders(): StoredProvider[] {
    return this.#storage.kv.get<StoredProvider[]>("providers") ?? [];
  }

  #storedMcpServers(): McpServerConfig[] {
    return this.#storage.kv.get<McpServerConfig[]>("mcpServers") ?? [];
  }
}

export class VpsBot {
  #storage: ActorStorage;
  #user: VpsUser;
  #workspaceDir: string;
  #models: MutableModels;
  #harness: Harness;
  #root: Conversation;

  private constructor(storage: ActorStorage, user: VpsUser, workspaceDir: string, models: MutableModels, harness: Harness, root: Conversation) {
    this.#storage = storage;
    this.#user = user;
    this.#workspaceDir = workspaceDir;
    this.#models = models;
    this.#harness = harness;
    this.#root = root;
  }

  static async open(config: VpsConfig, user: VpsUser, workspace: WorkspaceHost, id: string): Promise<VpsBot> {
    let instance: VpsBot | null = null;
    const storage = vpsActorStorage(config.dataDir, `bot-${id}`, async () => {
      if (instance === null) return;
      instance.#harness.resume();
    });
    const workspaceDir = join(config.dataDir, "workspaces", id);
    mkdirSync(workspaceDir, { recursive: true });

    const models = createModels({
      credentials: userCredentialStore({
        read: (providerId) => user.providerCredential(providerId),
        write: (providerId, credential) => user.updateProviderCredential(providerId, credential),
        remove: async (providerId) => {
          user.removeProvider(providerId);
        },
      }),
    });
    registerProviders(models, user.customProviderSpecs());

    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "flarebot-vps",
        sections: [
          section("preamble", () => {
            const profile = storage.kv.get<VpsBotProfile>("profile");
            const memory = storage.kv.get<string[]>("memory") ?? [];
            const lines = [
              `You are ${profile?.name ?? "a Bot"}, an AI teammate running in flarebot (VPS mode).`,
              profile?.role ? `Your role: ${profile.role}` : "",
              `Your workspace folder is ${workspaceDir}.`,
              memory.length > 0 ? `Saved memory:\n${memory.map((item, index) => `${index}: ${item}`).join("\n")}` : "",
            ].filter(Boolean);
            return lines.join("\n\n");
          }),
        ],
        tools: [
          defineTool({
            name: "bash",
            description: "Run a bash command in your workspace folder on the VPS.",
            parameters: obj({ command: str() }),
            replay: "unsafe",
            execute: async ({ command }) => {
              const res = await workspace.exec(command, { cwd: workspaceDir, timeoutMs: 120_000 });
              return text([`exit code: ${res.exitCode}`, res.stdout && `stdout:\n${res.stdout}`, res.stderr && `stderr:\n${res.stderr}`].filter(Boolean).join("\n"));
            },
          }),
          defineTool({
            name: "read_file",
            description: "Read a file inside your workspace folder.",
            parameters: obj({ path: str() }),
            replay: "safe",
            execute: async ({ path }) => {
              const full = path.startsWith("/") ? path : join(workspaceDir, path);
              const content = await workspace.readFile(full);
              return text(content ?? `File not found: ${path}`);
            },
          }),
          defineTool({
            name: "write_file",
            description: "Write a file inside your workspace folder.",
            parameters: obj({ path: str(), content: str() }),
            replay: "unsafe",
            execute: async ({ path, content }) => {
              const full = path.startsWith("/") ? path : join(workspaceDir, path);
              await workspace.writeFile(full, content);
              return text(`Wrote ${content.length} chars to ${path}`);
            },
          }),
          defineTool({
            name: "list_files",
            description: "List files in a folder inside your workspace.",
            parameters: obj({ path: opt(str()) }),
            replay: "safe",
            execute: async ({ path }) => {
              const full = path ? (path.startsWith("/") ? path : join(workspaceDir, path)) : workspaceDir;
              if (!existsSync(full)) return text("Folder not found");
              const entries = readdirSync(full, { withFileTypes: true }).map((entry) => `${entry.isDirectory() ? "dir " : "file"} ${entry.name}`);
              return text(entries.join("\n") || "(empty)");
            },
          }),
          defineTool({
            name: "mcp_list_tools",
            description: "List tools on an enabled MCP server.",
            parameters: obj({ server: str() }),
            replay: "safe",
            execute: async ({ server }) => {
              const enabled = storage.kv.get<McpServerSummary[]>("mcpServers") ?? [];
              const found = enabled.find((candidate) => candidate.name.toLowerCase() === server.toLowerCase());
              const cfg = found ? user.mcpServer(found.id) : null;
              if (cfg === null) return text(`No MCP server named ${server} is enabled.`);
              const tools = await listTools(cfg);
              return text(tools.map((tool) => `## ${tool.name}\n${tool.description}\ninput schema: ${JSON.stringify(tool.inputSchema)}`).join("\n\n") || "No tools.");
            },
          }),
          defineTool({
            name: "mcp_call",
            description: "Call a tool on an enabled MCP server.",
            parameters: obj({ server: str(), tool: str(), arguments: opt(map(unknown())) }),
            replay: "unsafe",
            execute: async ({ server, tool, arguments: args }) => {
              const enabled = storage.kv.get<McpServerSummary[]>("mcpServers") ?? [];
              const found = enabled.find((candidate) => candidate.name.toLowerCase() === server.toLowerCase());
              const cfg = found ? user.mcpServer(found.id) : null;
              if (cfg === null) return text(`No MCP server named ${server} is enabled.`);
              const result = await callTool(cfg, tool, args ?? {});
              return { output: result.content.length === 0 ? [{ type: "text" as const, text: "(no content)" }] : result.content, isError: result.isError };
            },
          }),
          defineTool({
            name: "remember",
            description: "Save a lasting fact or preference.",
            parameters: obj({ item: str() }),
            replay: "safe",
            execute: async ({ item }) => {
              const current = storage.kv.get<string[]>("memory") ?? [];
              storage.kv.put("memory", [...current, item]);
              return text("saved");
            },
          }),
          defineTool({
            name: "forget",
            description: "Remove a saved memory by its index.",
            parameters: obj({ index: str() }),
            replay: "unsafe",
            execute: async ({ index }) => {
              const num = Number(index);
              const current = storage.kv.get<string[]>("memory") ?? [];
              storage.kv.put("memory", current.filter((_, pos) => pos !== num));
              return text("removed");
            },
          }),
        ],
      }),
    );

    const harness = await Harness.open(
      await storage.openPiStorage(),
      {
        models,
        registry,
        identity: { attribution: { name: "flarebot-vps", url: "https://github.com/simonbalfe/flarebot" } },
        onWake: (wake: Wake) => {
          if (wake.at !== undefined) void storage.alarm.setAlarm(wake.at);
        },
        onReport: (report) => console.error(JSON.stringify({ event: "agent_report", ...report, error: String(report.error) })),
      },
      context,
    );
    const root = await harness.root(context);
    harness.resume();
    instance = new VpsBot(storage, user, workspaceDir, models, harness, root);
    return instance;
  }

  async init(profile: VpsBotProfile): Promise<void> {
    this.#storage.kv.put("profile", profile);
    await this.#root.configure({ model: parseModelRef(profile.model) }, context);
  }

  async send(message: string): Promise<void> {
    const submission = await this.#root.submit({ type: "input", content: message, requestId: crypto.randomUUID(), whenBusy: "steer" }, context);
    this.#storage.kv.put("lastSubmission", submission.id);
    this.#user.updateBot(this.#profile().id, { typing: true, lastAt: Date.now() });
    this.#storage.waitUntil(
      submission.wait(context).finally(() => {
        this.#user.updateBot(this.#profile().id, { typing: false, lastAt: Date.now() });
      }),
    );
  }

  async stop(): Promise<void> {
    await this.#root.abort(context);
    this.#user.updateBot(this.#profile().id, { typing: false });
  }

  async clearMain(): Promise<void> {
    this.#storage.kv.delete("lastSubmission");
    await this.#root.abort(context);
    await this.#root.reset(undefined, context);
    this.#user.updateBot(this.#profile().id, { typing: false, last: "" });
  }

  async setModel(model: string): Promise<void> {
    const ref = parseModelRef(model);
    if (ref.provider.startsWith("custom:") && this.#models.getProvider(ref.provider) === undefined) {
      for (const spec of this.#user.customProviderSpecs()) this.#models.setProvider(buildCustomProvider(spec));
    }
    await this.#root.configure({ model: ref }, context);
    this.#storage.kv.put("profile", { ...this.#profile(), model });
    this.#user.updateBot(this.#profile().id, { model });
  }

  setEffort(effort: Effort): void {
    this.#storage.kv.put("profile", { ...this.#profile(), effort });
  }

  setRole(role: string): void {
    this.#storage.kv.put("profile", { ...this.#profile(), role });
    this.#user.updateBot(this.#profile().id, { role });
  }

  setName(name: string): void {
    this.#storage.kv.put("profile", { ...this.#profile(), name });
    this.#user.updateBot(this.#profile().id, { name });
  }

  forget(index: number): void {
    const memory = this.#storage.kv.get<string[]>("memory") ?? [];
    this.#storage.kv.put("memory", memory.filter((_, pos) => pos !== index));
  }

  setMcpServers(ids: string[]): McpServerSummary[] {
    const enabled = this.#user.mcpServers().filter((server) => ids.includes(server.id));
    this.#storage.kv.put("mcpServers", enabled);
    return enabled;
  }

  async view(): Promise<VpsBotView> {
    const lastId = this.#storage.kv.get<SubmissionId>("lastSubmission");
    const last = lastId === undefined ? undefined : await this.#harness.submission(lastId, context);
    const watch = await this.#root.watch(context);
    try {
      const profile = this.#profile();
      return {
        ...toTranscriptView(watch.value, await last?.status(context)),
        profile,
        memory: this.#storage.kv.get<string[]>("memory") ?? [],
        takeover: null,
        mailbox: { queued: 0, failed: 0 },
        workspace: { path: this.#workspaceDir, repo: `bot-${profile.id}`, branch: null, project: null },
        mcpServers: this.#storage.kv.get<McpServerSummary[]>("mcpServers") ?? [],
        clis: [],
        skills: [],
        macAccess: false,
        threads: [],
        routines: [],
        approvals: [],
        secretRequests: [],
        connectionRequests: [],
        askFirst: false,
        alwaysAllow: [],
        secrets: [],
        actions: [],
      };
    } finally {
      await watch.stop();
    }
  }

  async destroy(): Promise<void> {
    await this.#root.abort(context).catch(() => undefined);
    await this.#storage.deleteAll();
  }

  #profile(): VpsBotProfile {
    const profile = this.#storage.kv.get<VpsBotProfile>("profile");
    if (profile === undefined) throw new Error("Bot has no profile");
    return profile;
  }
}
