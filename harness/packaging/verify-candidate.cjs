const fs = require('node:fs/promises');
const path = require('node:path');
const {hash} = require('./incremental-package.cjs');
const {verifyPublisher} = require('./windows-publisher.cjs');
const {verifyInstaller} = require('../desktop/update-integrity.cjs');

async function verifyCandidate(directory, commit, publisherThumbprint) {
  const evidence = JSON.parse(await fs.readFile(path.join(directory, 'release-evidence.json'), 'utf8'));
  if (!/^[0-9a-f]{40}$/.test(commit) || evidence.source?.commit !== commit || evidence.source?.clean !== true)
    throw Error('Candidate must match the approved clean source commit');
  if (evidence.schema !== 1 || evidence.os !== 'win32' || evidence.arch !== 'x64' || !/^\d+\.\d+\.\d+$/.test(evidence.version))
    throw Error('Invalid candidate platform or version');
  const name = 'Qunxing-Workbench-' + evidence.version + '-Setup.exe';
  const installer = path.join(directory, name);
  if (evidence.installer?.file !== name || (await fs.stat(installer)).size !== evidence.installer.bytes ||
      await hash(installer) !== evidence.installer.sha256) throw Error('Installer differs from candidate evidence');
  if (await hash(path.join(directory, 'source-manifest.json')) !== evidence.sourceManifestSha256)
    throw Error('Source manifest differs from candidate evidence');
  if (publisherThumbprint !== undefined) {
    if (!/^[0-9A-F]{40}$/.test(publisherThumbprint) || evidence.windowsPublisherThumbprint !== publisherThumbprint ||
        evidence.updateManifestSigned !== true) throw Error('Both production signatures are required');
    verifyPublisher(installer, publisherThumbprint);
  }
  if (evidence.updateManifestSigned === true) {
    const {createRequire} = require('node:module');
    const yaml = createRequire(require('./toolchain.cjs').load.resolve('app-builder-lib'))('js-yaml');
    const manifest = yaml.load(await fs.readFile(path.join(directory, 'latest.yml'), 'utf8'));
    if (manifest.version !== evidence.version) throw Error('Update version differs from the candidate');
    await verifyInstaller(installer, manifest, require('../desktop/update-config.json').publicKey);
  }
  return evidence.installer.sha256;
}

if (require.main === module) {
  const [directory, commit, ...mode] = process.argv.slice(2);
  if (!directory || !commit || (mode.length && (mode.length !== 2 || mode[0] !== '--publisher')))
    throw Error('Usage: verify-candidate.cjs <artifact-directory> <approved-commit> [--publisher <production-thumbprint>]');
  verifyCandidate(directory, commit, mode[1]).then(console.log).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = {verifyCandidate};
