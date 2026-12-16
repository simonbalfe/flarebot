# flarebot

Always-on AI teammates that run on Cloudflare. You message a Bot like a coworker, and it works in its own Chrome tab on a shared Linux computer that you can watch and take over.

Each Bot is a separate bubble: its own role, tab, folder, skills, CLIs, memory and model. All Bots share one computer and one Chrome, so logins are shared. Bots share knowledge only by messages, which go through a durable queue in each Bot.

Inspired by the UX of [Grok Bot](https://docs.x.ai/grok-bot/overview).

**Status:** deployed. The sign-in protection is tested live, but Bots and the computer are only tested locally.

## Features

| Feature | Status |
| --- | --- |
| Named Bots with a role, chat, steering and stop | Built |
| Memory managed through chat, and a model and effort picker per Bot | Built |
| Multi-provider model registry: ChatGPT Plus/Pro & GitHub Copilot device-code OAuth, Cloudflare Workers AI, Google Gemini, Anthropic, OpenAI, OpenRouter, xAI, DeepSeek, Groq, Mistral, custom OpenAI-compatible endpoints (Ollama, vLLM, LiteLLM) and `scripts/agy-bridge.ts` for Antigravity subscriptions, configured in Details > Providers | Built |
| One shared computer and Chrome, with a window per Bot | Built, tab control tested locally |
| Each Bot's files live in its own Durable Object: file tools, a just-bash shell and git run without the computer; `run_linux` uses the computer for real binaries and builds | Built, not yet run by a Bot |
| Threads per Bot: start, switch, rename, stop and close | Built, start and close tested locally |
| Clear a Bot's main chat from Details, keeping its memory, folder and threads | Built, tested locally |
| Each Bot's folder is a clone of its own Cloudflare Artifacts repo, shared by all its threads and auto-saved when the Bot goes idle | Built, clone and auto-save tested locally |
| Projects: shared Artifacts repos any Bot can start a thread in, on its own branch | Built, clone tested locally |
| Edit and delete Bots, rename and delete groups, from a right-click menu | Built, tested locally |
| Bots messaging each other through a durable queue, with retries and automatic replies | Built, not yet run with a model |
| Group chats of 2 to 6 Bots, with `@` mentions and `@everyone` | Built, not yet run with a model |
| Commands, plus screenshots, clicks, typing, keys and scrolling in the Bot's tab | Built |
| Live preview, take over, hand back | Built |
| Sleep when idle, restore from a snapshot | Built |
| Each Bot's `bin` and the Chrome profile backed up to R2 on sleep, restored after a reset or a snapshot that won't restore | Built, backup and restore tested locally |
| Import cookies from local Chrome | Built |
| Email code sign-in for allowed emails | Built |
| Installable mobile app (PWA) with an iOS Messages style phone layout | Built, tested at phone size locally |
| Approval cards with Allow once, Always allow and Deny for MCP tools that change things and for actions a Bot asks about, an Ask first switch per Bot, and an action log | Built, routes and cards tested locally, not yet run by a Bot |
| Secure Form: a masked card for passwords and keys, kept encrypted in the vault and typed or passed to commands without the model seeing them | Built, not yet run by a Bot |
| Skills and CLIs that each Bot creates and downloads for itself | Built, not yet run by a Bot |
| Routines: schedules a Bot sets up from chat, in any timezone, with run now, pause, the last 20 runs and a private webhook per routine | Built, schedule maths and routes tested locally, not yet run by a Bot |
| Mini apps: small JavaScript programs a Bot writes or you add through the API, each run as a Durable Object Facet with its own SQLite database, no network unless hosts are approved, and stop and delete | Built, API and lifecycle tested locally, not yet run by a Bot |
| Dry run | Planned |
| Remote MCP servers, added once and switched on per Bot, with the codemode gateway built in and signed in over OAuth | Built. OAuth sign-in to codemode not yet tested end to end |
| One shared pool of CLIs and Agent Skills in Artifacts, ticked per Bot | Built, add, tick and remove tested locally |
| Bots write their own CLIs in any language and skills, and publish them to the pool | Built, a Bot has published a Go CLI; skill publishing not yet run by a Bot |
| Your own Mac as native Bot tools, through the `flarebot-local` daemon, with allowed folders and an approval dialog per action | Built, run by a Bot on live |
| One-line Mac install with a LaunchAgent, a folder picker and browser approval instead of pairing codes | Built, link flow and daemon tested locally |
| Model turns on your own Mac's Claude Code login through the Mac daemon, falling back to the cloud container when the Mac is offline | Built, not yet run live |
| Desktop app (Tauri) that starts the Mac daemon and keeps it running when the window is closed | Built, compiles, not yet run |
| Android and iOS apps (Capacitor) around the same deployed UI, without the Mac daemon | Android debug APK builds; iOS project generated, needs Xcode to build |
| App library of 194 checked remote MCP servers, with one-click sign-in for 132 and a Connect card when a Bot needs an app | Built. Sign-in not yet tested end to end; 34 apps need a registered OAuth app in Infisical first |
| Push notifications when a Bot finishes, from the bell in the chat list | Phone apps only (native push). The web app has no service worker, so no browser push |
| Native push on the phone apps through APNs and FCM | Built, not yet run: needs the APNs key and a Firebase project in Infisical |
| Optional Langfuse traces for every Bot run, with each model turn and tool call nested, on when the `LANGFUSE_*` secrets are in Infisical | Built, checked against the self-hosted Langfuse |
| Experimental 3D view on desktop: Bots at work on a factory platform in an orange cloud sky, from the Chats / 3D switch or `/?view=3d` | Built, tested locally |
| HTTP API with a key and an OpenAPI spec at `/api/openapi.json`: Bots, threads, groups, projects, skills, CLIs, MCP servers, the computer and each Bot's browser tab | Built, new endpoints tested locally |
| Voice | Planned |

## Quick start

You need [Bun](https://bun.sh), Docker or OrbStack, `sec` access to Infisical, and `wrangler login` for the remote Artifacts binding.

```sh
bun install --ignore-scripts
bun run dev
```

Open http://127.0.0.1:8787. The first run builds the computer image, which takes a few minutes.

## Commands

| Command | What it does |
| --- | --- |
| `bun run dev` | Start the app and computer locally |
| `bun run vps` | Run Flarebot standalone on a VPS or Mac with local SQLite (`FLAREBOT_DATA_DIR`, `PORT`, optional `FLAREBOT_API_KEY`) |
| `bun run agy:bridge` | Run the OpenAI-compatible Antigravity CLI bridge (`PORT=48790`, optional `AGY_BRIDGE_TOKEN`) |
| `bun run typecheck` | Check types |
| `bun run build` | Build for production |
| `scripts/deploy.sh` | Deploy, including migrations and secrets |
| `bun run tauri:build` | Build the Mac app |
| `bun run cap:sync` | Build the web app and sync it into the Android and iOS projects |
| `bun run cap:android` | Run the Android app on a connected phone |
| `bun run cap:ios` | Open the iOS project in Xcode |
| `bun run android:release` | Build the signed Android release APK |
| `bun scripts/import-chrome-cookies.ts` | Copy local Chrome logins to the computer |
| `bun scripts/add-cli.ts --file <path> [--name <name>] [--description <text>]` | Add a Linux `amd64` CLI to the shared pool, then tick it per Bot in Details |
| `curl -fsSL <app url>/mac/install.sh \| sh` | Connect this Mac: installs the daemon, then asks for a folder and opens the browser to approve |
| `bun scripts/add-skill.ts --path <skill folder or SKILL.md>` | Add an Agent Skill to the shared pool, then tick it per Bot in Details |
| `bun scripts/install-on-computer.ts --file <path> --to /workspace/bots/<id>/<path>` | Copy a CLI or skill to a Bot's folder. Add `--executable` for a CLI |

Read [Cookie import](docs/architecture.md#cookie-import) before importing. Every Bot can use imported logins.

## How it works

![Container diagram. You use the web or desktop app, the Worker routes to Bot Durable Objects, model turns go over a WebSocket to Claude Code on your Mac or to a cloud container, and Bots use a shared computer, Artifacts folders and MCP servers.](docs/how-it-works.svg)

- **Bot:** a Durable Object with its own role, memory, threads, inbox and outbox. It runs the agent loop in Pi. Model turns go to Claude Code on your Mac through the `Mac` Durable Object and the daemon when your Mac is connected and logged in, and otherwise to a cloud container.
- **Threads:** each thread is a new conversation, in the Bot's own folder or in a project.
- **Projects:** shared Artifacts repos. A Bot works in a project on its own branch, `flarebot/<Bot repo>`.
- **Messages:** any Bot can message any other Bot. The sender writes to its outbox, which retries until the other Bot's inbox accepts it, and the answer comes back the same way.
- **Folder:** `/workspace/bots/<Bot ID>` in the Bot's own Durable Object, a git clone of the Bot's own Cloudflare Artifacts repo, auto-saved when the Bot goes idle.
- **Computer:** one Linux container shared by all Bots, with one Chrome and a window per Bot, that sleeps when idle. It is used for Chrome, `run_linux` and the shared pool, and starts only for those.

[Architecture](docs/architecture.md) has the details.

## Docs

| Doc | Read it for |
| --- | --- |
| [Architecture](docs/architecture.md) | How it works, and known limits |
| [Roadmap](docs/roadmap.md) | What's next, costs, open decisions |
| [Grok Bot UX](docs/research/grok-bot-ux.md) | The experience flarebot is based on |
| [How Grok Bot works](docs/research/how-grok-bot-works.md) | Grok Bot's internals, from docs and captured traffic |
| [Agent coordination](docs/research/agent-coordination.md) | beads, Agent Mail and DeltaDB, and what to take from them |
| [Architecture diagram](docs/architecture.html) | The system, with CDP browser control and one tab per Bot marked as new |
| [Target diagram](docs/overview.html) | The planned system, including parts not built yet |
| [UI mock](docs/research/ui-mock.html) | The planned features, in an earlier visual style |
| [AGENTS.md](AGENTS.md) | Instructions for coding agents |
