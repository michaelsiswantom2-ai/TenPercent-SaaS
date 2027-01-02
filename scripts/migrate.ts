/** Applies pending migrations to DATABASE_URL. Safe to run on every deploy. */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// A preview that shares the live database must not change it from an unmerged branch.
if (process.env.VERCEL_ENV === "preview" && process.env.PREVIEW_HAS_OWN_DATABASE !== "1") {
  console.warn("Preview build: no migrations ran. Set PREVIEW_HAS_OWN_DATABASE=1 if previews have their own database.");
  process.exit(0);
}

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  // Lets a preview build without a database; production must have one.
  if (process.env.VERCEL_ENV === "production") throw new Error("DATABASE_URL is not set");
  console.warn("DATABASE_URL is not set, so no migrations ran");
  process.exit(0);
}
async function main(target: string) {
  const client = postgres(target, { max: 1, onnotice: () => {} });
  await migrate(drizzle(client), { migrationsFolder: "drizzle" });
  await client.end();
  console.log("Migrations applied");
}
main(url).catch((e) => {
  console.error(e);
  process.exit(1);
});
