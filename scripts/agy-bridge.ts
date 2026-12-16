#!/usr/bin/env bun

import { spawn } from "node:child_process";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 48790);
const bridgeToken = process.env.AGY_BRIDGE_TOKEN ?? "";
const defaultModels = [
  "gemini-4-neon-high",
  "gemini-4-neon-medium",
  "gemini-4-carbon-high",
  "gemini-4-hydrogen-medium",
];

interface ChatMessage {
  role: string;
  content: string | Array<{ type?: string; text?: string }>;
}

interface ChatCompletionRequest {
  model?: string;
  messages?: ChatMessage[];
  stream?: boolean;
}

interface AgyEvent {
  event?: string;
  step_update?: {
    step_type?: string;
    text_delta?: string;
  };
  result?: {
    status?: string;
    response?: string;
    error?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      total_tokens?: number;
    };
  };
}

function authorized(request: Request): boolean {
  if (bridgeToken === "") return true;
  const header = request.headers.get("authorization") ?? "";
  return header === `Bearer ${bridgeToken}`;
}

function messageText(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content.flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("");
}

function buildPrompt(messages: ChatMessage[]): string {
  return messages
    .map((message) => `[${message.role.toUpperCase()}]\n${messageText(message.content)}`)
    .join("\n\n");
}

function sseChunk(id: string, model: string, delta: Record<string, unknown>, finishReason: string | null, usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number }): string {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage }),
  })}\n\n`;
}

async function listAgyModels(): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn("agy", ["models"], { stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.on("error", () => resolve(defaultModels));
    child.on("close", (code) => {
      if (code !== 0) {
        resolve(defaultModels);
        return;
      }
      const ids = stdout
        .split("\n")
        .map((line) => line.split("\t")[0]?.trim() ?? "")
        .filter((id) => id !== "" && !id.startsWith("Fetching"));
      resolve(ids.length > 0 ? ids : defaultModels);
    });
  });
}

function handleCompletions(request: Request, body: ChatCompletionRequest): Response {
  const model = body.model?.trim() || "gemini-4-neon-medium";
  const messages = body.messages ?? [];
  const prompt = buildPrompt(messages);
  const completionId = `chatcmpl-${crypto.randomUUID()}`;
  const args = ["-p", prompt, "--output-format", "stream-json", "--model", model, "--disable-slash-commands"];

  if (body.stream === true) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const child = spawn("agy", args, { stdio: ["ignore", "pipe", "pipe"] });
        let buffer = "";
        let streamedText = false;
        let stderr = "";
        const send = (chunk: string) => {
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {}
        };
        const close = () => {
          try {
            controller.close();
          } catch {}
        };
        request.signal.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
        send(sseChunk(completionId, model, { role: "assistant", content: "" }, null));
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        const handleLine = (line: string) => {
          const trimmed = line.trim();
          if (trimmed === "") return;
          let parsed: AgyEvent;
          try {
            parsed = JSON.parse(trimmed) as AgyEvent;
          } catch {
            return;
          }
          if (parsed.event === "step_update" && parsed.step_update?.step_type === "agent_response" && parsed.step_update.text_delta) {
            streamedText = true;
            send(sseChunk(completionId, model, { content: parsed.step_update.text_delta }, null));
          }
          if (parsed.event === "result" && parsed.result) {
            if (!streamedText && parsed.result.response) {
              streamedText = true;
              send(sseChunk(completionId, model, { content: parsed.result.response }, null));
            }
            const usage = parsed.result.usage
              ? {
                  prompt_tokens: parsed.result.usage.input_tokens ?? 0,
                  completion_tokens: parsed.result.usage.output_tokens ?? 0,
                  total_tokens: parsed.result.usage.total_tokens ?? 0,
                }
              : undefined;
            send(sseChunk(completionId, model, {}, "stop", usage));
          }
        };
        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString();
          let newline = buffer.indexOf("\n");
          while (newline >= 0) {
            handleLine(buffer.slice(0, newline));
            buffer = buffer.slice(newline + 1);
            newline = buffer.indexOf("\n");
          }
        });
        child.on("close", (code) => {
          if (buffer.trim() !== "") handleLine(buffer);
          if (!streamedText && code !== 0 && stderr.trim() !== "") {
            send(sseChunk(completionId, model, { content: `agy error: ${stderr.trim()}` }, "stop"));
          }
          send("data: [DONE]\n\n");
          close();
        });
        child.on("error", (error) => {
          send(sseChunk(completionId, model, { content: `agy failed to start: ${error.message}` }, "stop"));
          send("data: [DONE]\n\n");
          close();
        });
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  }

  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        const child = spawn("agy", ["-p", prompt, "--output-format", "json", "--model", model, "--disable-slash-commands"], { stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        request.signal.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
        child.stdout.on("data", (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderr += chunk.toString();
        });
        child.on("close", (code) => {
          let content = "";
          let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
          try {
            const parsed = JSON.parse(stdout.trim()) as { response?: string; error?: string; usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number } };
            content = parsed.response ?? parsed.error ?? "";
            if (parsed.usage) {
              usage = {
                prompt_tokens: parsed.usage.input_tokens ?? 0,
                completion_tokens: parsed.usage.output_tokens ?? 0,
                total_tokens: parsed.usage.total_tokens ?? 0,
              };
            }
          } catch {
            content = code === 0 ? stdout.trim() : `agy error: ${stderr.trim() || stdout.trim()}`;
          }
          const payload = JSON.stringify({
            id: completionId,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model,
            choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
            usage,
          });
          controller.enqueue(new TextEncoder().encode(payload));
          controller.close();
        });
      },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

Bun.serve({
  hostname: host,
  port,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return new Response("ok");
    if (!authorized(request)) return Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
    if (request.method === "GET" && url.pathname === "/v1/models") {
      const models = await listAgyModels();
      return Response.json({ object: "list", data: models.map((id) => ({ id, object: "model", owned_by: "antigravity" })) });
    }
    if (request.method === "POST" && url.pathname === "/v1/chat/completions") {
      const body = (await request.json().catch(() => ({}))) as ChatCompletionRequest;
      return handleCompletions(request, body);
    }
    return Response.json({ error: { message: "Not found" } }, { status: 404 });
  },
});

console.log(`agy-bridge listening on http://${host}:${port}`);
