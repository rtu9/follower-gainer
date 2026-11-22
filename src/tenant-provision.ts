import { randomUUID } from "node:crypto";
import type { TenantPool } from "./tenant-publishing.ts";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * Trusted operator-only organization enrollment. Before calling, verify the
 * Better Auth organization and user IDs using the identity administration
 * service. This function NEVER accepts a signup request from a browser.
 */
export async function provisionTenantOwner(
  pool:TenantPool,
  data:{organizationId:string;ownerUserId:string;label:string},
):Promise<{tenantId:string;created:boolean}> {
  const {organizationId,ownerUserId,label}=data;
  if(typeof organizationId!=="string" ||
     !/^[A-Za-z0-9_:-]{1,512}$/.test(organizationId) ||
     typeof ownerUserId!=="string" ||
     ownerUserId.trim()!==ownerUserId ||
     ownerUserId.length<1||ownerUserId.length>512 ||
     typeof label!=="string"||label.trim()!==label ||
     label.length<1||label.length>200)
    throw Error("invalid_tenant_enrollment");
  const client=await pool.connect();let open=false;
  try{
    await client.query("BEGIN");open=true;
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      ["fg-org-enroll:"+organizationId],
    );
    const existing=await client.query(
      "SELECT tenant_id FROM fg_auth_organizations WHERE auth_org_id=$1",
      [organizationId],
    );
    const wasPresent=Boolean(existing.rows[0]);
    const tenantId=existing.rows[0]?.tenant_id as string|undefined || randomUUID();
    if(!UUID.test(tenantId))throw Error("invalid_existing_tenant");
    await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
    await client.query(
      `INSERT INTO fg_tenants(id,label) VALUES($1,$2)
       ON CONFLICT(id) DO NOTHING`,[tenantId,label],
    );
    await client.query(
      `INSERT INTO fg_auth_organizations(auth_org_id,tenant_id)
       VALUES($1,$2) ON CONFLICT(auth_org_id) DO NOTHING`,
      [organizationId,tenantId],
    );
    const mapping=await client.query(
      "SELECT tenant_id FROM fg_auth_organizations WHERE auth_org_id=$1",
      [organizationId],
    );
    if(mapping.rows[0]?.tenant_id!==tenantId)
      throw Error("tenant_mapping_conflict");
    const owners=await client.query(
      `SELECT auth_user_id FROM fg_members
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND role='owner'`,
    );
    if(owners.rows.some(row=>row.auth_user_id!==ownerUserId))
      throw Error("tenant_owner_conflict");
    const insert=await client.query(
      `INSERT INTO fg_members(tenant_id,auth_user_id,role)
       VALUES(current_setting('app.tenant_id')::uuid,$1,'owner')
       ON CONFLICT(tenant_id,auth_user_id) DO NOTHING
       RETURNING auth_user_id`,[ownerUserId],
    );
    const role=await client.query(
      `SELECT role FROM fg_members
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND auth_user_id=$1`,[ownerUserId],
    );
    if(role.rows[0]?.role!=="owner")throw Error("tenant_existing_role_conflict");
    const created=!wasPresent||insert.rows.length>0;
    if(created){
      await client.query(
        `INSERT INTO fg_tenant_audit
         (tenant_id,actor_user_id,action)
         VALUES(current_setting('app.tenant_id')::uuid,$1,'tenant.owner_enrolled')`,
        [ownerUserId],
      );
    }
    await client.query("COMMIT");open=false;
    return {tenantId,created};
  }catch(error){
    if(open){try{await client.query("ROLLBACK");}catch{}}
    throw error;
  }finally{client.release();}
}

export type MemberChange={
  organizationId:string;authUserId:string;
  action:"grant"|"revoke";role?:"admin"|"editor"|"viewer";
};
/** Operator-only membership management. Membership MUST be verified using
 * the trusted Better Auth organization administration service before use.
 * Owner changes require an independent, audited transfer process. */
export async function changeTenantMember(
  pool:TenantPool,input:MemberChange,
):Promise<{changed:boolean}>{
  const {organizationId,authUserId,action,role}=input;
  if(!/^[A-Za-z0-9_:-]{1,512}$/.test(organizationId) ||
     typeof authUserId!=="string" ||
     authUserId.length<1||authUserId.length>512 ||
     authUserId.trim()!==authUserId ||
     !["grant","revoke"].includes(action) ||
     (action==="grant"&&!["admin","editor","viewer"].includes(role||"")))
    throw Error("invalid_member_change");
  const c=await pool.connect();let open=false;
  try{
    await c.query("BEGIN");open=true;
    const mapping=await c.query(
      "SELECT tenant_id FROM fg_auth_organizations WHERE auth_org_id=$1",
      [organizationId],
    );
    const tenantId=mapping.rows[0]?.tenant_id;
    if(typeof tenantId!=="string"||!UUID.test(tenantId))
      throw Error("tenant_not_provisioned");
    await c.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);
    await c.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      ["fg-members:"+tenantId],
    );
    const current=await c.query(
      `SELECT role FROM fg_members
       WHERE tenant_id=current_setting('app.tenant_id')::uuid
         AND auth_user_id=$1 FOR UPDATE`,[authUserId],
    );
    if(current.rows[0]?.role==="owner")throw Error("tenant_owner_protected");
    const r=action==="grant"
      ?await c.query(
        `INSERT INTO fg_members(tenant_id,auth_user_id,role)
         VALUES(current_setting('app.tenant_id')::uuid,$1,$2)
         ON CONFLICT(tenant_id,auth_user_id)
         DO UPDATE SET role=EXCLUDED.role WHERE fg_members.role<>'owner'
         RETURNING auth_user_id`,[authUserId,role],
      )
      :await c.query(
        `DELETE FROM fg_members
         WHERE tenant_id=current_setting('app.tenant_id')::uuid
           AND auth_user_id=$1 AND role<>'owner' RETURNING auth_user_id`,
        [authUserId],
      );
    const changed=r.rows.length===1;
    if(changed){
      await c.query(
        `INSERT INTO fg_tenant_audit(tenant_id,actor_user_id,action,metadata)
         VALUES(current_setting('app.tenant_id')::uuid,NULL,$1,
           jsonb_build_object('member',$2,'role',$3))`,
        [action==="grant"?"member.granted":"member.revoked",
         authUserId,action==="grant"?role:null],
      );
    }
    await c.query("COMMIT");open=false;
    return {changed};
  }catch(error){
    if(open){try{await c.query("ROLLBACK");}catch{}}
    throw error;
  }finally{c.release();}
}
