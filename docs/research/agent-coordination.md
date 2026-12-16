# Agent coordination

Research from 1 December 2026 into beads_rust, MCP Agent Mail and DeltaDB, and what flarebot and flockr can take from them. Nothing was installed or run.

## Conclusion

1. Each tool covers a different layer. None replaces another.
2. flockr already covers tasks and coordination. flarebot covers messaging between Bots.
3. Keep live state on a server. Git holds commits and, at most, a read-only export.
4. DeltaDB is the only one that syncs uncommitted work across machines. Copy its ideas. Do not depend on it yet.

## Layers

| Layer | Question | Tool | flarebot | flockr |
| --- | --- | --- | --- | --- |
| Tasks | What should I do next? | beads_rust | None | Tasks, blockers, claims, 15-minute leases |
| Messages and locks | Who is doing what? | MCP Agent Mail | Mailbox and outbox, no locks | Threads, live events, working areas |
| Code and conversation | What changed, and why? | DeltaDB | Auto-save commits on the Bot's own branch | Branch and Git worktree per task, saved sessions |
| Published code | What shipped? | Git | Artifacts | GitHub |

## beads_rust

[Source](https://github.com/Dicklesworthstone/beads_rust). A local task tracker run from a command line.

| Topic | Finding |
| --- | --- |
| Storage | SQLite is primary, inside the repo's `.beads/` folder. Commands export to `issues.jsonl`, which git carries |
| Ready work | `br ready` lists tasks that are open, not blocked and not deferred |
| Claim | `--claim` sets status and owner atomically. Another owner gives `CLAIM_CONFLICT`, marked not retryable |
| Stale claims | Never taken back automatically. An agent claim is a candidate after 2 quiet hours, a human one after 24. A reclaim checks the exact previous owner and update time, and writes an audit comment in the same transaction |
| Closing | Policy can require ticked acceptance criteria, a fresh comment and named gates for a transition |
| Merges | Three-way merge against the last local export. A conflicting edit stops and asks for a policy |
| Real time | Listed as unsupported. Collaboration is async through git |

## MCP Agent Mail

[Source](https://github.com/Dicklesworthstone/mcp_agent_mail_rust). An inbox and file reservations for coding agents, with 47 MCP tools.

| Topic | Finding |
| --- | --- |
| Storage | SQLite is the live state. A git archive is written afterwards for audit and recovery |
| Real time | Saved at once, but agents pull with `fetch_inbox`. Monitors read delivery events after a saved cursor, and get an error if events they missed were deleted. Its "signals" were not checked |
| Reservations | Expiring leases on file patterns. Advisory, with a git hook that blocks conflicting commits |
| Broadcast | Refused, because agents overuse it. A shared project mailbox stores one copy |
| Link to tasks | The task ID is also the message thread ID |
| Machines | Same machine or same filesystem. Its README says it is not a distributed system |
| Scale | With 60 agents, reservations took about 4.7 s at the median and 15 s at p99 on v0.3.39 |
| Worktrees | Advises against them. flockr and DeltaDB both isolate work per task instead |

Its [Durable Object study](https://github.com/Dicklesworthstone/mcp_agent_mail_rust/blob/main/docs/ISSUE_389_DURABLE_OBJECT_FEASIBILITY.md) ran on local workerd with a JavaScript prototype:

- 30 duplicate sends with one key stored one message. 30 claims on one path gave one grant.
- Requests interleave across an `await`: ten read, await, write increments added only one. Read, decide, write and record the retry key in one `transactionSync()`, with no network call inside.
- Its 50 requests a second target was not passed, and nothing was deployed.

## DeltaDB

[Source](https://delta.dev/deltadb). Zed's version control under its Delta app. Delta is in public beta.

| Topic | Finding |
| --- | --- |
| Unit | A delta: one edit, file tree change, message or comment, with an author and the version it builds on |
| Sync | Every client holds a copy and syncs as you type. Concurrent edits converge on every machine (CRDT, loosely based on diamond-types) |
| Git | Stays for commits, branches and pushes. Git merge conflicts remain conflicts |
| Conversation | Messages and edits share one history, so code links back to its conversation, and a thread can be rewound with its files |
| Worktrees | One per thread, durable in DeltaDB. The folder on disk is temporary and not a Git worktree. Subagent checkouts are copy-on-write clones on APFS, Btrfs and XFS |
| Storage | Cloudflare Durable Objects with SQLite for live deltas, R2 for files and git packs, KV and D1 for metadata. Cloud Runners use E2B |
| Agents | Delta's own agent, and a Claude Code plugin in beta. Claude Code cloud, print mode and SDK sessions are not supported. Pi is in progress |
| CLI | Search, query, fork, share and mount threads, with JSON output |
| Two people in Claude Code | `/delta share` invites by email or team, and `/delta join` opens a synced checkout with the chat. Each person runs their own Claude, but a new prompt takes over any running turn in the thread, so one Claude works per thread at a time |
| Offline | Work continues and syncs later. If a teammate changed the thread meanwhile, syncing pauses, and you fork or discard your changes |
| Roadmap | In progress: sandboxing, repository permissions, ACP. Up next: an MCP server and agent-to-agent coordination |
| Price | Personal $0, Pro $10 a month. Cloud Runners are free for now |
| Licence | The [Claude Code plugin](https://github.com/zed-industries/delta-claude) is AGPL-3.0. No licence or self-hosting option was found for DeltaDB itself |
| Privacy | Code, conversations and uncommitted edits go to Zed's servers, encrypted at rest. Model API keys in settings sync too |
| Sharing | Sharing a thread gives access to every worktree history in its repositories, not only that thread |
| Deletion | Delete Locally does not reliably remove the server copy. Account deletion is by email |

It does not cover tasks, claims or leases. Text that merges cleanly can still be wrong: two agents can make edits that converge and do not compile.

## What to use

| Technique | From | Where | State today |
| --- | --- | --- | --- |
| Expiring lease on the Bot's Chrome tab | Agent Mail | flarebot | Threads and groups can clash on the one tab, a known limit |
| Commit per turn, tagged with the message, so a thread can rewind its files | DeltaDB | flarebot | Auto-save runs when the Bot goes idle |
| Disposable copy-on-write clones in place of Git worktrees | DeltaDB | flockr | Worktrees pile up, and a branch is locked to one (ADR 0028) |
| Link each edit to the message that caused it | DeltaDB | flockr | Commits and sessions are saved per task, not per edit |
| Pick by priority and by what a task unblocks | beads_rust | flockr | Oldest ready task first |
| Retry key on create, stored in the same transaction | Agent Mail | flockr | None found |
| Acceptance checklist before closing | beads_rust | flockr | A named reviewer must approve. No checklist |
| Read-only JSONL export of tasks to git | beads_rust | flockr | None found |
| Task ID as the thread ID | Agent Mail | flarebot, if it gets tasks | flockr has it |

## Skip

| Idea | Reason |
| --- | --- |
| Git as the live source of truth | beads_rust needs extensive merge and repair code for it |
| A second task board inside flarebot | flockr has an MCP endpoint and flarebot is an MCP client. The two have not been tested together |
| A CRDT of our own | Each task already has its own branch, so two agents rarely type in one file |
| DeltaDB for client code | It sends uncommitted code and conversations to Zed's servers |

## Licences

beads_rust and MCP Agent Mail use MIT with a rider that grants OpenAI, Anthropic and anyone acting for them no rights, and counts analysis as use. Working on them through Claude is a grey area. Borrow ideas and copy no code. Both were cloned and read before the rider was noticed, and the clones were deleted.

## Not verified

- Whether flarebot Bots can work through flockr's MCP endpoint.
- How Agent Mail signals work.
- DeltaDB speed, reliability, and behaviour on Simon's repos.
- The DeltaDB licence. Press reports about open-sourcing it disagree.

## Sources

| Subject | Links |
| --- | --- |
| DeltaDB | [Overview](https://delta.dev/deltadb), [deep dive](https://delta.dev/blog/future-of-version-control), [Delta and Git](https://delta.dev/docs/concepts/delta-and-git), [worktrees](https://delta.dev/docs/concepts/worktrees), [worktree reasoning](https://delta.dev/blog/escaping-the-tyranny-of-worktrees), [CLI](https://delta.dev/cli), [Claude Code plugin](https://delta.dev/docs/cli/claude-code), [roadmap](https://delta.dev/roadmap), [pricing](https://delta.dev/pricing), [data storage](https://delta.dev/docs/privacy-and-security/data-storage), [announcement](https://zed.dev/blog/introducing-deltadb) |
| DeltaDB, secondary | [Tom Rochette](https://tomrochette.com/agents/surfaces/delta/), [AI Bacon](https://aibacon.net/posts/zed-delta-private-beta-deltadb-crdt-version-control-agents.html), [AlphaSignal](https://alphasignal.ai/news/zed-launches-delta-to-replace-git-where-ai-agents-write-code) |
| beads_rust | Repo README and agent integration guide at 30 November 2026 |
| MCP Agent Mail | Repo README, consistency contract and Durable Object study at 30 November 2026 |
| Compared with | `docs/architecture.md`, and flockr's README, claim code and ADRs 0027, 0028 and 0032 |
