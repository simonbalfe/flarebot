import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import type { ActorStorage } from "../../core/host";

export function cloudflareActorStorage(ctx: DurableObjectState): ActorStorage {
  return {
    kv: {
      get: <T>(key: string) => ctx.storage.kv.get<T>(key),
      put: (key: string, value: unknown) => {
        ctx.storage.kv.put(key, value);
      },
      delete: (key: string) => {
        ctx.storage.kv.delete(key);
      },
    },
    sql: {
      exec: <Row extends Record<string, unknown>>(sql: string, ...params: unknown[]) =>
        ctx.storage.sql.exec<Row & Record<string, SqlStorageValue>>(sql, ...params).toArray(),
    },
    alarm: {
      getAlarm: () => ctx.storage.getAlarm(),
      setAlarm: (scheduledTime: number) => ctx.storage.setAlarm(scheduledTime),
      deleteAlarm: () => ctx.storage.deleteAlarm(),
    },
    openPiStorage: () => openDurableObjectSqliteStorage(ctx.storage),
    waitUntil: (work: Promise<unknown>) => ctx.waitUntil(work),
    deleteAll: () => ctx.storage.deleteAll(),
  };
}
