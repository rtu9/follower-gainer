import pg from "pg";
import { postgresOptions } from "../src/pg-store.ts";
import { parseTrendSources } from "../src/trends.ts";
import { parseSyndicationPolicies } from "../src/syndication.ts";
import { runSyndicationTick } from "../src/syndication-service.ts";

async function main() {
  if (process.env.SYNDICATION_ENABLED !== "true" || !process.env.SYNDICATION_DATABASE_URL)
    throw Error("syndication_runner_not_enabled");
  const sources = parseTrendSources(process.env.TREND_SOURCES_JSON);
  const policies = parseSyndicationPolicies(process.env.SYNDICATION_POLICIES_JSON,sources);
  const pool = new pg.Pool(postgresOptions(process.env.SYNDICATION_DATABASE_URL));
  try {
    const result = await runSyndicationTick(pool,sources,policies);
    console.info("syndication_tick",result);
  } finally { await pool.end(); }
}
main().catch(() => { console.error("syndication_tick_failed"); process.exitCode=1; });
