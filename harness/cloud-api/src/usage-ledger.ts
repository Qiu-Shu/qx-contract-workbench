import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { GatewayError, price, uuid, type Tariff, type Usage } from './platform-policy.ts';

type Action = 'settled'|'released'|'reconciliation_required';
type Status = 'dispatching'|Action;
type Row = {request_id:string;status:Status;reserved:string;charged:string|null};
function view(r:Row) {return {requestId:r.request_id,status:r.status,reserved:r.reserved,charged:r.charged};}
async function transaction<T>(db:Pool, work:(client:PoolClient)=>Promise<T>):Promise<T> {
  const c=await db.connect();
  try {await c.query('BEGIN');const result=await work(c);await c.query('COMMIT');return result;}
  catch(error){await c.query('ROLLBACK');throw error;} finally{c.release();}
}
async function actor(c:PoolClient,id:string) {
  const u=await c.query('SELECT "accountStatus" FROM "user" WHERE id=$1 FOR UPDATE',[id]);
  if(u.rows[0]?.accountStatus!=='active')throw new GatewayError(403,'ACCOUNT_UNAVAILABLE');
}
export async function summary(db:Pool,id:string) {
  const r=await db.query(`SELECT w.balance,w.held AS reserved,w.balance-w.held AS available FROM platform_wallet w
    JOIN "user" u ON u.id=w.user_id WHERE u.id=$1 AND u."accountStatus"='active'`,[id]);
  return r.rows[0]?{...r.rows[0],unit:'microcredit'}:null;
}
export async function status(db:Pool,id:string,key:string) {
  const r=await db.query(`SELECT r.* FROM platform_request r JOIN platform_wallet w ON w.id=r.wallet_id
    JOIN "user" u ON u.id=w.user_id WHERE u.id=$1 AND u."accountStatus"='active' AND r.request_id=$2`,[id,key]);
  return r.rowCount?view(r.rows[0]):null;
}
export async function expireUnfinished(db:Pool) {
  // Deadline includes the hard upstream timeout and a grace period, also across multiple workers.
  await db.query(`UPDATE platform_request SET status='reconciliation_required',reason='dispatch_deadline',updated_at=now()
    WHERE status='dispatching' AND deadline<clock_timestamp()`);
}
export async function recordProviderId(db:Pool,wallet:string,key:string,providerId:string){
  await db.query(`UPDATE platform_request SET provider_id=$3 WHERE wallet_id=$1 AND request_id=$2 AND provider_id IS NULL`,
    [wallet,key,providerId]);
}
export async function admit(db:Pool,user:string,key:string,digest:string,model:string,version:string,tariff:Tariff,hold:number,timeout:number) {
  return transaction(db,async c=>{
    await actor(c,user);
    const w=(await c.query('SELECT * FROM platform_wallet WHERE user_id=$1 FOR UPDATE',[user])).rows[0];
    if(!w)throw new GatewayError(403,'PLATFORM_NOT_ENTITLED');
    const old=(await c.query('SELECT * FROM platform_request WHERE wallet_id=$1 AND request_id=$2',[w.id,key])).rows[0];
    if(old){
      if(old.digest!==digest)throw new GatewayError(409,'IDEMPOTENCY_CONFLICT');
      return {wallet:w.id as string,existing:view(old)};
    }
    if(BigInt(w.balance)-BigInt(w.held)<BigInt(hold))throw new GatewayError(402,'INSUFFICIENT_CREDIT');
    await c.query(`INSERT INTO platform_request(wallet_id,request_id,digest,model,rate_version,tariff,reserved,status,deadline)
      VALUES($1,$2,$3,$4,$5,$6,$7,'dispatching',clock_timestamp()+$8::bigint*interval '1 millisecond')`,
      [w.id,key,digest,model,version,tariff,hold,timeout+30000]);
    await c.query('UPDATE platform_wallet SET held=held+$2 WHERE id=$1',[w.id,hold]);
    await c.query(`INSERT INTO platform_ledger(wallet_id,operation,kind,request_id,balance_delta,held_delta,actor,reason)
      VALUES($1,$2,'hold',$2,0,$3,'gateway','admitted')`,[w.id,key,hold]);
    return {wallet:w.id as string,existing:null};
  });
}
export async function finish(db:Pool,wallet:string,key:string,action:Action,reason:string,usage?:Usage,providerId?:string,
  admin?:{actor:string;operation:string}) {
  return transaction(db,async c=>{
    await c.query('SELECT id FROM platform_wallet WHERE id=$1 FOR UPDATE',[wallet]);
    const r=(await c.query('SELECT * FROM platform_request WHERE wallet_id=$1 AND request_id=$2 FOR UPDATE',[wallet,key])).rows[0];
    if(!r)throw new GatewayError(404,'UNKNOWN_REQUEST');
    const op=admin?.operation||key;
    if(admin){
      const prior=(await c.query("SELECT * FROM platform_ledger WHERE operation=$1 AND kind IN ('grant','adjust','reconcile')",[op])).rows[0];
      if(prior){
        const expected=usage?price(r.tariff,usage):0;
        if(prior.wallet_id!==wallet || prior.request_id!==key || prior.actor!==admin.actor || prior.reason!==reason ||
          prior.kind!=='reconcile' || r.status!==action || BigInt(prior.balance_delta)!==-BigInt(expected) ||
          (usage && Object.entries(usage).some(([k,v])=>r.usage?.[k]!==v)))throw new GatewayError(409,'ADMIN_OPERATION_CONFLICT');
        return view(r);
      }
      if(r.status!=='reconciliation_required')throw new GatewayError(409,'REQUEST_NOT_AWAITING_REVIEW');
    }else if(r.status==='settled'||r.status==='released')return view(r);
    if(action==='reconciliation_required'){
      if(r.status==='dispatching')await c.query(`UPDATE platform_request SET status=$3,reason=$4,provider_id=COALESCE($5,provider_id),
        updated_at=now() WHERE wallet_id=$1 AND request_id=$2`,[wallet,key,action,reason,providerId||null]);
      return view({...r,status:action});
    }
    const charged=action==='settled' && usage?price(r.tariff,usage):0;
    if((action==='settled'&&!usage)||BigInt(charged)>BigInt(r.reserved))throw new GatewayError(409,'USAGE_OUTSIDE_TARIFF');
    await c.query('UPDATE platform_wallet SET held=held-$2,balance=balance-$3 WHERE id=$1',[wallet,r.reserved,charged]);
    await c.query(`INSERT INTO platform_ledger(wallet_id,operation,kind,request_id,balance_delta,held_delta,actor,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[wallet,op,admin?'reconcile':action==='settled'?'settle':'release',key,-charged,
      -BigInt(r.reserved),admin?.actor||'gateway',reason]);
    const updated=await c.query(`UPDATE platform_request SET status=$3,charged=$4,usage=$5,reason=$6,provider_id=COALESCE($7,provider_id),
      updated_at=now() WHERE wallet_id=$1 AND request_id=$2 RETURNING *`,[wallet,key,action,charged,usage||null,reason,providerId||null]);
    return view(updated.rows[0]);
  });
}
export function validOperator(actor:string,reason:string){
  if(typeof actor!=='string'||typeof reason!=='string'||!/^[A-Za-z0-9_.@-]{1,80}$/.test(actor)||
    !/^[a-z][a-z0-9_-]{1,47}$/.test(reason))throw new GatewayError(400,'OPERATOR_AND_REASON_CODE_REQUIRED');
}
export async function grant(db:Pool,user:string,amount:number,operation:string,by:string,why:string,kind:'grant'|'adjust'='grant'){
  const op=uuid(operation);validOperator(by,why);
  if(!Number.isSafeInteger(amount)||amount===0||(kind==='grant'&&amount<0))throw new GatewayError(400,'INVALID_AMOUNT');
  return transaction(db,async c=>{
    await actor(c,user);
    await c.query('INSERT INTO platform_wallet(id,user_id) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING',[randomUUID(),user]);
    const w=(await c.query('SELECT * FROM platform_wallet WHERE user_id=$1 FOR UPDATE',[user])).rows[0];
    const old=(await c.query("SELECT * FROM platform_ledger WHERE operation=$1 AND kind IN ('grant','adjust','reconcile')",[op])).rows[0];
    if(old){
      if(old.kind!==kind||old.wallet_id!==w.id||BigInt(old.balance_delta)!==BigInt(amount)||old.actor!==by||old.reason!==why)
        throw new GatewayError(409,'ADMIN_OPERATION_CONFLICT');
      return;
    }
    await c.query(`INSERT INTO platform_ledger(wallet_id,operation,kind,balance_delta,held_delta,actor,reason)
      VALUES($1,$2,$6,$3,0,$4,$5)`,[w.id,op,amount,by,why,kind]);
    if(BigInt(w.balance)+BigInt(amount)<BigInt(w.held))throw new GatewayError(409,'ADJUSTMENT_EXCEEDS_AVAILABLE');
    await c.query('UPDATE platform_wallet SET balance=balance+$2 WHERE id=$1',[w.id,amount]);
  });
}

