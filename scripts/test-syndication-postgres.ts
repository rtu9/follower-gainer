import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const suffix=randomBytes(6).toString("hex");
const name="fg-syndication-test-"+suffix;
const database="fg_syndication_test_"+suffix;
const password=randomBytes(24).toString("hex");
const apiPassword=randomBytes(24).toString("hex");
const runnerPassword=randomBytes(24).toString("hex");
const workerPassword=randomBytes(24).toString("hex");
let started=false;

function docker(args:string[], input?:string):string {
  return execFileSync("docker",args,{encoding:"utf8",input,timeout:120000,
    stdio:[input===undefined?"ignore":"pipe","pipe","pipe"]}).trim();
}
function psql(sql:string,variables:string[]=[]):void {
  docker(["exec","-i",name,"psql","-X","-q","-v","ON_ERROR_STOP=1","-U","postgres","-d",database,...variables],sql);
}
async function main(){
  if(Number(process.versions.node.split(".")[0])<24)throw Error("node_24_required");
  docker(["version","--format","{{.Server.Version}}"]);
  // Only this isolated container is created or destroyed; no existing service is touched.
  execFileSync("docker",["run","--rm","--detach","--name",name,
    "--env","POSTGRES_PASSWORD","--env","POSTGRES_DB","--publish","127.0.0.1::5432","postgres:16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d"],
    {env:{...process.env,POSTGRES_PASSWORD:password,POSTGRES_DB:database},timeout:120000,stdio:"pipe"});
  started=true;
  let ready=false;
  for(let i=0;i<60;i++){
    try{docker(["exec",name,"pg_isready","-h","127.0.0.1","-U","postgres","-d",database]);ready=true;break;}catch{}
    await sleep(1000);
  }
  if(!ready)throw Error("postgres_test_startup_timeout");
  for(const file of ["001_publishing.sql","002_tenant_publishing.sql","003_tenant_limits.sql",
    "004_tenant_pause.sql","005_paused_recovery.sql","006_syndication.sql","007_hint_isolation.sql"])
    psql(readFileSync(new URL("../db/migrations/"+file,import.meta.url),"utf8"));
  psql("CREATE ROLE fg_test_api LOGIN PASSWORD '"+apiPassword+"'; CREATE ROLE fg_test_syndication LOGIN PASSWORD '"+runnerPassword+"'; CREATE ROLE fg_test_worker LOGIN PASSWORD '"+workerPassword+"'; CREATE ROLE fg_test_provision NOLOGIN;");
  psql(readFileSync(new URL("../db/grants.example.sql",import.meta.url),"utf8"),
    ["-v","api_role=fg_test_api","-v","worker_role=fg_test_worker","-v","provisioning_role=fg_test_provision"]);
  psql(readFileSync(new URL("../db/syndication-grants.example.sql",import.meta.url),"utf8"),
    ["-v","api_role=fg_test_api","-v","syndication_role=fg_test_syndication"]);
  const address=docker(["port",name,"5432/tcp"]);
  if(!/^127\.0\.0\.1:\d+$/.test(address))throw Error("unsafe_test_database_binding");
  const url=(role:string,secret:string)=>"postgresql://"+role+":"+secret+"@"+address+"/"+database;
  const workspace = process.argv.includes("--workspace");
  execFileSync(process.execPath,["--experimental-strip-types","--test",
    workspace ? "test/workspace-postgres.test.ts" : "test/syndication-postgres.test.ts"],{
    env:{PATH:process.env.PATH,APP_ENV:"test",FG_WORKSPACE_BROWSER_TEST:String(workspace),FG_SYNDICATION_TEST_ADMIN_URL:url("postgres",password),
      FG_SYNDICATION_TEST_API_URL:url("fg_test_api",apiPassword),FG_SYNDICATION_TEST_RUNNER_URL:url("fg_test_syndication",runnerPassword),
      FG_SYNDICATION_TEST_WORKER_URL:url("fg_test_worker",workerPassword)},
    timeout:120000,stdio:"inherit",
  });
  if (!workspace) {
    const restored = database + "_restore";
    const dump = "/tmp/follower-recovery.dump";
    docker(["exec", name, "pg_dump", "-U", "postgres", "-d", database, "--format=custom", "--file=" + dump]);
    docker(["exec", name, "createdb", "-U", "postgres", restored]);
    docker(["exec", name, "pg_restore", "-U", "postgres", "-d", restored, "--exit-on-error", dump]);
    const verified = docker(
      ["exec", "-i", name, "psql", "-X", "-qAt", "-U", "postgres", "-d", restored, "-v", "ON_ERROR_STOP=1"],
      `BEGIN;
       SELECT tenant_id AS tenant FROM fg_tenant_jobs GROUP BY tenant_id ORDER BY tenant_id LIMIT 1 \\gset
       SET ROLE fg_test_api;
       SELECT set_config('app.tenant_id', :'tenant', true) \\gset
       SELECT row_security_active('public.fg_tenant_jobs')
         AND count(*)=2 AND count(DISTINCT tenant_id)=1
         AND bool_and(tenant_id=:'tenant'::uuid)
       FROM fg_tenant_jobs;
       ROLLBACK;`,
    );
    if (verified !== "t") throw Error("restored_application_role_isolation_failed");
    console.log("PASS: restored publishing jobs and tenant isolation under the application role");
  }
}
try{await main();}catch(error){
  let diagnostic=String(error instanceof Error?error.message:error);
  for(const secret of [password,apiPassword,runnerPassword,workerPassword]){
    diagnostic=diagnostic.replaceAll(secret,"[redacted]");
  }
  console.error("Disposable PostgreSQL validation failed:",diagnostic);
  process.exitCode=1;
}finally{
  if(started){try{docker(["stop",name]);}catch{console.error("Could not stop owned test container "+name);process.exitCode=1;}}
}
