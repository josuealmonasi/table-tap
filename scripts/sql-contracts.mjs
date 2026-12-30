import { fileURLToPath } from "node:url";
import pg from "pg";
import { refuseProduction } from "./preflight.mjs";
import { cases } from "./sql-contracts/cases.mjs";

refuseProduction("sql", "it writes database fixtures");

const productionRef = "vayymkzrvlepoksualku";

function developmentConnection() {
  if (process.env.NODE_ENV === "production") throw new Error("SQL contracts require development");
  const settings = [
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.DATABASE_URL,
  ];
  if (!settings.every(Boolean)) throw new Error("Set the Supabase URL and DATABASE_URL in .env.development.local");

  let api;
  let database;
  try {
    [api, database] = settings.map(value => new URL(value));
  } catch {
    throw new Error("Invalid development Supabase URL or DATABASE_URL");
  }

  const host = database.hostname.toLowerCase();
  const user = decodeURIComponent(database.username);
  if ([api.hostname, host, user].some(value => value.toLowerCase().includes(productionRef))) {
    throw new Error("SQL contracts refuse the production Supabase project");
  }

  // Hosted Supabase uses the project ref in the direct host or the pooler user.
  // Check the same fields we send to pg so URL options cannot override the target.
  const project = /^([a-z0-9]+)\.supabase\.co$/.exec(api.hostname)?.[1];
  const direct = host === `db.${project}.supabase.co`;
  const pooler = host.endsWith(".pooler.supabase.com") && user.split(".").at(-1) === project;
  if (!project || (!direct && !pooler) || !["postgres:", "postgresql:"].includes(database.protocol)) {
    throw new Error("DATABASE_URL must target the development Supabase project");
  }

  return {
    host,
    user,
    password: decodeURIComponent(database.password),
    port: Number(database.port || 5432),
    database: decodeURIComponent(database.pathname.slice(1)),
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 5_000,
    // The case's own connection, and one more for a case about two people at once.
    max: 2,
  };
}

async function runCase(pool, test) {
  const db = await pool.connect();
  let rollbackError;
  try {
    await db.query("begin");
    await db.query("set local statement_timeout = '15s'");
    await test(db, () => pool.connect());
    await db.query("set constraints all immediate");
  } finally {
    try {
      await db.query("rollback");
    } catch (error) {
      rollbackError = error;
      throw error;
    } finally {
      // Discard a connection if its transaction could not be cleared.
      db.release(rollbackError);
    }
  }
}

/**
 * `--part=2/3` runs every third case from the second: each case owns its own
 * restaurants and is rolled back, so the parts can run at the same time.
 */
function chosen() {
  const asked = process.argv.find(arg => arg.startsWith("--part="));
  if (!asked) return cases;
  const [, part, of] = /^--part=([1-9])\/([1-9])$/.exec(asked) ?? [];
  if (!part || Number(part) > Number(of)) throw new Error("--part takes n/total, e.g. --part=1/3");
  return cases.filter((_, i) => i % Number(of) === Number(part) - 1);
}

async function main() {
  process.loadEnvFile(fileURLToPath(new URL("../.env.development.local", import.meta.url)));
  const pool = new pg.Pool(developmentConnection());
  const mine = chosen();
  let failed = 0;
  try {
    for (const [name, test] of mine) {
      try {
        await runCase(pool, test);
        console.log(`ok   ${name}`);
      } catch (error) {
        failed++;
        console.error(`FAIL ${name} — ${error.code ? `[${error.code}] ` : ""}${error.message}`);
      }
    }
  } finally {
    await pool.end();
  }
  console.log(`SQL contracts: ${mine.length - failed} passed, ${failed} failed (${mine.length} cases)`);
  if (failed || mine.length === 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(`FAIL sql — ${error.message}`);
  process.exitCode = 1;
}
