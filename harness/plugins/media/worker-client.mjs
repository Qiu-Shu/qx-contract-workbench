import {randomUUID} from 'node:crypto';

const transport = (code, safe_message, retry_class, correlation_id) =>
  ({code, safe_message, retry_class, ...(correlation_id && {correlation_id})});

export function normalizeError(error, operation) {
  if (error instanceof WorkerError) return error.detail;
  return transport('OPERATION_FAILED', '操作未完成，请检查输入与配置。',
    ['list', 'job', 'job_by_request', 'status', 'download'].includes(operation) ? 'retry_read' : 'user_action');
}

class WorkerError extends Error {
  constructor(detail, status) {
    super(detail.safe_message);
    this.detail = detail;
    this.status = status;
  }
}

export function createWorkerClient({spawnWorker, resolveCredential = async () => '', timeoutMs = 30000}) {
  let active;
  let disposed = false;
  const children = new Set();

  function start() {
    const child = spawnWorker();
    const state = {child, pending:new Map(), buffer:'', failed:false};
    active = state;
    children.add(state);
    function fail() {
      if (state.failed) return;
      state.failed = true;
      if (active === state) active = undefined;
      state.buffer = '';
      for (const [id, item] of state.pending) {
        clearTimeout(item.timer);
        item.reject(new WorkerError(transport('WORKER_INTERRUPTED',
          '新媒体后台中断，请重新进入查看记录。', item.retryClass, id), 503));
      }
      state.pending.clear();
    }
    function abort() {
      fail();
      child.kill();
    }
    state.exited = new Promise(resolve => child.once('close', () => {
      fail();
      children.delete(state);
      resolve();
    }));
    child.on('error', fail);
    child.stdin.on('error', abort);
    child.stderr.resume();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (state.failed) return;
      state.buffer += chunk;
      if (Buffer.byteLength(state.buffer) > 8*1024*1024) return abort();
      for (let at; (at = state.buffer.indexOf('\n')) >= 0;) {
        let result;
        try { result = JSON.parse(state.buffer.slice(0, at)); }
        catch { return abort(); }
        state.buffer = state.buffer.slice(at + 1);
        if (result?.control === 'resolve_credential' && typeof result.id === 'string'
            && /^[0-9a-f-]{36}$/.test(result.id) && Object.keys(result).length === 2) {
          // Recovered, authorized jobs may precede the first external submit in this process.
          Promise.resolve().then(resolveCredential).catch(() => '').then(value => {
            if (!state.failed && !disposed) child.stdin.write(JSON.stringify({
              id:result.id,action:'_credential_reply',args:{value},
            }) + '\n');
          }).catch(abort);
          continue;
        }
        if (!result || typeof result.id !== 'string' || typeof result.ok !== 'boolean' ||
            (result.ok ? !Object.hasOwn(result, 'result') :
            typeof result.detail?.safe_message !== 'string' || !result.detail.code ||
            !['none','retry_read','reconcile','user_action'].includes(result.detail.retry_class))) return abort();
        const item = state.pending.get(result.id);
        if (!item) continue;
        state.pending.delete(result.id);
        clearTimeout(item.timer);
        if (result.ok) item.resolve(result.result);
        else item.reject(new WorkerError(result.detail, result.status === 403 ? 403 : 400));
      }
    });
    return state;
  }

  async function request(action, args) {
    if (disposed) throw new WorkerError(transport('WORKER_CLOSED','新媒体服务已关闭。','none'), 503);
    const state = active ?? start();
    const id = randomUUID();
    const frame = JSON.stringify({id, action, args}) + '\n';
    const retryClass = ['list','job','job_by_request','status','download','recommendations'].includes(action)
      ? 'retry_read' : 'reconcile';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(id);
        reject(new WorkerError(transport('WORKER_TIMEOUT', '等待超时，请查看记录，避免重复提交。', retryClass, id), 504));
      }, timeoutMs);
      state.pending.set(id, {resolve,reject,timer,retryClass});
      try { state.child.stdin.write(frame); }
      catch { state.child.stdin.emit('error', new Error('write failed')); }
    });
  }

  async function dispose() {
    disposed = true;
    await Promise.all([...children].map(async state => {
      if (!state.child.stdin.destroyed) state.child.stdin.end();
      const timer = setTimeout(() => state.child.kill(), 3000);
      try { await state.exited; }
      finally { clearTimeout(timer); }
    }));
  }

  return {request, dispose};
}
