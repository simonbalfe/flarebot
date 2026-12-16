import type { Storage } from "@earendil-works/pi-durable";

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ComputerStatus {
  running: boolean;
}

export interface BotTab {
  botId: string;
  url: string;
  title: string;
}

export type BrowserAction =
  | { type: "show" }
  | { type: "navigate"; url: string }
  | { type: "screenshot" }
  | { type: "click"; x: number; y: number }
  | { type: "type"; text: string }
  | { type: "key"; key: string }
  | { type: "scroll"; x: number; y: number; deltaY: number };

export interface BrowserResult {
  page: { url: string; title: string };
  screenshot?: string;
}

export interface MiniAppSummary {
  name: string;
  hosts: string[];
  bytes: number;
  version: string;
  createdAt: number;
  updatedAt: number;
}

export type MiniAppResult = { ok: true; app: MiniAppSummary } | { ok: false; error: string };

export type RepoResult = { ok: true; message: string } | { ok: false; error: string };

export interface KvStore {
  get<T>(key: string): T | undefined;
  put(key: string, value: unknown): void;
  delete(key: string): void;
}

export interface SqlStore {
  exec<Row extends Record<string, unknown>>(sql: string, ...params: unknown[]): Row[];
}

export interface AlarmScheduler {
  getAlarm(): Promise<number | null>;
  setAlarm(scheduledTime: number): Promise<void>;
  deleteAlarm(): Promise<void>;
}

export interface ActorStorage {
  readonly kv: KvStore;
  readonly sql: SqlStore;
  readonly alarm: AlarmScheduler;
  openPiStorage(): Promise<Storage>;
  waitUntil(work: Promise<unknown>): void;
  deleteAll(): Promise<void>;
}

export interface WorkspaceHost {
  ensureClone(repo: string, dir: string, branch: string | null): Promise<RepoResult>;
  exec(command: string, options: { cwd: string; env?: Record<string, string>; timeoutMs: number }): Promise<ExecResult>;
  readFile(path: string): Promise<string | null>;
  writeFile(path: string, content: string): Promise<void>;
  pull(repo: string, dir: string, branch: string | null): Promise<RepoResult>;
  save(repo: string, dir: string, branch: string | null, message: string): Promise<RepoResult>;
}

export interface ComputerHost {
  status(): Promise<ComputerStatus>;
  start(): Promise<ComputerStatus>;
  stop(): Promise<ComputerStatus>;
  reset(wipe: boolean): Promise<ComputerStatus>;
  exec(command: string[], timeoutSeconds: number, env?: Record<string, string>): Promise<ExecResult>;
  browser(botId: string, action: BrowserAction): Promise<BrowserResult>;
  tabs(): Promise<BotTab[]>;
  writeFile(path: string, contents: Uint8Array, executable: boolean): Promise<void>;
}

export interface MiniAppHost {
  list(): MiniAppSummary[];
  get(name: string): MiniAppSummary | null;
  validate(name: string, code: string, hosts: string[]): { ok: true; hosts: string[] } | { ok: false; error: string };
  save(name: string, code: string, hosts: string[]): Promise<MiniAppResult>;
  call(name: string, request: Request): Promise<Response | null>;
  stop(name: string): boolean;
  remove(name: string): boolean;
  removeAll(): void;
}

export interface HostConfig {
  readonly kind: "cloudflare" | "vps";
  readonly appUrl: string;
  readonly defaultModel: string;
  readonly routerModel: string;
  readonly codemodeMcpUrl: string;
}
