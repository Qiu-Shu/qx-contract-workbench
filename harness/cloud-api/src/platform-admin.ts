import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { openPool } from './db.ts';
import { closeAccount } from './account.ts';
import { expireUnfinished, finish, grant, validOperator } from './usage-ledger.ts';
import { GatewayError, price, uuid, type Usage } from './platform-policy.ts';

async function pendingPage(db:Pool,cursor?:string){
  let after:[string|null,string|null,string|null]=[null,null,null];
  if(cursor!==undefined){
    try{
      if(!/^[A-Za-z0-9_-]{1,240}$/.test(cursor))throw Error();
      const parts=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8'));
      if(!Array.isArray(parts)||parts.length!==3||typeof parts[0]!=='string'||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parts[0])||!Number.isFinite(Date.parse(parts[0])))throw Error();
      after=[parts[0],uuid(parts[1]),uuid(parts[2])];
    }catch{throw new GatewayError(400,'INVALID_PENDING_CURSOR');}
  }
  await expireUnfinished(db);
  const {rows}=await db.query(`SELECT w.user_id,r.wallet_id,r.request_id,r.reason,r.reserved,r.provider_id,r.rate_version,
    to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at
    FROM platform_request r JOIN platform_wallet w ON w.id=r.wallet_id
    WHERE r.status='reconciliation_required' AND ($1::timestamptz IS NULL OR
    (r.updated_at,r.wallet_id,r.request_id)>($1::timestamptz,$2::uuid,$3::uuid))
    ORDER BY r.updated_at,r.wallet_id,r.request_id LIMIT 101`,after);
  const last=rows[99];
  const nextCursor=rows.length>100?Buffer.from(JSON.stringify([last.updated_at,last.wallet_id,last.request_id])).toString('base64url'):null;
  return {items:rows.slice(0,100).map(({wallet_id,...item})=>item),nextCursor};
}

export async function verifyLedger(db:Pool){
  const c=await db.connect();
  try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const wallets=await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE
      w.balance<>l.balance OR w.held<>l.held OR w.held<>q.held)::int AS invalid
      FROM platform_wallet w
      CROSS JOIN LATERAL (SELECT coalesce(sum(balance_delta),0) balance,coalesce(sum(held_delta),0) held FROM platform_ledger WHERE wallet_id=w.id) l
      CROSS JOIN LATERAL (SELECT coalesce(sum(reserved),0) held FROM platform_request WHERE wallet_id=w.id AND charged IS NULL) q`);
    const requests=await c.query(`SELECT count(*)::int AS total,count(*) FILTER(WHERE l.holds<>1 OR l.reserved<>r.reserved OR
      l.finals<>CASE WHEN r.charged IS NULL THEN 0 ELSE 1 END OR
      (r.charged IS NOT NULL AND (l.charged<>r.charged OR l.returned<>r.reserved)))::int AS invalid
      FROM platform_request r CROSS JOIN LATERAL (SELECT count(*) FILTER(WHERE kind='hold') holds,
        coalesce(sum(held_delta) FILTER(WHERE kind='hold'),0) reserved,count(*) FILTER(WHERE kind<>'hold') finals,
        -coalesce(sum(balance_delta),0) charged,-coalesce(sum(held_delta) FILTER(WHERE kind<>'hold'),0) returned
        FROM platform_ledger WHERE wallet_id=r.wallet_id AND request_id=r.request_id) l`);
    const usage=await c.query("SELECT tariff,usage,charged FROM platform_request WHERE status='settled'");
    if(wallets.rows[0].invalid||requests.rows[0].invalid||
      usage.rows.some(r=>!r.usage||BigInt(price(r.tariff,r.usage))!==BigInt(r.charged)))throw new GatewayError(409,'LEDGER_MISMATCH');
    await c.query('COMMIT');
    return {verified:true,wallets:wallets.rows[0].total,requests:requests.rows[0].total};
  }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}

export async function administer(db:Pool,args:string[]) {
  const [action,user,op,operator,reason,...rest]=args;
  if(action==='verify'&&args.length===1)return verifyLedger(db);
  if(action==='pending'&&args.length<=2)return pendingPage(db,args[1]);
  if(!user||user.length>200)throw new GatewayError(400,'USER_REQUIRED');
  uuid(op);validOperator(operator,reason);
  if((action==='grant'||action==='adjust')&&rest.length===1&&/^-?\d+$/.test(rest[0])){
    await grant(db,user,Number(rest[0]),op,operator,reason,action);
  }else if((action==='disable'||action==='purge-request')&&!rest.length){
    await closeAccount(db,user,action,{op:uuid(op),operator,reason,subject:createHash('sha256').update(user).digest('hex')});
  }else if((action==='release'&&rest.length===1)||(action==='settle'&&rest.length===5)){
    const [key,...tokens]=rest;
    if(!tokens.every(v=>/^\d+$/.test(v)))throw new GatewayError(400,'TRUSTED_COUNTS_REQUIRED');
    const wallet=(await db.query('SELECT id FROM platform_wallet WHERE user_id=$1',[user])).rows[0];
    if(!wallet)throw new GatewayError(404,'WALLET_NOT_FOUND');
    await expireUnfinished(db);
    const usage:Usage|undefined=action==='settle'?{input:Number(tokens[0]),output:Number(tokens[1]),
      cacheRead:Number(tokens[2]),cacheWrite:Number(tokens[3])}:undefined;
    return finish(db,wallet.id,uuid(key),action==='settle'?'settled':'released',reason,usage,undefined,{actor:operator,operation:uuid(op)});
  }else throw new GatewayError(400,'INVALID_ADMIN_ARGUMENTS');
  return {ok:true};
}
if(import.meta.main){
  const db=openPool('ACCOUNT_ADMIN_DATABASE_URL');
  try{console.log(JSON.stringify(await administer(db,process.argv.slice(2))));}
  catch(e){console.error(e instanceof GatewayError?e.code:'ADMIN_OPERATION_FAILED');process.exitCode=1;}
  finally{await db.end();}
}

