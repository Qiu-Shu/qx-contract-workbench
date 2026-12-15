const path = require('node:path');

// Windows 11 x64 and the packaged Apple Silicon build on macOS 14 or later.
function nativeCuaSupported(platform=process.platform,arch=process.arch,release=require('node:os').release()) {
  const [major,,build]=release.split('.').map(Number);
  return platform==='win32' && arch==='x64' && major===10 && build>=22000 ||
    platform==='darwin' && arch==='arm64' && major>=23;
}

function runtimePaths(payload,platform=process.platform) {
  const runtime=path.join(payload,'runtime');
  return {
    node:path.join(runtime,platform==='win32'?'node.exe':'node'),
    python:path.join(runtime,'python',platform==='win32'?'python.exe':'bin/python3'),
  };
}
module.exports={runtimePaths,nativeCuaSupported};
