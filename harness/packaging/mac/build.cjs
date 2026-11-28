// Native macOS release entry. All writes precede signing or target external artifacts.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {assemble,run} = require('./native_payload.cjs');
const {load} = require('../toolchain.cjs');
const template = require('../app-template.json');
const audit = path.join(__dirname,'audit_bundle.py');
const {scheme} = require('../../desktop/personal-auth.cjs');
function personalProtocols(enabled) {
  return enabled?[{name:'庭序个人账号登录',schemes:[scheme]}]:[];
}
function verifyProtocols(plist,enabled){
  const schemes=(plist.CFBundleURLTypes??[]).flatMap(row=>row.CFBundleURLSchemes??[]);
  if(schemes.includes(scheme)!==enabled)throw Error('macOS login protocol registration does not match staged personal account config');
}
function nativeHost(os=process.platform, arch=process.arch) {
  if (os !== 'darwin' || arch !== 'arm64') throw Error('Requires a native Apple Silicon macOS 14+ host; no distribution artifacts created.');
}
async function sha512(file) {
  const hash = crypto.createHash('sha512');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('base64');
}
async function buildMac({cache,wheels,scratch,signed}) {
  nativeHost();
  if (Number(execFileSync('sw_vers',['-productVersion'],{encoding:'utf8'}).split('.')[0]) < 14) throw Error('macOS 14+ required for the pinned ONNX Runtime');
  if (execFileSync('pnpm',['--version'],{encoding:'utf8'}).trim() !== '11.25.0') throw Error('Build host requires pnpm 11.25.0');
  if (signed && (!process.env.CSC_NAME || !process.env.APPLE_KEYCHAIN_PROFILE)) throw Error('Signed build requires a Developer ID Application identity and notarytool keychain profile');
  for (const name of ['documents','scrapling']) fs.accessSync(path.join(wheels,name,'requirements.lock'));
  if (fs.existsSync(scratch)) throw Error('Use a new staging directory');
  run('python3',[path.join(__dirname,'verify_inputs.py'),cache],__dirname);
  run('python3',[path.join(__dirname,'verify_wheels.py'),wheels],__dirname);
  fs.mkdirSync(scratch,{recursive:true});
  const {app,payload,electron} = await assemble({cache,wheels,scratch,signed});
  const native = path.join(scratch,'native-files.json');
  run('python3',[audit,payload,'native',native],scratch);
  const {build,Platform,Arch} = load('electron-builder');
  const output = path.join(scratch,'out');
  const entitlements = path.join(__dirname,'entitlements.plist');
  const binaries = JSON.parse(fs.readFileSync(native,'utf8')).map(rel=>'Contents/Resources/workbench/'+rel);
  const personal=fs.existsSync(path.join(app,'personal-cloud.json'));
  // Signing and stapling happen before the app's ZIP is created.
  await build({
    targets:Platform.MAC.createTarget(['dmg','zip'],Arch.arm64),projectDir:app,publish:'never',
    config:{
      appId:'cn.qunxing.harness.workbench', productName:template.productName, electronVersion:'44.8.0', electronDist:electron,
      directories:{output}, asar:true, npmRebuild:false, protocols:personalProtocols(personal),
      files:['**/*','!pnpm-lock.yaml'], extraResources:[{from:payload,to:'workbench',filter:['**/*']}],
      publish:[require('../../desktop/update-config.json').feed],
      artifactName:'Tingxu-Lawyer-AI-${version}-mac-${arch}.${ext}',
      mac:{minimumSystemVersion:'14.0',category:'public.app-category.business',hardenedRuntime:true,
        identity:signed?process.env.CSC_NAME:null,notarize:signed,strictVerify:true,binaries,entitlements,entitlementsInherit:entitlements},
      dmg:{sign:signed},
    }
  });
  const stem = 'Tingxu-Lawyer-AI-'+template.version+'-mac-arm64';
  const zip = path.join(output,stem+'.zip'), dmg = path.join(output,stem+'.dmg');
  for (const item of [zip,dmg]) fs.accessSync(item);
  const unpacked = path.join(output,'mac-arm64',template.productName+'.app');
  verifyProtocols(JSON.parse(execFileSync('plutil',['-convert','json','-o','-',path.join(unpacked,'Contents/Info.plist')],{encoding:'utf8'})),personal);
  const stamp = path.join(scratch,'app-before-acceptance.json');
  run('python3',[audit,unpacked,'stamp',stamp],scratch);
  const packagedPayload = path.join(unpacked,'Contents/Resources/workbench');
  run(path.join(packagedPayload,'runtime/python/bin/python3'),[path.join(packagedPayload,'bridge/check_document_mcp.py')],scratch,
    {QX_LEGACY_ROOT:path.join(packagedPayload,'legacy')});
  run('python3',[audit,unpacked,'check',stamp],scratch);
  if (signed) {
    run('codesign',['--verify','--deep','--strict',unpacked],scratch);
    run('python3',[path.join(__dirname,'verify_signature.py'),unpacked,native],scratch);
    run('xcrun',['stapler','validate',unpacked],scratch);
    run('spctl',['--assess','--type','execute','--verbose=2',unpacked],scratch);
    const notary = ['notarytool','submit',dmg,'--keychain-profile',process.env.APPLE_KEYCHAIN_PROFILE,'--wait'];
    if (process.env.APPLE_KEYCHAIN) notary.push('--keychain',process.env.APPLE_KEYCHAIN);
    run('xcrun',notary,scratch);
    run('xcrun',['stapler','staple',dmg],scratch);
    run('xcrun',['stapler','validate',dmg],scratch);
    run('spctl',['--assess','--type','open','--context','context:primary-signature',dmg],scratch);
    const zipped = path.join(scratch,'verify-zip');
    fs.mkdirSync(zipped);
    run('ditto',['-x','-k',zip,zipped],scratch);
    const zippedApp = path.join(zipped,template.productName+'.app');
    run('codesign',['--verify','--deep','--strict',zippedApp],scratch);
    run('xcrun',['stapler','validate',zippedApp],scratch);
    // Only the signed app ZIP participates in the full update. DMG stapling changes its digest.
    const latest = path.join(output,'latest-mac.yml');
    const yaml = load('js-yaml');
    const info = yaml.load(fs.readFileSync(latest,'utf8'));
    const row = info.files.find(file=>file.url===path.basename(zip));
    if (!row || row.sha512 !== await sha512(zip) || row.size !== fs.statSync(zip).size) throw Error('Invalid signed ZIP metadata');
    const update = {version:info.version,files:[row],path:row.url,sha512:row.sha512,releaseDate:info.releaseDate};
    fs.writeFileSync(latest,yaml.dump(update));
  }
  const artifacts = {status:signed?'native-package-checked':'unsigned-local-candidate',version:template.version,
    dmg:{file:path.basename(dmg),sha512:await sha512(dmg)},zip:{file:path.basename(zip),sha512:await sha512(zip)}};
  fs.writeFileSync(path.join(output,'artifact-digests.json'),JSON.stringify(artifacts,null,2)+'\n');
  return artifacts;
}
if (require.main === module) {
  (async()=>{
    nativeHost();
    const [cache,wheels,scratch,flag,...rest] = process.argv.slice(2);
    if (!cache || !wheels || !scratch || (flag && flag!=='--signed') || rest.length) throw Error('Usage: node build.cjs <verified-cache> <wheelhouse> <new-stage> [--signed]');
    console.log(await buildMac({cache:path.resolve(cache),wheels:path.resolve(wheels),scratch:path.resolve(scratch),signed:flag==='--signed'}));
  })().catch(error=>{console.error(error.message);process.exitCode=1;});
}
module.exports={buildMac,nativeHost,personalProtocols,verifyProtocols};
