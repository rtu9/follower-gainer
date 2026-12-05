import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
import { postgresOptions } from "../src/postgres-options.ts";
test("production requires shared PostgreSQL instead of SQLite for live writes",()=>{
const env={
  APP_ENV:"production",PUBLISH_MODE:"live",ENABLED_PLATFORMS:"x",
  X_USER_ACCESS_TOKEN:"approved-test-token",SERVICE_API_KEY:"x".repeat(40),
};
assert.throws(()=>loadConfig(env),/DATABASE_URL/);
const configured=loadConfig({...env,DATABASE_URL:"postgresql://operator:secret@db.example.test/ledger"});
assert.equal(configured.databaseUrl,"postgresql://operator:secret@db.example.test/ledger");
});

test("the runtime database URL cannot override the configured authority or session policy", () => {
  const base = "postgresql://operator:secret@db.example.test/ledger";
  assert.deepEqual(postgresOptions(base + "?sslmode=require", true).ssl, { rejectUnauthorized: true });
  for (const query of ["host=127.0.0.1", "user=postgres", "options=-crole%3Dpostgres",
    "sslmode=require&sslmode=disable"]) {
    assert.throws(() => postgresOptions(base + "?" + query, true),
      /unsupported_postgres_connection_parameter/);
  }
});
