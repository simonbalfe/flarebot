import { mkdirSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AssistantMessageEvent, Message, SimpleStreamOptions } from "@earendil-works/pi-ai";
import extension, { __test, type HostContext, type HostEvent, type HostHandler, type HostProvider } from "pi-claude-bridge/src/index.ts";
import { toBridgeContext } from "pi-claude-bridge/src/transcript.ts";
import { z } from "zod";

const port = Number(process.env.PORT ?? 8080);
const host = process.env.HOST ?? "0.0.0.0";
const turnPath = "/claude/turn";
const maxConcurrentTurns = 5;
const keepaliveMs = 30_000;
const sessionsRoot = process.env.SESSIONS_DIR ?? join(homedir(), "sessions");

const turnRequestSchema = z.object({
  model: z.string(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
  messages: z.array(z.custom<Message>((value) => typeof value === "object" && value !== null && "role" in value)),
  token: z.string().optional(),
  sessionId: z.string().optional(),
  oneShot: z.boolean().optional(),
});

type TurnRequest = z.infer<typeof turnRequestSchema>;
type StreamOptions = SimpleStreamOptions & { env: Record<string, string> };

const handlers = new Map<string, HostHandler[]>();
let provider: HostProvider | undefined;
let runningTurns = 0;
const waitingTurns: (() => void)[] = [];
const startedSessions = new Set<string>();

process.on("unhandledRejection", (reason) => {
  console.error("unhandled rejection", reason);
});

extension({
  on: (name, handler) => {
    handlers.set(name, [...(handlers.get(name) ?? []), handler]);
  },
  registerProvider: (_id, registered) => {
    provider = registered;
  },
  getAllTools: () => [],
});

function emitHostEvent(name: string, event: HostEvent, context: HostContext): void {
  for (const handler of handlers.get(name) ?? []) handler(event, context);
}

function hostContext(sessionId: string, cwd: string, systemPrompt: string | undefined): HostContext {
  return {
    cwd,
    ui: null,
    sessionManager: { getSessionId: () => sessionId },
    getSystemPrompt: () => systemPrompt,
    model: { provider: "claude-bridge" },
    modelRegistry: { getProvider: () => undefined },
  };
}

function sessionFolder(sessionId: string): string {
  const folder = join(sessionsRoot, encodeURIComponent(sessionId));
  mkdirSync(folder, { recursive: true });
  return folder;
}

function startSession(sessionId: string, cwd: string): void {
  if (startedSessions.has(sessionId)) return;
  startedSessions.add(sessionId);
  emitHostEvent("session_start", { reason: "new" }, hostContext(sessionId, cwd, undefined));
}

async function acquireTurnSlot(): Promise<void> {
  if (runningTurns < maxConcurrentTurns) {
    runningTurns += 1;
    return;
  }
  await new Promise<void>((resolve) => waitingTurns.push(resolve));
}

function releaseTurnSlot(): void {
  const next = waitingTurns.shift();
  if (next) next();
  else runningTurns -= 1;
}

async function runTurn(request: TurnRequest, signal: AbortSignal, send: (event: AssistantMessageEvent) => void): Promise<void> {
  const model = provider?.models.find((candidate) => candidate.id === request.model);
  if (!provider || !model) throw new Error(`Unknown model ${request.model}`);

  const context = { messages: request.messages };
  const options: StreamOptions = {
    signal,
    reasoning: request.effort,
    env: request.token ? { CLAUDE_CODE_OAUTH_TOKEN: request.token } : {},
    ...(request.oneShot ? { cacheRetention: "none" as const } : {}),
  };

  if (request.sessionId && !request.oneShot) {
    const cwd = sessionFolder(request.sessionId);
    startSession(request.sessionId, cwd);
    const systemPrompt = toBridgeContext(context).systemPrompt;
    emitHostEvent(
      "before_agent_start",
      { systemPrompt, systemPromptOptions: { customPrompt: systemPrompt, contextFiles: [], skills: [] } },
      hostContext(request.sessionId, cwd, systemPrompt),
    );
    options.sessionId = request.sessionId;
  }

  await streamWithRecovery(provider, model, context, options, request.oneShot ? undefined : request.sessionId, send);
}

const sessionMismatch = /initialized unexpected session/;

async function streamWithRecovery(
  active: HostProvider,
  model: Parameters<HostProvider["streamSimple"]>[0],
  context: Parameters<HostProvider["streamSimple"]>[1],
  options: StreamOptions,
  sessionId: string | undefined,
  send: (event: AssistantMessageEvent) => void,
): Promise<void> {
  const forgetSession = () => {
    if (!sessionId) return;
    __test.resetSharedSession(sessionId);
    startedSessions.delete(sessionId);
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (options.signal?.aborted) return;
    const held: AssistantMessageEvent[] = [];
    let forwarding = false;
    let sawTool = false;
    let retry = false;
    for await (const event of active.streamSimple(model, context, options)) {
      if (event.type.startsWith("toolcall")) sawTool = true;
      if (event.type === "error" && sessionMismatch.test(event.error.errorMessage ?? "")) {
        forgetSession();
        if (forwarding || sawTool) {
          const reason = sawTool ? "toolUse" : "stop";
          send({ type: "done", reason, message: { ...event.error, stopReason: reason, errorMessage: undefined } });
          return;
        }
        retry = true;
        break;
      }
      if (!forwarding && event.type === "start") {
        held.push(event);
        continue;
      }
      if (!forwarding) {
        forwarding = true;
        for (const pending of held) send(pending);
      }
      send(event);
    }
    if (!retry) {
      if (!forwarding) for (const pending of held) send(pending);
      return;
    }
  }
  throw new Error("Claude Code session mismatch persisted after a fresh start");
}

function startStream(response: ServerResponse): (event: AssistantMessageEvent) => void {
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  return (event) => {
    if (response.writableEnded || response.destroyed) return;
    response.write(`${JSON.stringify(event)}\n`);
  };
}

function failureEvent(error: unknown): string {
  return JSON.stringify({ type: "failure", message: error instanceof Error ? error.message : String(error) });
}

createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") return response.writeHead(200).end("ok");
  if (request.method !== "POST" || request.url !== turnPath) return response.writeHead(404).end();

  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return response.writeHead(400).end("Invalid JSON");
  }
  const parsed = turnRequestSchema.safeParse(body);
  if (!parsed.success) return response.writeHead(400).end(parsed.error.message);

  const cancelled = new AbortController();
  response.on("close", () => cancelled.abort());
  const send = startStream(response);
  const keepalive = setInterval(() => {
    if (!response.writableEnded && !response.destroyed) response.write("\n");
  }, keepaliveMs);
  let slotHeld = false;
  try {
    await acquireTurnSlot();
    slotHeld = true;
    if (!cancelled.signal.aborted) await runTurn(parsed.data, cancelled.signal, send);
  } catch (error) {
    if (!response.writableEnded && !response.destroyed) response.write(`${failureEvent(error)}\n`);
  } finally {
    clearInterval(keepalive);
    if (slotHeld) releaseTurnSlot();
  }
  response.end();
}).listen(port, host);
