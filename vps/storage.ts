import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ActorStorage } from "../src/core/host";

export function vpsActorStorage(dataDir: string, actorId: string, onAlarm: () => Promise<void>): ActorStorage {
  const safeId = actorId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const actorDir = join(dataDir, "actors", safeId);
  const statePath = join(actorDir, "state.sqlite");
  const piPath = join(actorDir, "pi.sqlite");
  mkdirSync(dirname(statePath), { recursive: true });

  const db = new Database(statePath, { create: true });
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE IF NOT EXISTS flarebot_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");

  let alarmAt: number | null = null;
  let alarmTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleTimer = (at: number) => {
    if (alarmTimer !== null) clearTimeout(alarmTimer);
    alarmAt = at;
    const delay = Math.max(0, at - Date.now());
    alarmTimer = setTimeout(() => {
      alarmAt = null;
      alarmTimer = null;
      void onAlarm().catch((error: unknown) => console.error(JSON.stringify({ event: "vps_alarm_failed", actorId, error: String(error) })));
    }, delay);
  };

  return {
    kv: {
      get: <T>(key: string): T | undefined => {
        const row = db.query<{ value: string }, [string]>("SELECT value FROM flarebot_kv WHERE key = ?").get(key);
        return row === null ? undefined : (JSON.parse(row.value) as T);
      },
      put: (key: string, value: unknown): void => {
        db.query("INSERT INTO flarebot_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
      },
      delete: (key: string): void => {
        db.query("DELETE FROM flarebot_kv WHERE key = ?").run(key);
      },
    },
    sql: {
      exec: <Row extends Record<string, unknown>>(sql: string, ...params: unknown[]): Row[] =>
        db.query<Row, SQLQueryBindings[]>(sql).all(...(params as SQLQueryBindings[])),
    },
    alarm: {
      getAlarm: async () => alarmAt,
      setAlarm: async (scheduledTime: number) => {
        scheduleTimer(scheduledTime);
      },
      deleteAlarm: async () => {
        if (alarmTimer !== null) clearTimeout(alarmTimer);
        alarmAt = null;
        alarmTimer = null;
      },
    },
    openPiStorage: () => openNodeSqliteStorage(piPath),
    waitUntil: (work: Promise<unknown>) => {
      void work.catch((error: unknown) => console.error(JSON.stringify({ event: "vps_background_failed", actorId, error: String(error) })));
    },
    deleteAll: async () => {
      if (alarmTimer !== null) clearTimeout(alarmTimer);
      alarmAt = null;
      alarmTimer = null;
      db.close();
      rmSync(actorDir, { recursive: true, force: true });
    },
  };
}
