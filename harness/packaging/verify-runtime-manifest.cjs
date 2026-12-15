const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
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
    if (!component.version || !component.name || !['legacy-installer','upstream-artifact','upstream-archive','pnpm-lock'].includes(component.source) ||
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

function verifyPatchInputs(patches, modules, installedOverrides) {
  for (const patch of patches) {
    const directory = inside(modules,patch.package);
    const pkg = JSON.parse(fs.readFileSync(path.join(directory,'package.json'),'utf8'));
    const file = inside(directory,patch.path);
    const inputSha256 = fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
    const output=installedOverrides&&inside(installedOverrides,patch.package+'/'+patch.path);
    const matchesInstalledOutput=output&&inputSha256!==null&&inputSha256===createHash('sha256').update(fs.readFileSync(output)).digest('hex');
    if (pkg.name !== patch.package || pkg.version !== patch.version || (inputSha256 !== patch.inputSha256 && !matchesInstalledOutput))
      throw Error('Unexpected runtime patch input: '+patch.package+'/'+patch.path);
  }
}

module.exports = {verifyRuntimeManifest,verifyPatchInputs};
