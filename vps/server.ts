#!/usr/bin/env bun

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { effortLabels, efforts } from "../src/core/constants";
import { VpsUser } from "./actors";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8788);
const dataDir = process.env.FLAREBOT_DATA_DIR ?? join(homedir(), ".local", "share", "flarebot-vps");
const apiKey = process.env.FLAREBOT_API_KEY ?? "";
const clientDir = resolve(process.env.FLAREBOT_CLIENT_DIR ?? join(import.meta.dir, "..", "dist", "client"));

const user = new VpsUser({
  dataDir,
  defaultModel: process.env.DEFAULT_MODEL ?? "claude-sonnet-5-5",
  vaultEnv: {
    BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
    FLAREBOT_LOCAL_DEV: process.env.BETTER_AUTH_SECRET ? undefined : "1",
  },
});

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

const newBotBody = z.object({ name: z.string().trim().min(1).max(60), role: z.string().trim().max(500).default("") });
const editBotBody = z.object({ name: z.string().trim().min(1).max(60), role: z.string().trim().max(500).optional() });
const roleBody = z.object({ role: z.string().trim().max(500) });
const messageBody = z.object({ text: z.string().trim().min(1).max(20_000) });
const modelBody = z.object({ model: z.string().trim().min(1).max(200) });
const effortBody = z.object({ effort: z.enum(efforts) });
const builtinProviderBody = z.object({ apiKey: z.string().trim().min(1).max(4000), accountId: z.string().trim().max(128).optional() });
const customProviderBody = z.object({
  name: z.string().trim().min(1).max(60),
  baseUrl: z.url({ protocol: /^https?$/ }),
  apiKey: z.string().trim().max(4000).optional(),
  models: z.array(z.string().trim().min(1).max(160)).min(1).max(50),
});
const mcpServerBody = z.object({
  name: z.string().trim().min(1).max(40),
  url: z.url({ protocol: /^https?$/ }),
  description: z.string().trim().max(300).default(""),
  token: z.string().trim().max(4000).default(""),
});
const botMcpBody = z.object({ serverIds: z.array(z.string().min(1).max(64)).max(50) });

const app = new Hono();

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError) return c.json({ error: error.issues.map((issue) => issue.message).join("; ") }, 400);
  return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true, host: "vps", dataDir }));

app.use("/api/*", async (c, next) => {
  if (apiKey !== "") {
    const auth = c.req.header("authorization") ?? "";
    if (auth !== `Bearer ${apiKey}`) return c.json({ error: "Unauthorized" }, 401);
  }
  await next();
});

app.get("/api/session", (c) => c.body(null, 204));
app.get("/api/computer", (c) => c.json({ running: true }));
app.get("/api/mac", (c) => c.json({ paired: false, connected: false, claude: false, name: null, roots: [], pendingLink: null }));
app.get("/api/clis", (c) => c.json({ clis: [] }));
app.get("/api/skills", (c) => c.json({ skills: [] }));
app.get("/api/vault", (c) => c.json({ secrets: [] }));
app.get("/api/apps", (c) => c.json({ apps: [] }));

app.get("/api/bots", (c) =>
  c.json({
    bots: user.listBots(),
    groups: [],
    projects: [],
    models: user.availableModels(),
    efforts: efforts.map((id) => ({ id, label: effortLabels[id] })),
  }),
);

app.post("/api/bots", async (c) => {
  const body = newBotBody.parse(await c.req.json());
  return c.json(await user.createBot(body), 201);
});

app.get("/api/bots/:id", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  return c.json(await (await user.bot(id)).view());
});

app.patch("/api/bots/:id", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = editBotBody.parse(await c.req.json());
  const bot = await user.bot(id);
  bot.setName(body.name);
  if (body.role !== undefined) bot.setRole(body.role);
  return c.body(null, 204);
});

app.delete("/api/bots/:id", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  await user.deleteBot(id);
  return c.body(null, 204);
});

app.post("/api/bots/:id/messages", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = messageBody.parse(await c.req.json());
  await (await user.bot(id)).send(body.text);
  return c.body(null, 202);
});

app.post("/api/bots/:id/stop", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  await (await user.bot(id)).stop();
  return c.body(null, 204);
});

app.post("/api/bots/:id/clear", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  await (await user.bot(id)).clearMain();
  return c.body(null, 204);
});

app.put("/api/bots/:id/model", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = modelBody.parse(await c.req.json());
  if (!user.availableModels().some((candidate) => candidate.id === body.model)) {
    throw new HTTPException(400, { message: "Model is not available from any configured provider" });
  }
  await (await user.bot(id)).setModel(body.model);
  return c.body(null, 204);
});

app.put("/api/bots/:id/effort", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = effortBody.parse(await c.req.json());
  (await user.bot(id)).setEffort(body.effort);
  return c.body(null, 204);
});

app.put("/api/bots/:id/role", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = roleBody.parse(await c.req.json());
  (await user.bot(id)).setRole(body.role);
  return c.body(null, 204);
});

app.delete("/api/bots/:id/memory/:index", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  (await user.bot(id)).forget(Number(c.req.param("index")));
  return c.body(null, 204);
});

app.get("/api/bots/:id/own-skills", (c) => c.json({ skills: [] }));

app.get("/api/providers", (c) => c.json({ providers: user.providers() }));

app.put("/api/providers/:id", async (c) => {
  const body = builtinProviderBody.parse(await c.req.json());
  try {
    return c.json({ provider: await user.setBuiltinProvider(c.req.param("id"), body) });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

app.post("/api/providers/custom", async (c) => {
  const body = customProviderBody.parse(await c.req.json());
  try {
    return c.json({ provider: await user.addCustomProvider(body) }, 201);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

app.post("/api/providers/:id/device", async (c) => {
  try {
    return c.json(await user.startProviderDeviceLogin(c.req.param("id")));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

app.post("/api/providers/:id/device/poll", async (c) => c.json(await user.pollProviderDeviceLogin(c.req.param("id"))));

app.delete("/api/providers/:id", (c) => {
  user.removeProvider(c.req.param("id"));
  return c.body(null, 204);
});

app.get("/api/mcp", (c) => c.json({ servers: user.mcpServers() }));

app.post("/api/mcp", async (c) => {
  const body = mcpServerBody.parse(await c.req.json());
  const result = await user.addMcpServer(body);
  return result.ok ? c.json({ server: result.server, tools: result.tools }, 201) : c.json({ error: result.error }, 400);
});

app.delete("/api/mcp/:id", (c) => {
  user.removeMcpServer(c.req.param("id"));
  return c.body(null, 204);
});

app.put("/api/bots/:id/mcp", async (c) => {
  const id = c.req.param("id");
  if (!user.hasBot(id)) throw new HTTPException(404, { message: "Bot not found" });
  const body = botMcpBody.parse(await c.req.json());
  return c.json({ servers: (await user.bot(id)).setMcpServers(body.serverIds) });
});

app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

app.get("*", (c) => {
  const pathname = new URL(c.req.url).pathname;
  const candidate = resolve(clientDir, pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
  const file = candidate.startsWith(clientDir) && existsSync(candidate) && !candidate.endsWith("/") ? candidate : join(clientDir, "index.html");
  if (!existsSync(file)) return c.text("Run bun run build first", 503);
  const type = mimeTypes[extname(file)] ?? "application/octet-stream";
  return new Response(readFileSync(file), { headers: { "content-type": type } });
});

Bun.serve({
  hostname: host,
  port,
  fetch: app.fetch,
});

console.log(`flarebot VPS server listening on http://${host}:${port} (data: ${dataDir})`);
