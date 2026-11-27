const path = require('node:path');

function runtimePaths(payload,platform=process.platform) {
  const runtime=path.join(payload,'runtime');
  return {
    node:path.join(runtime,platform==='win32'?'node.exe':'node'),
    python:path.join(runtime,'python',platform==='win32'?'python.exe':'bin/python3'),
  };
}
module.exports={runtimePaths};
