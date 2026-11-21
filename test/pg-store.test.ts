import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.ts";
test("production requires shared PostgreSQL instead of SQLite for live writes",()=>{
const env={
  APP_ENV:"production",PUBLISH_MODE:"live",ENABLED_PLATFORMS:"x",
  X_USER_ACCESS_TOKEN:"approved-test-token",SERVICE_API_KEY:"x".repeat(40),
};
assert.throws(()=>loadConfig(env),/DATABASE_URL/);
const configured=loadConfig({...env,DATABASE_URL:"postgresql://operator:secret@db.example.test/ledger"});
assert.equal(configured.databaseUrl,"postgresql://operator:secret@db.example.test/ledger");
});
