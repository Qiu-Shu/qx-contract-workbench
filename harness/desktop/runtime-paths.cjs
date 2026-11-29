const path=require('node:path');
function runtimeNode(payload){return path.join(payload,'runtime',process.platform==='darwin'?'node':'node.exe');}
function runtimePython(payload){return path.join(payload,'runtime/python',process.platform==='darwin'?'bin/python3.12':'python.exe');}
module.exports={runtimeNode,runtimePython};
