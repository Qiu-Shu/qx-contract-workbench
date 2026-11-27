const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const {cloudOrigin} = require('./personal-auth.cjs');

async function stagePersonalAuth(app,_manifest,{origin}={}) {
  if(!origin)return;
  const baseURL=cloudOrigin(origin);
  const cloudRoot=path.resolve(__dirname,'../cloud-api');
  const requireCloud=createRequire(path.join(cloudRoot,'package.json'));
  // The pinned SDK stores unfinished PKCE exchanges in a process-wide map and
  // has no public cancel action. Expiry must invalidate the old browser handoff.
  await requireCloud('esbuild').build({
    stdin:{resolveDir:cloudRoot,contents:
      "import {createAuthClient} from 'better-auth/client';\n"+
      "import {electronClient} from '@better-auth/electron/client';\n"+
      "export function createClient(baseURL, storage){const client=createAuthClient({baseURL,fetchOptions:{retry:0,timeout:10000},plugins:[electronClient({protocol:'cn.tingxu.lawyer',signInURL:baseURL+'/sign-in',storage,disableCache:true})]}); return {requestAuth:()=>client.requestAuth(),authenticate:data=>client.authenticate(data),getCookie:()=>client.getCookie(),clearHandoff:()=>globalThis[Symbol.for('better-auth:electron')]?.clear()};}"},
    bundle:true, platform:'node', format:'cjs', target:'node24', external:['electron'],
    outfile:path.join(app,'personal-auth-sdk.cjs'),
  });
  fs.writeFileSync(path.join(app,'personal-cloud.json'),JSON.stringify({origin:baseURL}));
}
module.exports={stagePersonalAuth};
