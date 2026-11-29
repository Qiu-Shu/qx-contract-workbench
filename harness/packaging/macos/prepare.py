"""Fetch and verify the native assets, then populate the build staging directory."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess

from build import AGENT_DESKTOP_ARCHIVE_SHA256, BUILD, ELECTRON_SHA256, HARNESS, HERE, OFFICE_SHA512, RESTIC_SHA256, verify

CACHE = BUILD / 'cache'
NODE = 'node-v24.22.3-darwin-arm64'
PG_WHEEL = 'pg0_embedded-0.15.2-py3-none-macosx_14_0_arm64.whl'
ASSETS = [
    ('agent-desktop-arm64.tgz','https://github.com/vercel-labs/agent-desktop/releases/download/v1.2.0/agent-desktop-v1.2.0-aarch64-apple-darwin.tar.gz',AGENT_DESKTOP_ARCHIVE_SHA256,'sha256'),
    (PG_WHEEL,'https://files.pythonhosted.org/packages/1b/b4/d64bd24546b69ff3820cb8fb5771113a69ea5dfffa9aa4e0831a25425d46/'+PG_WHEEL,
     'cbfb988ef6ad39009835f7d1f734b6df5bc05db944050f932e08465bcc6bfe2d','sha256'),
    ('electron.darwin-arm64.zip','https://github.com/electron/electron/releases/download/v44.8.0/electron-v44.8.0-darwin-arm64.zip',ELECTRON_SHA256,'sha256'),
    ('restic.mac.bz2','https://github.com/restic/restic/releases/download/v0.19.1/restic_0.19.1_darwin_arm64.bz2',RESTIC_SHA256,'sha256'),
    ('office.tgz','https://registry.npmjs.org/@deepseek-ai/libreoffice-kit-darwin-arm64/-/libreoffice-kit-darwin-arm64-0.1.5.tgz',OFFICE_SHA512,'sha512'),
    (NODE+'.tar.gz',f'https://nodejs.org/dist/v24.22.3/{NODE}.tar.gz','ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd','sha256'),
]

def run(*args,cwd=None,env=None):
    subprocess.run([str(x) for x in args],check=True,cwd=cwd,env=env)

def download():
    CACHE.mkdir(parents=True,exist_ok=True)
    for name,url,digest,algorithm in ASSETS:
        file=CACHE/name
        if not file.is_file():
            temporary=file.with_suffix('.part')
            run('curl','-fLSs','--retry','3','--continue-at','-','--output',temporary,url)
            verify(temporary,digest,algorithm)
            temporary.rename(file)
        else:
            verify(file,digest,algorithm)

def prepare_js(env):
    js=BUILD/'js'
    js.mkdir(exist_ok=True)
    for name in ('package.json','pnpm-workspace.yaml'):
        shutil.copy2(HARNESS/name,js/name)
    shutil.copytree(HARNESS/'patches',js/'patches',dirs_exist_ok=True)
    lock=(HARNESS/'pnpm-lock.yaml').read_text()
    # pnpm 10 expects a hash plus its relative path; preserve every package and integrity.
    def patch(match):
        package,digest=match.groups()
        rel='patches/'+package.replace('/','__')+'.patch'
        file=js/rel
        content=file.read_bytes().replace(b'\r\n',b'\n')
        if hashlib.sha256(content).hexdigest()!=digest: raise ValueError(f'Patch differs from lock: {package}')
        file.write_bytes(content)
        return f"  '{package}':\n    hash: {digest}\n    path: {rel}"
    lock,count=re.subn(r"^  '(@deepseek-ai/dsh-client-ui-[\w-]+@[^']+)': ([0-9a-f]{64})$",patch,lock,flags=re.M)
    if not count: raise ValueError('Unsupported patch lock format')
    (js/'pnpm-lock.yaml').write_text(lock)
    if subprocess.check_output(['pnpm','--version'],env=env,text=True).strip()!='10.32.1':
        raise SystemExit('Install pnpm 10.32.1 and rerun')
    run('pnpm','install','--frozen-lockfile','--ignore-scripts','--node-linker=hoisted',cwd=js,env=env)
    browser=BUILD/'browser'
    shutil.copytree(HERE/'browser',browser,dirs_exist_ok=True)
    run('npm','ci','--ignore-scripts','--no-audit','--no-fund',cwd=browser,env=env)

if __name__=='__main__':
    import platform
    if (platform.system(),platform.machine())!=('Darwin','arm64'): raise SystemExit('Requires Apple Silicon macOS')
    download()
    run('python3',HERE/'extract-pg-tools.py',CACHE/PG_WHEEL,CACHE/'pg-tools')
    if not (BUILD/NODE/'bin/node').exists(): run('tar','-xzf',CACHE/(NODE+'.tar.gz'),'-C',BUILD)
    env={**os.environ,'PATH':str(BUILD/NODE/'bin')+os.pathsep+os.environ['PATH']}
    prepare_js(env)
    if not (BUILD/'python/bin/python3').is_file(): run(HERE/'prepare-python.sh',env=env)
    else: run('uv','pip','sync','--require-hashes','--break-system-packages','--link-mode','copy','--python',BUILD/'python/bin/python3',HERE/'requirements.lock',env=env)
    print('Ready. Build with --node',BUILD/NODE/'bin/node')
