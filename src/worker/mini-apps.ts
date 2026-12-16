import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import { digest } from "./approvals";

export const maxMiniApps = 20;
export const maxMiniAppBytes = 256 * 1024;
export const maxMiniAppHosts = 10;
export const miniAppNamePattern = /^[a-z][a-z0-9-]{0,39}$/;
export const miniAppHostPattern = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const miniAppOrigin = "https://mini-app.invalid";
const miniAppClass = "App";
const miniAppModule = "app.js";
const compatibilityDate = "2026-10-24";
const limits = { cpuMs: 1_000, subRequests: 20 };
const callTimeoutMs = 30_000;

export interface MiniAppSummary {
  name: string;
  hosts: string[];
  bytes: number;
  version: string;
  createdAt: number;
  updatedAt: number;
}

export type MiniAppResult = { ok: true; app: MiniAppSummary } | { ok: false; error: string };

type MiniAppRow = {
  name: string;
  code: string;
  hosts: string;
  version: string;
  created_at: number;
  updated_at: number;
};

const hostsSchema = z.array(z.string().regex(miniAppHostPattern)).max(maxMiniAppHosts);

export function normalizeHosts(hosts: string[]): string[] {
  return [...new Set(hosts.map((host) => host.trim().toLowerCase()))].sort();
}

function summaryOf(row: MiniAppRow): MiniAppSummary {
  return { name: row.name, hosts: hostsSchema.parse(JSON.parse(row.hosts)), bytes: new TextEncoder().encode(row.code).length, version: row.version.slice(0, 12), createdAt: row.created_at, updatedAt: row.updated_at };
}

function facetName(name: string): string {
  return `mini-app:${name}`;
}

export class MiniAppOutbound extends WorkerEntrypoint<Env, { hosts: string[] }> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.port !== "" || !this.ctx.props.hosts.includes(url.hostname)) {
      return new Response(`Blocked: ${url.protocol}//${url.host} is not on this mini app's host list`, { status: 403 });
    }
    return fetch(new Request(request, { redirect: "manual" }));
  }
}

export class MiniApps {
  #ctx: DurableObjectState;
  #env: Env;

  constructor(ctx: DurableObjectState, env: Env) {
    this.#ctx = ctx;
    this.#env = env;
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS flarebot_mini_apps (name TEXT PRIMARY KEY, code TEXT NOT NULL, hosts TEXT NOT NULL, version TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  }

  list(): MiniAppSummary[] {
    return this.#ctx.storage.sql.exec<MiniAppRow>("SELECT * FROM flarebot_mini_apps ORDER BY name").toArray().map(summaryOf);
  }

  get(name: string): MiniAppSummary | null {
    const row = this.#row(name);
    return row === null ? null : summaryOf(row);
  }

  validate(name: string, code: string, hosts: string[]): { ok: true; hosts: string[] } | { ok: false; error: string } {
    if (!miniAppNamePattern.test(name)) return { ok: false, error: "name must be lowercase letters, digits and dashes, starting with a letter, up to 40 characters" };
    if (new TextEncoder().encode(code).length > maxMiniAppBytes) return { ok: false, error: `code is over ${maxMiniAppBytes / 1024} KB` };
    if (!/\bclass\s+App\b/.test(code)) return { ok: false, error: "code must export class App extends DurableObject" };
    const cleanHosts = normalizeHosts(hosts);
    const parsedHosts = hostsSchema.safeParse(cleanHosts);
    if (!parsedHosts.success) return { ok: false, error: `hosts must be up to ${maxMiniAppHosts} plain host names, such as api.github.com` };
    if (this.#row(name) === null && this.list().length >= maxMiniApps) return { ok: false, error: `you already have ${maxMiniApps} mini apps` };
    return { ok: true, hosts: parsedHosts.data };
  }

  async save(name: string, code: string, hosts: string[]): Promise<MiniAppResult> {
    const checked = this.validate(name, code, hosts);
    if (!checked.ok) return checked;
    const existing = this.#row(name);
    const version = await digest(JSON.stringify({ code, hosts: checked.hosts }));
    const now = Date.now();
    this.#ctx.storage.sql.exec(
      "INSERT INTO flarebot_mini_apps (name, code, hosts, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET code = excluded.code, hosts = excluded.hosts, version = excluded.version, updated_at = excluded.updated_at",
      name,
      code,
      JSON.stringify(checked.hosts),
      version,
      now,
      now,
    );
    if (existing !== null && existing.version !== version) this.#abort(name, "Mini app updated");
    const saved = this.get(name);
    return saved === null ? { ok: false, error: "save failed" } : { ok: true, app: saved };
  }

  stop(name: string): boolean {
    if (this.#row(name) === null) return false;
    this.#abort(name, "Mini app stopped");
    return true;
  }

  remove(name: string): boolean {
    if (this.#row(name) === null) return false;
    this.#ctx.facets.delete(facetName(name));
    this.#ctx.storage.sql.exec("DELETE FROM flarebot_mini_apps WHERE name = ?", name);
    return true;
  }

  removeAll(): void {
    for (const app of this.list()) this.remove(app.name);
  }

  async call(name: string, request: Request): Promise<Response | null> {
    const row = this.#row(name);
    if (row === null) return null;
    const facet = this.#ctx.facets.get(facetName(name), () => ({ class: this.#worker(row).getDurableObjectClass(miniAppClass) }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<Response>((resolve) => {
      timer = setTimeout(() => {
        this.#abort(name, "Mini app timed out");
        resolve(new Response(`Mini app ${name} took over ${callTimeoutMs / 1000} seconds and was stopped`, { status: 504 }));
      }, callTimeoutMs);
    });
    try {
      const work = facet.fetch(request).catch((error: unknown) => new Response(`Mini app ${name} failed: ${error instanceof Error ? error.message : String(error)}`, { status: 500 }));
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  #row(name: string): MiniAppRow | null {
    return this.#ctx.storage.sql.exec<MiniAppRow>("SELECT * FROM flarebot_mini_apps WHERE name = ?", name).toArray()[0] ?? null;
  }

  #abort(name: string, reason: string): void {
    try {
      this.#ctx.facets.abort(facetName(name), new Error(reason));
    } catch {
      return;
    }
  }

  #worker(row: MiniAppRow): WorkerStub {
    const hosts = hostsSchema.parse(JSON.parse(row.hosts));
    return this.#env.LOADER.get(`mini-app:${this.#ctx.id.toString()}:${row.name}:${row.version}`, () => ({
      compatibilityDate,
      mainModule: miniAppModule,
      modules: { [miniAppModule]: row.code },
      limits,
      globalOutbound: hosts.length === 0 ? null : this.#ctx.exports.MiniAppOutbound({ props: { hosts } }),
    }));
  }
}
