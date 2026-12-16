const fs=require('node:fs/promises');
const path=require('node:path');
function quoted(value){const text=path.resolve(value);if(/["$\r\n]/.test(text))throw Error('Unsupported NSIS build path');return '"'+text+'"';}
function replaceOnce(text,from,to){if(text.split(from).length!==2)throw Error('NSIS template changed; review the installer integration');return text.replace(from,to);}
async function customizeInstaller({output,templates,incremental,additionalIncrementals=[],sevenZip,sevenZipLicense,include=path.join(__dirname,'installer.nsh')}){
  await fs.mkdir(output,{recursive:true});
  // NSIS's built-in Include directory otherwise shadows electron-builder's
  // identically named multiUser.nsh after !cd. Keep its top-level includes together.
  for(const entry of await fs.readdir(templates))if(entry.endsWith('.nsh'))await fs.copyFile(path.join(templates,entry),path.join(output,entry));
  const assisted=await fs.readFile(path.join(templates,'assistedInstaller.nsh'),'utf8');
  const appendFolder='      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR\n      ${If} $0 == ""\n        StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"\n      ${endIf}';
  // The directory page is the final choice, including existing custom locations.
  // Appending a product folder here would change the upgrade destination.
  const exactDirectory=replaceOnce(assisted,appendFolder,'      ; Keep the directory selected by the user.');
  await fs.writeFile(path.join(output,'assistedInstaller.nsh'),replaceOnce(exactDirectory,'    !include StrContains.nsh','    ; No automatic product subdirectory.'));
  let section=await fs.readFile(path.join(templates,'installSection.nsh'),'utf8');
  section=replaceOnce(section,'!include installer.nsh','!include installer.nsh\n!include '+quoted(path.join(__dirname,'installer-files.nsh')));
  const start=section.indexOf('!insertmacro uninstallOldVersion SHELL_CONTEXT');
  const end=section.indexOf('SetOutPath $INSTDIR',start);
  if(start<0||end<0)throw Error('NSIS uninstall section changed');
  section=section.slice(0,start)+'!insertmacro qxTryIncrementalInstall\n${If} $qxDeltaMode != "1"\n'+section.slice(start,end)+'${EndIf}\n\n'+section.slice(end);
  section=replaceOnce(section,'!insertmacro installApplicationFiles','${If} $qxDeltaMode == "1"\n  !insertmacro qxFinishIncrementalFiles\n${Else}\n  !insertmacro installApplicationFiles\n${EndIf}');
  section=replaceOnce(section,'!macro doStartApp','!insertmacro qxFinalizeIncrementalInstall\n\n!macro doStartApp');
  await fs.writeFile(path.join(output,'installSection.nsh'),section);
  const lines=[
    '; Keep the upstream installer/uninstaller generator; shadow only its install section.',
    '!addincludedir '+quoted(templates),
    '!cd '+quoted(output),
    '!include '+quoted(include),
    '!define QX_SEVEN_ZIP '+quoted(sevenZip),
    '!define QX_SEVEN_ZIP_LICENSE '+quoted(sevenZipLicense),
  ];
  if(incremental){
    const plan=JSON.parse(await fs.readFile(incremental.planFile,'utf8'));
    for(const v of [plan.fromVersion,plan.toVersion])if(!/^\d+\.\d+\.\d+$/.test(v))throw Error('Invalid incremental version');
    for(const v of [plan.bootstrapNode?.oldSha256,plan.bootstrapNode?.newSha256])if(!/^[a-f0-9]{64}$/.test(v))throw Error('Bootstrap Node digest missing');
    // Verified Node 24.22.1 from the 0.2.22–0.2.28 installations, between the original and RC2 runtimes.
    const intermediateNode='d702daa815eabbff763c7d3808e235cf031cf2ca70211b56847bc72f51e240e5';
    lines.push('!define QX_INTERMEDIATE_NODE_SHA "'+intermediateNode+'"');
    lines.push('!define QX_PATCH_FROM "'+plan.fromVersion+'"','!define QX_PATCH_TO "'+plan.toVersion+'"',
      '!define QX_OLD_NODE_SHA "'+plan.bootstrapNode.oldSha256+'"','!define QX_NEW_NODE_SHA "'+plan.bootstrapNode.newSha256+'"',
      '!define QX_PATCH_PLAN '+quoted(incremental.planFile),'!define QX_PATCH_FILE '+quoted(incremental.patchFile),
      '!define QX_PATCH_ENGINE '+quoted(incremental.hpatchz),'!define QX_PATCH_RUNNER '+quoted(path.join(__dirname,'incremental-install.cjs')));
    const versions=new Map(),nodes=new Map();
    lines.push('!macro qxSelectPatch','  StrCpy $qxPatchFrom ""','  ${StdUtils.HashFile} $R8 "SHA2-256" "$INSTDIR\\resources\\app.asar"');
    for(const [index,item] of [incremental,...additionalIncrementals].entries()){
      const other=JSON.parse(await fs.readFile(item.planFile,'utf8'));
      if(other.commonPatchSha256&&(other.commonPatchSha256!==plan.commonPatchSha256||item.commonFile!==incremental.commonFile||
         other.commonPlanSha256!==plan.commonPlanSha256||item.commonPlan!==incremental.commonPlan))throw Error('Inconsistent shared patch');
      if(other.nodePatchSha256){
        const hash=other.nodePatchSha256;
        if(!/^[a-f0-9]{64}$/.test(hash)||!item.nodeFile||(nodes.has(hash)&&nodes.get(hash)!==item.nodeFile))throw Error('Invalid Node patch');
        nodes.set(hash,item.nodeFile);
      }
      const supportedNode=[plan.bootstrapNode.oldSha256,intermediateNode,plan.bootstrapNode.newSha256].includes(other.bootstrapNode.oldSha256);
      if(!/^\d+\.\d+\.\d+$/.test(other.fromVersion)||(item.deployedFiles ? versions.get(other.fromVersion)!==other.baseMarker.sha256 : versions.has(other.fromVersion))||other.toVersion!==plan.toVersion||other.targetMarker.sha256!==plan.targetMarker.sha256||!supportedNode||other.bootstrapNode.newSha256!==plan.bootstrapNode.newSha256)throw Error('Incompatible upgrade baseline');
      versions.set(other.fromVersion,other.baseMarker.sha256);
      if(!/^[a-f0-9]{64}$/.test(other.baseMarker.sha256))throw Error('Invalid baseline marker');
      // Recovery can roll files back before NSIS repairs DisplayVersion; select by bytes.
      lines.push('  ${If} $R8 == "'+other.baseMarker.sha256+'"');
      if(index===0)lines.push('  ${OrIf} $R8 == "'+plan.targetMarker.sha256+'"');
      if(item.deployedFiles){
        const members=Object.entries(item.deployedFiles);
        if(!members.length)throw Error('Empty deployed program baseline');
        lines.push('    StrCpy $R9 "1"');
        for(const [name,info] of members){
          if(!/^resources\/workbench\/[A-Za-z0-9_@.\/-]+$/.test(name)||name.split('/').some(part=>!part||part==='.'||part==='..')||!/^[a-f0-9]{64}$/.test(info.sha256))throw Error('Invalid deployed program member');
          lines.push('    ${StdUtils.HashFile} $R7 "SHA2-256" "$INSTDIR\\'+name.replaceAll('/','\\')+'"',
            '    ${If} $R7 != "'+info.sha256+'"','      StrCpy $R9 "0"','    ${EndIf}');
        }
        lines.push('    ${If} $R9 == "1"');
      }
      lines.push('    StrCpy $qxPatchFrom "'+other.fromVersion+'"',
        '    StrCpy $R5 "'+(other.commonPatchSha256?'1':'0')+'"',
        '    StrCpy $R6 "'+(other.nodePatchSha256||'')+'"',
        '    ${If} $R8 == "'+plan.targetMarker.sha256+'"',
        '      StrCpy $qxPatchFrom "'+plan.toVersion+'"',
        '    ${EndIf}',
        '    File "/oname=$PLUGINSDIR\\qx-plan.json" '+quoted(item.planFile),
        '    File "/oname=$PLUGINSDIR\\qx-changes.hdiff" '+quoted(item.patchFile),
        '  ${EndIf}');
      if(item.deployedFiles)lines.push('  ${EndIf}');
    }
    if(plan.commonPatchSha256){
      if(!incremental.commonFile||!(/^[a-f0-9]{64}$/).test(plan.commonPatchSha256))throw Error('Invalid shared patch');
      lines.push('  ${If} $qxPatchFrom != ""','  ${AndIf} $R5 == "1"','    File "/oname=$PLUGINSDIR\\common.hdiff" '+quoted(incremental.commonFile));
      if(plan.commonPlanSha256)lines.push('    File "/oname=$PLUGINSDIR\\common.json" '+quoted(incremental.commonPlan));
      lines.push('  ${EndIf}');
    }
    for(const [hash,file] of nodes)lines.push('  ${If} $R6 == "'+hash+'"','    File "/oname=$PLUGINSDIR\\node.hdiff" '+quoted(file),'  ${EndIf}');
    lines.push('!macroend');
  }
  lines.push('!include '+quoted(path.join(__dirname,'installer-bootstrap.nsh')));
  const result=path.join(output,'qx-installer-include.nsh');await fs.writeFile(result,lines.join('\n')+'\n');return result;
}
module.exports={customizeInstaller};
