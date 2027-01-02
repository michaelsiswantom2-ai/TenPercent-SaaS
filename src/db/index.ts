import "server-only";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/lib/env";
import * as schema from "./schema";

/** Any Drizzle Postgres database (or transaction) with our schema. Services take this so tests can pass PGlite. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const globalForDb = globalThis as unknown as { __db?: Db };

export function getDb(): Db {
  if (!globalForDb.__db) {
    // prepare:false keeps us compatible with transaction poolers (Neon, Supabase).
    const client = postgres(env().DATABASE_URL, { prepare: false, max: 5, idle_timeout: 20 });
    globalForDb.__db = drizzle(client, { schema }) as unknown as Db;
  }
  return globalForDb.__db;
}
