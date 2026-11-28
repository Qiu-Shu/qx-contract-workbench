import assert from 'node:assert/strict';
import { createServer } from 'node:http';

export const tariff={model:'deepseek-v4-flash',apiKey:'private-fixture-key-917',rateVersion:'test-v1',
  maxInputTokens:100,maxOutputTokens:10,maxRequestBytes:32_768,maxCharge:340,
  inputRate:2,cacheReadRate:1,cacheWriteRate:3,outputRate:4,timeoutMs:4000};
export function request(mode='normal'){return {model:tariff.model,stream:true,max_tokens:10,system:'synthetic-brief-marker',
  messages:[{role:'user',content:[{type:'text',text:mode}]}],tools:[{name:'read_material',description:'read synthetic material',
    input_schema:{type:'object',properties:{id:{type:'string'}}}}]};}
export async function session(app,origin,email,mail){
  const password='private-synthetic-password';
  const post=(path,payload)=>app.inject({method:'POST',url:path,headers:{origin},payload});
  const signup=await post('/api/auth/sign-up/email',{email,password,name:'测试律师'});assert.equal(signup.statusCode,200,signup.body);
  const link=new URL(mail.at(-1).url);assert.equal((await app.inject(link.pathname+link.search)).statusCode,302);
  const login=await post('/api/auth/sign-in/email',{email,password});assert.equal(login.statusCode,200);
  return {user:login.json().user.id,cookie:login.cookies.map(c=>c.name+'='+c.value).join('; ')};
}
export function upstream(){
  let count=0;const incoming=[],gates=new Map();
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const part of req)chunks.push(part);
    const body=JSON.parse(Buffer.concat(chunks).toString()),first=body.messages[0].content;
    const history=JSON.stringify(body.messages);
    const skill=history.includes('qx-desktop-platform-skill');
    const returned=skill && body.messages.flatMap(m=>Array.isArray(m.content)?m.content:[])
      .find(b=>b.type==='tool_result' && b.tool_use_id==='qx-stage-skill');
    const mode=skill?(returned?'desktop-finish':'desktop-skill'):
      history.includes('qx-desktop-platform-finish')?'desktop-finish':(typeof first==='string'?first:first[0]?.text);
    count++;incoming.push({headers:req.headers,url:req.url,...(skill&&{skillReceipt:returned?(returned.is_error?'error':'success'):'requested'}),
      ...(mode==='accepted-no-response'&&{acceptedBeforeHeaders:true})});
    if(mode==='accepted-no-response'){req.socket.destroy();return;}
    if(mode==='reject'){res.writeHead(429);res.end('ignored-provider-secret');return;}
    if(mode==='500'){res.writeHead(500);res.end('ignored-provider-secret');return;}
    res.writeHead(200,{'content-type':'text/event-stream','request-id':'mock-trace-id'});
    const newline=mode==='cr-stream'?'\r':'\r\n';
    const send=e=>res.write('event: '+e.type+newline+'data: '+JSON.stringify(e)+newline+newline);
    send({type:'message_start',message:{id:'mock-message',model:tariff.model,usage:{
      input_tokens:mode==='maximum'?0:3,cache_read_input_tokens:mode==='maximum'?0:2,
      cache_creation_input_tokens:mode==='maximum'?100:1,output_tokens:0}}});
    if(mode==='timeout')return;
    if(gates.has(mode)){gates.get(mode).arrived.resolve();await gates.get(mode).allow.promise;}
    if(mode==='desktop-finish'){
      send({type:'content_block_start',index:0,content_block:{type:'text',text:''}});
      send({type:'content_block_delta',index:0,delta:{type:'text_delta',text:'平台合同合成核对完成'}});
      send({type:'content_block_stop',index:0});
      send({type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:2}});
      send({type:'message_stop'});res.end();return;
    }
    send({type:'content_block_start',index:0,content_block:{type:'tool_use',id:skill?'qx-stage-skill':'mock-call',
      name:skill?'skill':'read_material',input:{}}});
    send({type:'content_block_delta',index:0,delta:{type:'input_json_delta',
      partial_json:JSON.stringify(skill?{name:'qx-contract-review'}:{id:'DOC-1'})}});
    send({type:'content_block_stop',index:0});
    if(mode==='truncated'){res.end();return;}
    send({type:'message_delta',delta:{stop_reason:'tool_use'},usage:mode==='no-usage'?{}:{
      output_tokens:mode==='maximum'?10:mode==='over-cap'?11:2}});
    send({type:'message_stop'});res.end();
  });
  return {server,incoming,get count(){return count;},block(mode){const gate={arrived:Promise.withResolvers(),allow:Promise.withResolvers()};gates.set(mode,gate);return gate;}};
}

