const {statSync}=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');

function databasePath(home) {
  if(typeof home!=='string'||!path.isAbsolute(home))throw Error('缺少当前资料区的 Harness 目录。');
  return path.join(home,'personal-platform-calls.sqlite');
}

// Commit this marker before handing a request to the adapter. It survives a restored cloud database.
function claimPlatformCall(home,requestId,sessionId) {
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestId)||typeof sessionId!=='string'||!sessionId)
    throw Error('平台请求缺少稳定的请求编号或会话编号。');
  const db=new DatabaseSync(databasePath(home));
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS platform_calls (requestId TEXT PRIMARY KEY NOT NULL, sessionId TEXT NOT NULL, createdAt TEXT NOT NULL)');
    const insert=db.prepare('INSERT INTO platform_calls (requestId,sessionId,createdAt) VALUES (?,?,?) ON CONFLICT(requestId) DO NOTHING');
    return insert.run(requestId,sessionId,new Date().toISOString()).changes===1;
  }finally{db.close();}
}

function listPlatformCalls(home,limit=20) {
  if(!Number.isSafeInteger(limit)||limit<0||limit>20)throw RangeError('最近请求数量须在 0 至 20 之间。');
  const file=databasePath(home);
  if(!statSync(file,{throwIfNoEntry:false}))return [];
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    db.exec('PRAGMA busy_timeout=3000');
    return db.prepare('SELECT requestId,sessionId,createdAt FROM platform_calls ORDER BY rowid DESC LIMIT ?').all(limit);
  }finally{db.close();}
}

module.exports={claimPlatformCall,listPlatformCalls};
