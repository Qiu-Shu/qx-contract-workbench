const fs=require('node:fs');
const path=require('node:path');
const {createRequire}=require('node:module');
const {generateKeyPairSync,createPublicKey,sign}=require('node:crypto');
const yaml=createRequire(require('./toolchain.cjs').load.resolve('app-builder-lib'))('js-yaml');
const {releasePayload,verifyInstaller}=require('../desktop/update-integrity.cjs');
const {publisher,verifyPublisher}=require('./windows-publisher.cjs');
const root=path.resolve(__dirname,'..');
const keyPath=process.env.QX_UPDATE_SIGNING_KEY||path.join(root,'.qx-private/update-signing-key.pem');
const configPath=path.join(root,'desktop/update-config.json');
function initialize(){
  if(fs.existsSync(keyPath)||fs.existsSync(configPath))throw Error('Signing configuration already exists; never overwrite an update identity.');
  const pair=generateKeyPairSync('ed25519');fs.mkdirSync(path.dirname(keyPath),{recursive:true});
  fs.writeFileSync(keyPath,pair.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
  fs.writeFileSync(configPath,JSON.stringify({feed:{provider:'github',owner:'Qiu-Shu',repo:'qx-contract-workbench',releaseType:'release'},publicKey:pair.publicKey.export({type:'spki',format:'pem'})},null,2)+'\n',{flag:'wx'});
  console.log('Update signing identity created. Private key remains in the ignored private directory.');
}
async function signManifest(directory,notes){
  const thumbprint=publisher({...process.env,QX_RELEASE_CHANNEL:'production'});
  const file=path.join(directory,'latest.yml');
  const input=fs.existsSync(file)?file:path.join(directory,'latest.unsigned.yml');
  const info=yaml.load(fs.readFileSync(input,'utf8'));
  info.releaseNotes=notes;
  const payload=releasePayload(info);
  const installer=path.join(directory,info.files[0].url);
  if(thumbprint)verifyPublisher(installer,thumbprint);
  const config=JSON.parse(fs.readFileSync(configPath,'utf8')),key=fs.readFileSync(keyPath,'utf8');
  if(createPublicKey(key).export({type:'spki',format:'pem'})!==config.publicKey)throw Error('Signing key does not match bundled public key');
  info.qxSignature=sign(null,payload,key).toString('base64');
  await verifyInstaller(installer,info,config.publicKey);
  fs.writeFileSync(file,yaml.dump(info,{lineWidth:-1}));
  return file;
}
module.exports={signManifest};
if(require.main===module){
  if(process.argv[2]==='init')initialize();
  else if(process.argv[2]==='sign')signManifest(path.resolve(process.argv[3]),fs.readFileSync(process.argv[4],'utf8')).then(console.log).catch(error=>{console.error(error);process.exitCode=1});
  else throw Error('Use init or sign <release directory> <notes file>');
}
