import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {join,resolve} from 'node:path';

/** Public local-law reads share the knowledge MCP process used by chat. */
export function registerLawRoutes(ctx, connection, config) {
  const workspaceArg=config.args?.indexOf('--workspace')??-1;
  const override=config.env?.QX_LAW_LIBRARY_ROOT??process.env.QX_LAW_LIBRARY_ROOT;
  const library=override || (workspaceArg>=0&&config.args[workspaceArg+1]&&join(config.args[workspaceArg+1],'.qx-law-library'));
  const configuredRoot=library&&resolve(config.cwd||process.cwd(),library);
  ctx.connection.fetch.register({
    path:'/api/qx-law/original',methods:['GET'],requestBody:'buffered',
    async fetch(request) {
      const params=new URL(request.url).searchParams, sha=params.get('sha256'), format=params.get('format');
      if(!configuredRoot || !/^[0-9a-f]{64}$/.test(sha||'') || !['doc','docx','pdf','html'].includes(format))
        return new Response('原件定位无效。',{status:400});
      try {
        const root=await realpath(configuredRoot), dir=join(root,'supplements'), file=join(dir,sha+'.'+format);
        if(resolve(await realpath(file))!==resolve(file) || !(await lstat(file)).isFile())throw Error('invalid source');
        const bytes=await readFile(file);
        if(createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('hash mismatch');
        const mime={doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',pdf:'application/pdf',html:'text/plain; charset=utf-8'};
        return new Response(bytes,{headers:{'content-type':mime[format],
          'content-disposition':'attachment; filename="official-'+sha.slice(0,12)+'.'+(format==='html'?'txt':format)+'"','cache-control':'no-store','x-content-type-options':'nosniff'}});
      }catch{return new Response('官方原件缺失或校验失败。',{status:404})}
    }
  });
  for (const [action, tool] of [['search','search_law'], ['read','read_law'],
    ['precedents/search','search_precedent'], ['precedents/read','read_precedent']]) {
    ctx.connection.fetch.register({
      path: '/api/qx-law/' + action,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const json = (data, status = 200) => Response.json(data, {status, headers: {'cache-control': 'no-store', 'x-content-type-options': 'nosniff'}});
        const url = new URL(request.url);
        if (request.headers.get('host')) url.host = request.headers.get('host');
        const origin = request.headers.get('origin');
        if (request.headers.get('x-qx-law') !== '1' || (origin && origin !== url.origin))
          return json({error: '请从庭序本地法库查询。'}, 403);
        try {
          const raw = await request.text();
          if (raw.length > 6144) return json({error: '查询内容过长。'}, 400);
          const args = JSON.parse(raw);
          if (!args || typeof args !== 'object' || Array.isArray(args)) return json({error: '查询参数无效。'}, 400);
          const result = await connection.call(tool, args, {signal: request.signal});
          if (result.isError) return json({error: result.content?.find(part => part.type === 'text')?.text || '未能读取法规。'}, 400);
          return json(result.structuredContent ?? JSON.parse(result.content.find(part => part.type === 'text').text));
        } catch (error) {
          return json({error: error instanceof SyntaxError ? '查询格式无效。' : '本地法库未能完成查询，请重新打开法库后再试。'}, error instanceof SyntaxError ? 400 : 503);
        }
      }
    });
  }
}

