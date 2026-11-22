import pg from "pg";
import { postgresOptions } from "../src/pg-store.ts";
import { provisionTenantOwner } from "../src/tenant-provision.ts";

/**
 * Trusted operator, CLI-only. The approval flag is a safeguard, NOT proof
 * itself: independently verify organization ownership before execution.
 */
const approved=process.env.APPROVE_TENANT_BOOTSTRAP==="verified-owner-and-organization";
const url=process.env.PROVISIONING_DATABASE_URL;
const organizationId=process.env.BETTER_AUTH_ORGANIZATION_ID;
const ownerUserId=process.env.BETTER_AUTH_OWNER_USER_ID;
const label=process.env.TENANT_LABEL;
if(!approved||!url||!organizationId||!ownerUserId||!label){
  console.error("Verified ownership and a separate provisioning database role are required.");
  process.exitCode=2;
}else{
  const pool=new pg.Pool(postgresOptions(url));
  try{
    const enrolled=await provisionTenantOwner(pool,{
      organizationId,ownerUserId,label,
    });
    console.log(enrolled.created
      ?"Authorized tenant owner enrollment committed."
      :"Existing tenant owner verified; no change.");
  }catch{
    console.error("Tenant enrollment failed; inspect permissions and authenticated ownership evidence.");
    process.exitCode=1;
  }finally{await pool.end();}
}
