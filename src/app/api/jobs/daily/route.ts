import { handleSchedule } from "@vercel/schedules";
import { getDb } from "@/db";
import { runDaily } from "@/server/chase";
import { syncAll } from "@/server/accounting/sync-all";

export const maxDuration = 300;
/** Most time QuickBooks may take before the emails and deadline warnings go ahead without it. */
const SYNC_MS = 90_000;
const RUN_MS = 270_000;

/** Private: only the Vercel schedule in vercel.json can call this. Runs again an hour later to pick up anything left. */
export const POST = handleSchedule(async () => {
  const db = getDb();
  const start = Date.now();
  // Sync first, so nobody is asked for money that arrived yesterday.
  const synced = await Promise.race([
    syncAll(db, start + SYNC_MS),
    new Promise<"timed out">((done) => setTimeout(done, SYNC_MS + 5_000, "timed out")),
  ]);
  if (synced === "timed out") console.error("Accounting sync ran out of time");
  const day = await runDaily(db, undefined, new Date(), start + RUN_MS);
  console.info("Daily run", { ...day, synced });
});
