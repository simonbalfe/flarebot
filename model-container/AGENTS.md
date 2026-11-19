# model-container

- `server.ts` calls `__test.resetSharedSession` from `pi-claude-bridge` to recover from session mismatches. When bumping the `pi-claude-bridge` pin, re-check that `__test.resetSharedSession` still exists and still resets one session, then re-run a text turn and a tool-call turn.
- A running turn writes a blank line every 30 seconds so the Worker's idle timeout does not fire on quiet turns. Keep `sleepAfter` in `src/worker/model-container.ts` above the longest turn.
