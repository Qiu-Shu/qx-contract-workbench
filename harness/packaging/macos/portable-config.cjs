// Derive the Mac payload from the release template, keeping the same workflows and defaults.
const fs = require('node:fs');
const path = require('node:path');

function macConfig(patches, hasBrowserAdapter) {
  const paths = new Map([
    ['@APP@/runtime/python/python.exe', '@APP@/runtime/python/bin/python3'],
    ['@APP@/runtime/scrapling/python.exe', '@APP@/runtime/python/bin/python3'],
    ['@APP@/runtime/node.exe', '@APP@/runtime/node'],
    ['@APP@/tools/agent-desktop/1.2.0/agent-desktop.exe', '@APP@/tools/agent-desktop/1.2.0/agent-desktop'],
  ]);
  const unavailable = new Set(['qx-windows']);
  if (!hasBrowserAdapter) unavailable.add('qx-bb-browser');
  const result = patches.map(patch => patch.insert
    ? {...patch, insert: patch.insert.filter(item => !unavailable.has(item.id))}
    : patch).filter(patch => !patch.insert || patch.insert.length);
  return JSON.parse(JSON.stringify(result, (_key, value) => paths.get(value) ?? value));
}

if (require.main === module) {
  const configFile = process.argv[2];
  const browser = path.resolve(path.dirname(configFile), '../browser/node_modules/bb-browser/dist/cli.js');
  const patches = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  fs.writeFileSync(configFile, JSON.stringify(macConfig(patches, fs.existsSync(browser)), null, 2) + '\n');
}
module.exports = {macConfig};
