import pg from "pg";
import { postgresOptions } from "../src/pg-store.ts";
import { changeTenantMember } from "../src/tenant-provision.ts";

const approved=process.env.APPROVE_MEMBER_CHANGE==="verified-organization-membership";
const url=process.env.PROVISIONING_DATABASE_URL;
const organizationId=process.env.BETTER_AUTH_ORGANIZATION_ID;
const authUserId=process.env.BETTER_AUTH_MEMBER_USER_ID;
const action=process.env.MEMBER_ACTION;
if(!approved||!url||!organizationId||!authUserId||
   !["grant","revoke"].includes(action||"")){
  console.error("Verified organization membership and separate provisioning credentials required.");
  process.exitCode=2;
}else{
  const pool=new pg.Pool(postgresOptions(url));
  try{
    const outcome=await changeTenantMember(pool,{
      organizationId,authUserId,action:action as "grant"|"revoke",
      ...(action==="grant"?{role:process.env.MEMBER_ROLE as
        "admin"|"editor"|"viewer"}:{}),
    });
    console.log(outcome.changed?"Authorized member change committed.":"No membership change.");
  }catch{
    console.error("Member change failed; check verified membership and role.");
    process.exitCode=1;
  }finally{await pool.end();}
}
