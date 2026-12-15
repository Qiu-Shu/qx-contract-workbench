import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {bridge,scopeOf,Context} from './dependencies.mjs';
import {createLazyConnection} from './runtime.mjs';
import {registerLawRoutes} from './law-routes.mjs';
import {CONTENT_SESSION,CONTENT_PROJECT,publicLawTools} from '../../desktop/integration/content-knowledge-scope.mjs';
import {createComponentManager,registerComponentRoutes} from './component-state.mjs';
export const name='qx-lazy-mcp';
export const inject=['tools'];
export const Config=bridge.Config;
const owners=new WeakMap();
const wordWriters=new Set(['write_word_draft','write_review_word','render_custom_word_template']);
const caseId=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)?value:null;
export async function callTemplateForSession(name,args,exec,call,binding,exportProof){
  const before=await binding();
  const owner=caseId(before?.project);
  const saved=name==='write_contract_opinion'&&args.note_id;
  if(saved&&!owner)throw Error('请先回到当前案件核对意见。');
  const proof=saved&&await exportProof?.({case_id:owner,note_ids:[args.note_id],audience:'internal'});
  const result=await call(name,args,exec,owner?{qxProject:owner,...(exec.qxDraftOriginDate&&{qxDraftOriginDate:exec.qxDraftOriginDate}),
    ...(proof&&{qxExportEvidence:proof}),
    ...(name==='generate_document_from_template'&&exec.qxFieldRecord&&{qxFieldRecord:exec.qxFieldRecord})}:undefined);
  exec.signal?.throwIfAborted();
  const after=await binding();
  if(before?.project!==after?.project||before?.revision!==after?.revision)throw Error('操作期间案件归属已变化，请回到原案件核对结果。');
  if(result.isError)return result;
  let payload=result.structuredContent;
  if(!payload&&result.content?.length===1&&result.content[0]?.type==='text'){
    try{payload=JSON.parse(result.content[0].text);}catch{/* A bound output without a receipt is rejected below. */}
  }
  if(name==='generate_document_from_template'&&owner&&payload?.delivery?.case_id!==owner)
    throw Error('未取得当前案件的文书交付回执，请回读本案记录。');
  if(owner&&wordWriters.has(name)&&payload?.status!=='not_written'&&
      (payload?.case_id!==owner||!payload.relative_path?.startsWith('drafts/'+owner+'/')))
    throw Error('未取得当前案件的文稿路径，请核对归属。');
  if(saved&&(payload?.case_id!==owner||payload.note_versions?.length!==1||
    payload.note_versions[0]?.id!==args.note_id||payload.note_versions[0]?.sha256!==args.content_sha256))
    throw Error('未能核对当前案件的意见版本，请回读本案记录。');
  if(name!=='list_document_templates')return result;
  if(!Array.isArray(payload?.templates))throw Error('文种目录未能读回，请重试。');
  const value=Object.assign({current_case_id:null},payload,{current_case_id:owner});
  return {...result,...(result.structuredContent&&{structuredContent:value}),content:[{type:'text',text:JSON.stringify(value)}]};
}
export function publicToolName(server,raw){
  const joined=`mcp__${server}__${raw}`,normalized=joined.replace(/[^A-Za-z0-9_-]/g,'_');
  if(normalized===joined&&normalized.length<=64)return normalized;
  return normalized.slice(0,51)+'_'+createHash('sha256').update(server+'\0'+raw).digest('hex').slice(0,12);
}
function modelInputSchema(tool){
  // Keep the catalog intact for the runtime handshake. Pydantic repeats names as display titles.
  const schema=structuredClone(tool.inputSchema);
  if(schema.title===tool.name+'Arguments')delete schema.title;
  for(const [name,field] of Object.entries(schema.properties||{})){
    if(typeof field?.title==='string'&&field.title.toLowerCase()===name.replaceAll('_',' ').toLowerCase())delete field.title;
  }
  return schema;
}
export async function apply(ctx,config){
  if(config.transport!=='stdio'||!/^[A-Za-z0-9_-]{1,32}$/.test(config.serverName))throw Error('按需启动仅适用于已登记的本机工具。');
  const catalog=JSON.parse(await readFile(new URL(`./catalogs/${config.serverName}.json`,import.meta.url),'utf8'));
  if(catalog.serverName!==config.serverName||!Array.isArray(catalog.tools)||!catalog.tools.length)throw Error('本机工具目录无效。');
  const component=config.serverName==='windows'?createComponentManager({config}):null;
  const runtimeConfig=config.serverName==='qx_knowledge'?{...config,env:{...config.env,QX_KB_LEGACY_DB:
    resolve(process.env.QX_INSTALL_DATA||process.env.DSH_HOME||process.cwd(),'.local','layered-knowledge.sqlite')}}:config;
  const connection=createLazyConnection({config:runtimeConfig,catalog,...(component?{prepare:(_config,options)=>component.prepare(options)}:{})});
  if(component){
    ctx.inject(['connection'],inner=>registerComponentRoutes(inner,component));
    ctx.effect(()=>()=>component.dispose(),'qx-lazy-mcp.component');
  }
  const server=config.serverName;
  if(server==='qx_knowledge')ctx.inject(['connection'],inner=>registerLawRoutes(inner,connection,config));
  ctx.effect(()=>{
    const owner=scopeOf(ctx)??ctx[Context.root];
    let names=owners.get(owner);if(!names){names=new Set();owners.set(owner,names)}
    if(names.has(server))throw Error('本机工具名称重复。');names.add(server);
    return()=>names.delete(server);
  },'qx-lazy-mcp.namespace');
  ctx.effect(()=>()=>connection.dispose(),'qx-lazy-mcp.connection');
  ctx.on('internal/plugin',fiber=>{if(fiber===ctx.fiber&&fiber.uid===null)return connection.dispose();},{global:true});
  ctx.effect(()=>{
    const registrations=[];
    try{for(const tool of catalog.tools){
    registrations.push(ctx.tools.register(bridge.createMcpToolDefinition(ctx,{
      name:publicToolName(server,tool.name),rawName:tool.name,description:tool.description||'',inputSchema:modelInputSchema(tool),
      outputSchema:tool.outputSchema,taskRequired:tool.execution?.taskSupport==='required',
      call:async(args,exec)=>{
        if((server==='qx_materials'&&(wordWriters.has(tool.name)||tool.name==='write_contract_opinion'||tool.name==='generate_document_from_template'||tool.name==='list_document_templates'&&args.task))||
          (server==='qx_legal'&&tool.name==='list_cases')){
          const id=exec.agent?.session?.id;
          return callTemplateForSession(tool.name,args,exec,connection.call,()=>id?ctx.serial('qx/knowledge/current-binding',id):undefined,
            args=>ctx.serial('qx/knowledge/export-proof',{session:id,args,signal:exec.signal}));
        }
        if(server==='qx_legal'&&tool.name==='export_case'){
          const session=exec.agent?.session?.id||exec.qxEvidenceSession;
          const proof=session?await ctx.serial('qx/knowledge/export-proof',{session,args,signal:exec.signal}):null;
          return connection.call(tool.name,args,exec,proof?{qxExportEvidence:proof}:undefined);
        }
        if(server!=='qx_knowledge')return connection.call(tool.name,args,exec);
        const session=exec.agent?.session?.id;
        if(!session)return connection.call(tool.name,args,exec,{qxProject:'*'});
        const binding=()=>ctx.serial('qx/knowledge/resolve-session',session);
        const before=await binding();
        if(!before?.project||session===CONTENT_SESSION&&(before.project!==CONTENT_PROJECT||!publicLawTools.includes(tool.name)))throw Error('当前工作不能读取律所资料。');
        const value=await connection.call(tool.name,args,exec,{qxProject:before.project});
        const after=await binding();
        if(after?.project!==before.project||after.revision!==before.revision)throw Error('案件归属已变化，请重新检索。');
        return value;
      },
    })));
    }}catch(error){for(const dispose of registrations)dispose();throw error;}
    return()=>{for(const dispose of registrations)dispose();};
  },'qx-lazy-mcp.tools');
  ctx.inject(['mcpResources'],inner=>inner.mcpResources.register(server,{request:(request,exec)=>connection.resource(request,exec)}));
  if(catalog.instructions)ctx.inject(['systemPrompt'],inner=>inner.systemPrompt.section({name:`mcp:${server}`,
    order:inner.systemPrompt.getSectionOrder('MCP_SERVERS'),interpolate:false,text:()=>`### MCP server: ${server}\n\n${catalog.instructions}`}));
}
