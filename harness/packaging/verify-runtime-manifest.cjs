const fs = require('node:fs');
const path = require('node:path');
const {hash} = require('./incremental-package.cjs');

function inside(root, relative) {
  const file = path.resolve(root,relative);
  if (!file.startsWith(path.resolve(root)+path.sep)) throw Error('Invalid runtime path: '+relative);
  return file;
}

async function verifyRuntimeManifest(manifest, target, directory) {
  if (manifest.schema !== 1 || manifest.target.os !== target.os || manifest.target.arch !== target.arch)
    throw Error('Unsupported runtime target: '+target.os+'-'+target.arch);
  if (!manifest.components?.length) throw Error('Empty runtime manifest');
  for (const component of manifest.components) {
    if (!component.version || !component.name || !['legacy-installer','upstream-artifact'].includes(component.source) ||
        !/^[a-f0-9]{64}$/.test(component.sha256) || !component.license)
      throw Error('Invalid runtime component: '+component.name);
    if (!directory) continue;
    for (const relative of [component.license,...component.required]) {
      if (!fs.statSync(inside(directory,relative),{throwIfNoEntry:false})?.isFile()) throw Error('Missing runtime file: '+relative);
    }
    if (await hash(inside(directory,component.file)) !== component.sha256) throw Error('Runtime digest mismatch: '+component.name);
  }
  return manifest.components;
}

function verifyPatchInputs(patches, modules) {
  for (const patch of patches) {
    const directory = inside(modules,patch.package);
    const pkg = JSON.parse(fs.readFileSync(path.join(directory,'package.json'),'utf8'));
    if (pkg.name !== patch.package || pkg.version !== patch.version || !fs.statSync(inside(directory,patch.path),{throwIfNoEntry:false})?.isFile())
      throw Error('Unexpected runtime patch input: '+patch.package+'/'+patch.path);
  }
}

module.exports = {verifyRuntimeManifest,verifyPatchInputs};
