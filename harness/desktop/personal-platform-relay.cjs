const http = require('node:http');
const {randomBytes} = require('node:crypto');
const {Readable} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {cloudOrigin} = require('./personal-auth.cjs');

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// The desktop owns the session cookie. The Harness receives a short-lived
// capability for exactly one profile, model and loopback listener.
async function startPlatformRelay({origin,model,authorize,request=fetch,maxBytes=8*1024*1024}) {
  if(origin)cloudOrigin(origin);
  const token=randomBytes(32).toString('hex');
  const server=http.createServer({maxHeaderSize:8192});
  const stopped=new AbortController();
  server.on('request',async (incoming,out)=>{
    const fail=(status)=>{if(!out.headersSent&&!out.destroyed)out.writeHead(status).end();else out.destroy();};
    if(incoming.headers.origin || incoming.headers.authorization!=='Bearer '+token ||
        incoming.headers.host!=='127.0.0.1:'+server.address()?.port){fail(403);return;}
    const post=incoming.method==='POST' && incoming.url==='/v1/messages';
    const prefix='/api/model-requests/';
    const lookup=incoming.method==='GET' && incoming.url.startsWith(prefix) && uuid.test(incoming.url.slice(prefix.length));
    if(!post&&!lookup){fail(404);return;}
    if(!origin){fail(503);return;}
    const id=incoming.headers['idempotency-key'];
    if(post && (!uuid.test(id??'') || incoming.headers['content-type']?.split(';')[0]!=='application/json')){fail(400);return;}
    const client=new AbortController();
    out.once('close',()=>{if(!out.writableFinished)client.abort();});
    const signal=AbortSignal.any([stopped.signal,client.signal,AbortSignal.timeout(600000)]);
    try{
      let body;
      if(post){
        const chunks=[];let size=0;
        for await(const chunk of incoming){
          size+=chunk.length;
          if(size>maxBytes){fail(413);return;}
          chunks.push(chunk);
        }
        body=Buffer.concat(chunks);
        let parsed;
        try{parsed=JSON.parse(body);}catch{fail(400);return;}
        if(parsed?.model!==model || parsed.stream!==true){fail(400);return;}
      }
      const cookie=await authorize({billable:post});
      if(!cookie){fail(403);return;}
      const headers={cookie,origin};
      if(post)Object.assign(headers,{'content-type':'application/json','anthropic-version':'2023-06-01','idempotency-key':id});
      const upstream=await request(origin+incoming.url,{method:incoming.method,headers,body,signal,redirect:'error'});
      if(lookup && upstream.status===404){
        const missing=await upstream.json();
        if(missing?.code!=='UNKNOWN_REQUEST'){fail(502);return;}
        out.writeHead(404,{'content-type':'application/json','cache-control':'no-store'}).end('{"code":"UNKNOWN_REQUEST"}');
        return;
      }
      // Only relay successful model events and reconciliation data. Upstream
      // error bodies/headers can contain sensitive provider diagnostics.
      if(!upstream.ok){await upstream.body?.cancel();fail(upstream.status);return;}
      const type=(upstream.headers.get('content-type')||'').split(';')[0];
      if(!upstream.body || type!==(post?'text/event-stream':'application/json')){
        await upstream.body?.cancel();fail(502);return;
      }
      out.writeHead(200,{'content-type':type,'cache-control':'no-store'});
      await pipeline(Readable.fromWeb(upstream.body),out,{signal});
    }catch{fail(503);}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  let closing;
  return {
    env:{QX_PLATFORM_RELAY_URL:'http://127.0.0.1:'+server.address().port,QX_PLATFORM_RELAY_TOKEN:token,QX_PLATFORM_MODEL:model},
    close(){
      if(!closing){
        stopped.abort();
        closing=new Promise(resolve=>server.close(resolve));
        server.closeAllConnections();
      }
      return closing;
    },
  };
}
module.exports={startPlatformRelay};
