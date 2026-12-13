const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const stage=require('../../packaging/stage.cjs');

// The restore test deliberately corrupts profile-package.json. Always stage fresh source and config.
function payloadFixture(t,root,fixed,python=path.join(fixed,'runtime/python/python.exe')){
 const payload=path.join(root,'payload'),source=path.resolve(__dirname,'../..'),manifest=[];
 fs.mkdirSync(payload);
 for(const folder of ['bridge','plugins','legacy','workspace-seed']){fs.mkdirSync(path.join(payload,folder));stage.overlay(path.join(source,folder),path.join(payload,folder),manifest,folder);}
 fs.mkdirSync(path.join(payload,'config'));stage.overlay(path.join(source,'packaging/payload-config'),path.join(payload,'config'),manifest,'config');
 stage.copyBackupConfiguration(source,payload,manifest);stage.copyDesktopRunners(source,payload,manifest);
 const runtime=path.join(payload,'runtime'),pythonDir=path.dirname(path.resolve(python));
 fs.mkdirSync(runtime);
 if(process.env.QX_TEST_REUSE_QA_RUNTIME==='1'){
  // Node runs via process.execPath. Keep real ancestors for the Python launcher, loading DLLs and Lib from the QA runtime.
  fs.mkdirSync(path.join(runtime,'python'));
  fs.copyFileSync(python,path.join(runtime,'python/python.exe'));
  const previous=process.env.PATH;
  process.env.PATH=pythonDir+path.delimiter+previous;
  t.after(()=>{process.env.PATH=previous;});
 }else{
  fs.copyFileSync(path.join(fixed,'runtime/node.exe'),path.join(runtime,'node.exe'));
  fs.cpSync(pythonDir,path.join(runtime,'python'),{recursive:true,filter:file=>!file.includes('__pycache__')});
 }
 fs.symlinkSync(path.resolve(fixed,'node_modules'),path.join(payload,'node_modules'),'junction');
 const id=crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
 fs.writeFileSync(path.join(payload,'config/initialization.json'),JSON.stringify({schema:1,id},null,2)+'\n');
 return payload;
}
module.exports={payloadFixture};
