// Run the installed arm64 binaries and code against newly invented files.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {spawnSync}=require('node:child_process');

async function main(){
  const payload=path.join(path.resolve(process.argv[2]),'Contents/Resources/workbench');
  const fromBundle=name=>require(path.join(payload,'desktop-runner',name));
  const dataRoot=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'qx-installed-backup-'));
  try{
    const data=path.join(dataRoot,'合成 案件'),workspace=path.join(data,'workspace'),local=path.join(data,'.local');
    const write=(file,body)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);};
    write(path.join(workspace,'委托材料.txt'),'合成原件');
    write(path.join(local,'initialized-payload.json'),JSON.stringify({schema:2,data}));
    write(path.join(local,'runtime.json'),JSON.stringify({launcherPid:42,hostPid:null}));
    write(path.join(local,'host-state.json'),JSON.stringify({launcherPid:42,hostPid:null,phase:'stopped'}));
    write(path.join(local,'business-flows','case-1.json'),JSON.stringify({sessionId:'case-1',mode:'case',revision:1}));
    const python=fromBundle('runtime-paths.cjs').runtimePython(payload);
    const runtime=fromBundle('backup-runtime.cjs');
    assert.ok(runtime.engineReady(data,payload),'Missing or changed backup engine');
    const sqlite=spawnSync(python,['-c',"import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute('CREATE TABLE test(k TEXT)'); db.execute(\"INSERT INTO test VALUES ('synthetic')\"); db.commit(); db.close()",path.join(workspace,'case.sqlite')]);
    assert.equal(sqlite.status,0);
    const options={data,python,restic:runtime.enginePath(data,payload),bundle:path.join(dataRoot,'备份'),destination:path.join(dataRoot,'恢复'),
      password:randomBytes(24).toString('hex')};
    const api=fromBundle('local-backup.cjs');
    const backup=await api.createLocalBackup(options);
    assert.equal(backup.databaseCount,1);assert.equal(backup.fileCount,3);
    const restore=await api.restoreLocalBackup(options);
    assert.equal(restore.activation,'manual-review-required');
    assert.equal(fs.readFileSync(path.join(options.destination,'workspace/委托材料.txt'),'utf8'),'合成原件');
    assert.equal(JSON.parse(fs.readFileSync(path.join(options.destination,'.local/business-flows/case-1.json'))).mode,'case');
    const activate=fromBundle('restore-activation.cjs');
    const review=await activate.inspectRestoreActivation({root:options.destination,python,payload});
    const prepared=await activate.prepareRestoreActivation({root:options.destination,destination:path.join(dataRoot,'核对后'),python,payload,
      reviewToken:review.reviewToken,decisions:{},applySettings:false});
    const ready=await activate.verifyPreparedRestore({root:prepared.destination,python});
    assert.equal(ready.phase,'prepared');
    console.log(JSON.stringify({bundledEngine:true,encryptedBackup:true,restored:true,reviewed:true,prepared:true,files:backup.fileCount,databases:backup.databaseCount}));
  }finally{fs.rmSync(dataRoot,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
