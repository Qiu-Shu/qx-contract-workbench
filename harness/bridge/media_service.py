"""Private stdio host for the authenticated Harness media plugin."""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path
from uuid import uuid4
from media.store import safe
from media.service import MediaService
from media.errors import public_error


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--workspace',required=True);parser.add_argument('--scraper-python')
    args=parser.parse_args()
    root=Path(args.workspace).absolute()
    safe(root,root).mkdir(parents=True,exist_ok=True)
    internal=safe(root,root/'.qx-media')
    internal.mkdir(exist_ok=True)
    with safe(root,internal/'runner.lock').open('a+b') as lock:
        lock.seek(0)
        if os.name=='nt':
            import msvcrt
            msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        # asyncio.run drains executor threads after EOF, while this process still owns the directory.
        asyncio.run(serve(MediaService(root,scraper_python=args.scraper_python)))


async def serve(service):
    for job in service.jobs.list():
        if not service.store.readonly and job['state'] in ('running','cancel_requested') and job['worker_run_id']:
            service.jobs.recover(job['worker_run_id'])
    waiting = {}

    async def resolve_credential():
        identifier = str(uuid4())
        future = asyncio.get_running_loop().create_future()
        waiting[identifier] = future
        try:
            print(json.dumps({'id':identifier,'control':'resolve_credential'}), flush=True)
            return await asyncio.wait_for(future, 30)
        finally:
            waiting.pop(identifier, None)

    async def runner():
        while True:
            if not await service.run_next(resolve_credential): await asyncio.sleep(.2)
    workers=[] if service.store.readonly else [asyncio.create_task(runner()) for _ in range(2)]
    try:
        while True:
            line=await asyncio.to_thread(sys.stdin.buffer.readline,256*1024+1)
            if not line: break
            identifier=None
            try:
                if len(line)>256*1024: raise ValueError('BODY_TOO_LARGE')
                request=json.loads(line);identifier=request['id']
                if set(request)!={'id','action','args'}: raise ValueError('UNKNOWN_FIELDS')
                if request['action']=='_credential_reply':
                    future=waiting.get(identifier)
                    if future and not future.done():
                        future.set_result(request['args']['value'])
                    continue
                value=await asyncio.to_thread(service.dispatch,request['action'],request['args'])
                result={'id':identifier,'ok':True,'result':value}
            except Exception as error:
                detail=public_error(error,'dispatch',identifier)
                result={'id':identifier,'ok':False,'detail':detail,'status':403 if isinstance(error,PermissionError) else 400}
            sys.stdout.write(json.dumps(result,ensure_ascii=False)+'\n');sys.stdout.flush()
    finally:
        for worker in workers: worker.cancel()
        await asyncio.gather(*workers,return_exceptions=True)


if __name__=='__main__': main()
