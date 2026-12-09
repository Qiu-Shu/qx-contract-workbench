// Kernel ownership is released on process exit; no stale PID file or timer.
const net=require('node:net');
async function claimPipes(pipes,generation){
  const servers=[];
  const close=()=>Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))));
  try{
    for(const pipe of pipes){
      const server=net.createServer(socket=>{socket.on('error',()=>{});socket.end(generation);});servers.push(server);
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe,resolve)});
    }
    return {close,generation};
  }catch(error){await close();throw error;}
}
module.exports={claimPipes};
