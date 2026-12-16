import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import type { ActorStorage } from "../src/core/host";

class BunSqliteDatabase implements SqliteDatabase {
  #db: Database;
  #queue: Promise<void> = Promise.resolve();

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.#db = new Database(path, { create: true });
    this.#db.exec("PRAGMA journal_mode = WAL");
    this.#db.exec("PRAGMA foreign_keys = ON");
  }

  #serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  #executor(): SqliteExecutor {
    const db = this.#db;
    return {
      async exec(sql: string): Promise<void> {
        db.exec(sql);
      },
      async run(sql: string, ...params: SqliteValue[]): Promise<void> {
        db.query(sql).run(...(params as SQLQueryBindings[]));
      },
      async runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
        const result = db.query(sql).run(...(params as SQLQueryBindings[]));
        return result.changes;
      },
      async get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
        const row = db.query<T, SQLQueryBindings[]>(sql).get(...(params as SQLQueryBindings[]));
        return row === null ? undefined : row;
      },
      async all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
        return db.query<T, SQLQueryBindings[]>(sql).all(...(params as SQLQueryBindings[]));
      },
    };
  }

  exec(sql: string): Promise<void> {
    return this.#serialize(() => this.#executor().exec(sql));
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.#serialize(() => this.#executor().run(sql, ...params));
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.#serialize(() => this.#executor().runCounted(sql, ...params));
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.#serialize(() => this.#executor().get<T>(sql, ...params));
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.#serialize(() => this.#executor().all<T>(sql, ...params));
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.#serialize(async () => {
      const tx = this.#executor();
      await tx.exec("BEGIN IMMEDIATE");
      try {
        const value = await callback(tx);
        await tx.exec("COMMIT");
        return value;
      } catch (error) {
        try {
          await tx.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "SQLite transaction rollback failed");
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.#serialize(async () => {
      this.#db.close();
    });
  }
}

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
    openPiStorage: () => SqliteStorage.open(new BunSqliteDatabase(piPath)),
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
