import { type AuthProvider, type LlmContent, McpClient, StreamableHttpTransport, toLlmContent } from "@earendil-works/pi-mcp";

const requestTimeoutMs = 30_000;
const maxTextChars = 30_000;
const clientInfo = { name: "flarebot", version: "0.1.0" };
const codemodeServerId = "codemode";
const codemodeDescription =
  "Gateway to external APIs and connected MCP servers. First call its docs tool with query set to the user's request; it returns the matching skill. Follow it. Find endpoints and MCP tools with its search tool, then call them with its execute tool, running several calls in one execute where you can.";

export interface McpServerConfig {
  id: string;
  name: string;
  url: string;
  description: string;
  headers: Record<string, string>;
  authProvider?: AuthProvider;
  auth?: McpAuth;
  catalogId?: string;
}

export type McpAuth = "token" | "oauth";

export interface McpServerSummary {
  id: string;
  name: string;
  url: string;
  description: string;
  hasToken: boolean;
  builtIn: boolean;
  auth: McpAuth;
  catalogId: string | null;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

export interface McpCallResult {
  content: LlmContent[];
  isError: boolean;
}

export function serverSummary(server: McpServerConfig): McpServerSummary {
  return { id: server.id, name: server.name, url: server.url, description: server.description, hasToken: Object.keys(server.headers).length > 0, builtIn: isBuiltInServer(server.id), auth: isBuiltInServer(server.id) ? "oauth" : (server.auth ?? "token"), catalogId: server.catalogId ?? null };
}

export function isBuiltInServer(id: string): boolean {
  return id === codemodeServerId;
}

export function codemodeServer(env: { CODEMODE_MCP_URL: string }, agent?: { name: string; authProvider: AuthProvider }): McpServerConfig {
  const base = { id: codemodeServerId, name: codemodeServerId, url: env.CODEMODE_MCP_URL, description: codemodeDescription };
  return agent === undefined ? { ...base, headers: {} } : { ...base, headers: { "x-codemode-agent": agent.name }, authProvider: agent.authProvider };
}

function clip(content: LlmContent): LlmContent {
  if (content.type !== "text" || content.text.length <= maxTextChars) return content;
  return { ...content, text: `${content.text.slice(0, maxTextChars)}\n[cut at ${maxTextChars} characters]` };
}

async function withClient<T>(server: McpServerConfig, work: (client: McpClient) => Promise<T>): Promise<T> {
  const client = new McpClient({ ...clientInfo, requestTimeoutMs, connectTimeoutMs: requestTimeoutMs });
  try {
    await client.connect(new StreamableHttpTransport({ url: server.url, headers: server.headers, openGetStream: false, ...(server.authProvider === undefined ? {} : { authProvider: server.authProvider }) }));
    return await work(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

export function listTools(server: McpServerConfig): Promise<McpTool[]> {
  return withClient(server, async (client) =>
    (await client.listTools()).map((tool) => ({ name: tool.name, description: tool.description ?? tool.title ?? "", inputSchema: tool.inputSchema, readOnly: tool.annotations?.readOnlyHint === true })),
  );
}

export function callTool(server: McpServerConfig, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
  return withClient(server, async (client) => {
    const result = await client.callTool(name, args);
    return { content: toLlmContent(result).map(clip), isError: result.isError === true };
  });
}
