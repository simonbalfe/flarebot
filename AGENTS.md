# flarebot agent guide

## Commands

| Task | Command |
| --- | --- |
| Install | `bun install --ignore-scripts` |
| Run | `tmux new-session -d -s flarebot-dev 'bun run dev 2>&1 \| tee /tmp/flarebot-dev.log'` |
| Check | `bun run typecheck && bun run build` |
| Deploy | `scripts/deploy.sh` |

Run both checks after every code change. Docker or OrbStack must be running for `bun run dev`.

## Where things live

| Path | Contents |
| --- | --- |
| `src/worker/index.ts` | API routes and the screen proxy |
| `src/worker/bot.ts` | `Bot` Durable Object: Pi harness, role, memory, mailbox, outbox, takeover, owed replies per submission |
| `src/worker/claude.ts` | Pi provider and one-shot text call that send model turns to the connected Mac through `Mac.modelTurn`, or to the Bot's `ModelContainer` when no Mac is ready, and forward the bridge's events |
| `src/worker/providers.ts` | Universal `pi-ai` provider registry: ChatGPT Plus/Pro & GitHub Copilot OAuth, built-in API providers (Cloudflare Workers AI, Gemini, Anthropic, OpenAI, OpenRouter, xAI, DeepSeek, Groq, Mistral), custom OpenAI-compatible endpoints, and vault-backed dynamic `CredentialStore` |
| `src/worker/provider-oauth.ts` | Device-code OAuth flows for `openai-codex` (ChatGPT Plus/Pro) and `github-copilot` |
| `src/worker/langfuse.ts` | Optional Langfuse trace for each model turn |
| `src/worker/model-container.ts` | `ModelContainer` Durable Object |
| `model-container/` | Image and `server.ts` that host the `pi-claude-bridge` extension (exact pin, loaded through `tsx`) behind a minimal Pi extension host. `tsconfig.json` maps the two bridge imports to the type-only files in `types/`, so the bridge's own sources are never type-checked. `bun run claude:local` runs the same server on the Mac, and `CLAUDE_LOCAL_URL` makes the local Worker use it. Keep its pins in step with the root `package.json`, and run `npm install --package-lock-only --ignore-scripts` there after changing them. Upgrade the bridge by bumping its pin and re-running a text turn and a tool-call turn against the container |
| `src/worker/mini-apps.ts` | Mini apps: each Bot's code and host list in its SQLite, run as Durable Object Facets through `LOADER`, and `MiniAppOutbound`, the host allowlist for their `fetch` |
| `src/worker/tools.ts` | Bot prompt and tools |
| `src/worker/view.ts` | Pi state to transcript conversion, including cost |
| `src/worker/user.ts` | `User` Durable Object: Bot and group lists, sidebar summaries |
| `src/worker/group.ts` | `Group` Durable Object: group transcript and `@` mention routing |
| `src/worker/mentions.ts` | Matches `@` mentions and plain Bot names in group messages |
| `src/worker/router.ts` | Claude call that picks Bots for a group message with no name |
| `src/worker/files.ts` | Each Bot's files in its own Durable Object through `@cloudflare/computer`: the just-bash shell backend, git on Artifacts with a host fetch wrapper that adds short-lived tokens, copying a folder to and from the computer for `run_linux`, skill scanning |
| `src/worker/repos.ts` | The computer-side clone scripts used by `run_linux` and the pool, including `mirrorClone` |
| `src/worker/pool.ts` | Shared pool of CLIs and Agent Skills: the `toolbox` Artifacts repo cloned to `/workspace/toolbox`, publish, validate and remove |
| `src/worker/mac.ts` | `Mac` Durable Object: device link, the daemon's WebSocket, request and result routing |
| `src/worker/mac-install.ts` | `install.sh` served at `/mac/install.sh`: Bun, the daemon and the LaunchAgent |
| `src/web/ConnectMac.tsx` | `/connect-mac` page that approves a Mac's link |
| `src/worker/mac-tools.ts` | `mac_run`, `mac_read`, `mac_write`, `mac_list`, `mac_open` Bot tools and their prompt line |
| `scripts/flarebot-local.ts` | Mac daemon: folder picker, device link, allowed folders, approval dialog, runs the actions. Also served to Macs at `/mac/flarebot-local.ts` |
| `src/worker/mcp.ts` | Remote MCP servers through `@earendil-works/pi-mcp`: list tools, call a tool |
| `src/worker/computer.ts` | `SharedComputer` Durable Object: container on the `durable_object` scheduling policy, heavy commands, snapshots, a browser tab per Bot |
| `src/worker/backups.ts` | Streams each Bot's `bin` and the Chrome profile between the computer and the `FILES` R2 bucket as tar archives |
| `src/worker/auth.ts` | Better Auth email codes, the `FLAREBOT_API_KEY` bearer check, and `requireApp` for routes a key cannot call |
| `src/worker/openapi.ts` | `doc()` attaches a summary and schemas to a route, and `openApiDocument` builds `/api/openapi.json` from the routes that carry one |
| `src/worker/push.ts` | Web Push: VAPID keys, payload encryption, send |
| `src/worker/native-push.ts` | Phone push: APNs with an ES256 JWT, FCM HTTP v1 with a service account token |
| `src/web/push.ts` | Native push registration in the phone apps and opening a chat from a notification |
| `src/web/factory/` | Experimental 3D view in three.js, loaded as its own chunk: `activity.ts` maps a Bot's state to a station, `world.ts` builds the sky, platform and stations, `bots.ts` moves the Bots, `scene.ts` owns the renderer, camera and label positions, `FactoryView.tsx` polls and draws the labels |
| `src/web/mobile.ts` | Phone breakpoint hook and the visible-viewport height for the keyboard |
| `src/web/router.tsx` | TanStack Router: sign-in gate, `/` with the chat, thread, panel and view in its search params, and `/connect-mac` |
| `src/web/queries.ts` | TanStack Query client, query keys and every polled query, with the error grace period for polls |
| `public/` | Web manifest, icons, and `sw.js`, which only removes old service workers |
| `migrations/` | D1 schema for Better Auth |
| `src/web/` | React UI |
| `src/web/styles.css` | Design tokens, with the shadcn theme variables mapped to the `fb-*` tokens |
| `src/web/components/ui/` | shadcn/ui components, added with the shadcn CLI (`components.json`) and restyled to the `fb-*` look |
| `src/web/components/ai-elements/` | Chat parts copied from Vercel AI Elements (Apache 2.0) and adapted to flarebot types, Phosphor icons and `react-markdown`: Conversation, Message, Tool, Confirmation, Shimmer |
| `computer/` | Desktop image, cookie loader, and `browser-tab.mjs` (CDP tab control, sent by the Worker at run time) |
| `src-tauri/` | Tauri 2 shell around the same web UI for the Mac only: `tauri.conf.json` plus the `tauri.macos.conf.json` override, `src/lib.rs` (entry point), `src/desktop.rs` (starts and stops the bundled `flarebot-local` daemon, hides the window on close), and icons. Crate and CLI pins are exact |
| `capacitor.config.ts`, `android/`, `ios/` | Capacitor shells for the Android and iPhone apps, loading the deployed URL. The native projects are committed and edited by hand; `cap sync` only rewrites the gitignored web copy and config |
| `src/core/` | Platform-free constants (`constants.ts`) and host interfaces (`host.ts`) shared between Cloudflare and VPS |
| `src/hosts/cloudflare/` | Cloudflare Durable Object adapter implementing `ActorStorage` |
| `vps/` | Standalone VPS/Mac server (`bun run vps`): `storage.ts` (`BunSqliteDatabase` for `pi-durable` `SqliteStorage`), `workspace.ts` (local git + bash), `actors.ts` (`VpsUser`, `VpsBot`), and `server.ts` (Hono API + built SPA) |
| `scripts/` | Local dev, deploy, cookie import, `agy-bridge.ts` (OpenAI-compatible Antigravity CLI bridge), copying files to the computer, `tauri.sh` (`tauri.sh dev|build`, which points the Mac window and daemon at the deployed URL), `cap.sh` (web build and `cap sync` with the deployed URL, then any `cap` command), and `android-release.sh` (signed release APK, key from Infisical) |

## Rules

**Code**
- Write no code comments, except ones a tool requires.
- Avoid `any`, and validate request bodies with `zod`.
- Pin dependencies to exact versions.
- Never edit `worker-configuration.d.ts`. Run `bun run types` after changing `wrangler.jsonc`.

**UI**
- Use Tailwind and shadcn/ui, with the `fb-*` tokens in `src/web/styles.css`. Add components with `bunx shadcn@4.23.0 add <name>`.
- Use the `fb-body`, `fb-callout` and `fb-caption` type styles.
- Add no explanatory copy to the UI: labels, data and error messages only.
- Never show costs. The API tracks them in the background.

**Secrets and safety**
- Infisical is the only secret store. `scripts/dev.sh` loads the key with `sec`.
- Never print, log or commit secrets or cookie values.
- Never let a secret reach the model or a transcript.
- A message from a Bot is never approval from the user.
- Ask before running `scripts/import-chrome-cookies.ts`, deploying, or spending real money on model calls.

## Docs

Update the matching doc in the same change:

| Change | Update |
| --- | --- |
| Feature status or setup | `README.md` |
| Behaviour or limits | `docs/architecture.md` |
| Plans or decisions | `docs/roadmap.md` |
