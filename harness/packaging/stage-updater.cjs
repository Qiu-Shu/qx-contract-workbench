const fs = require('node:fs/promises');
const path = require('node:path');
const {load} = require('./toolchain.cjs');
const artifacts = require('./updater-artifacts.json');

async function stageUpdater(app, cache, download) {
  const modules = path.join(app,'node_modules');
  for (const [name,artifact] of Object.entries(artifacts)) {
    const archive = path.join(cache,path.basename(new URL(artifact.url).pathname));
    await download(artifact.url,archive,artifact.sha256);
    const unpacked = await fs.mkdtemp(path.join(app,'.updater-'));
    try {
      await load('tar').x({file:archive,cwd:unpacked,strip:1,strict:true});
      const pkg = JSON.parse(await fs.readFile(path.join(unpacked,'package.json'),'utf8'));
      if (pkg.name !== name || pkg.version !== artifact.version) throw Error('Unexpected updater package: '+name);
      await fs.access(path.join(unpacked,artifact.license));
      const existing = path.join(modules,name);
      await fs.rm(existing,{recursive:true,force:true});
      await fs.rename(unpacked,existing);
    } finally {
      await fs.rm(unpacked,{recursive:true,force:true});
    }
  }
}

function verifyPackagedUpdater(asarFile) {
  const asar = load('@electron/asar');
  for (const [name,artifact] of Object.entries(artifacts)) {
    const pkg = JSON.parse(asar.extractFile(asarFile,path.join('node_modules',name,'package.json')).toString());
    if (pkg.name !== name || pkg.version !== artifact.version) throw Error('ASAR updater package mismatch: '+name);
  }
  const pkg = JSON.parse(asar.extractFile(asarFile,'package.json').toString());
  if (pkg.dependencies['electron-updater'] !== artifacts['electron-updater'].version)
    throw Error('ASAR updater dependency mismatch');
}

module.exports = {stageUpdater,verifyPackagedUpdater};
