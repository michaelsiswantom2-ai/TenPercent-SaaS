/** Applies pending migrations to DATABASE_URL. Safe to run on every deploy. */
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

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
