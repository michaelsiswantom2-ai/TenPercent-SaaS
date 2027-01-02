import { handleSchedule } from "@vercel/schedules";
import { getDb } from "@/db";
import { runDaily } from "@/server/chase";
import { syncAll } from "@/server/accounting/sync-all";

export const maxDuration = 300;

/** Private: only the Vercel schedule in vercel.json can call this. Safe to run twice. */
export const POST = handleSchedule(async () => {
  const db = getDb();
  // Sync first, so nobody is asked for money that arrived yesterday.
  const synced = await syncAll(db);
  const day = await runDaily(db);
  console.info("Daily run", { ...day, synced });
});
