"""Assemble the macOS ARM64 application from pinned, staged native dependencies."""
import argparse
import bz2
import hashlib
import json
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
HARNESS = HERE.parents[1]
ROOT = HARNESS.parent
BUILD = ROOT / '.local/mac-build'
OUTPUT = ROOT / 'dist/mac-arm64'
APP = OUTPUT / 'AI师兄法律助手平台.app'
APP_VERSION = json.loads((HARNESS / 'packaging/app-template.json').read_text())['version']
DMG = OUTPUT / f'AI师兄法律助手平台-{APP_VERSION}-arm64.dmg'
ELECTRON_SHA256 = 'ccd9ba800d39d403375211d8f8da528469ebae3213cce4ec72b42e4dcc847513'
RESTIC_SHA256 = '7be0a144ccc377880f294204aa271d76e4b79554b42a751151d425ce6ebac143'
OFFICE_SHA512 = '4a37979b26937af12ad93c4aeeb79bd6b842ad067840e5e65edfea1307d00f9171de8754d082f1dae89737e9e9852090f792c50b3ac49471a0bf673b6bcdb8ca'
AGENT_DESKTOP_ARCHIVE_SHA256 = '219813428bb1ad8decae172faed05c5964a2415170df402e2786ccfa6452ba82'
AGENT_DESKTOP_FILES = {
    'agent-desktop': 'dec75e0bba0d1f9b589bdb88188770ad1a199cde9e02cf0a5b94175491f738e9',
    'agent-desktop-macos-helper': '4a795a40ba7fc93b726b0834342f0225779c30d83e28f1f219db479860c38a78',
}
IGNORE = shutil.ignore_patterns('node_modules', '.git', '.local', '__pycache__', '*.pyc', '*.log', '.DS_Store', 'tests', '*.test.*', 'test_*.py')

def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)

def copy(src, dst):
    dst.parent.mkdir(parents=True, exist_ok=True)
    run('ditto', src, dst)

def verify(file, digest, algo='sha256'):
    with file.open('rb') as stream:
        if hashlib.file_digest(stream, algo).hexdigest() != digest:
            raise ValueError(f'{file.name} failed {algo} verification')

def prepare_app(node):
    if APP.exists():
        raise FileExistsError(f'Choose another clean output directory or move the old build: {APP}')
    zipfile = BUILD / 'cache/electron.darwin-arm64.zip'
    office = BUILD / 'cache/office.tgz'
    verify(zipfile, ELECTRON_SHA256)
    verify(office, OFFICE_SHA512, 'sha512')
    OUTPUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT) as tmp:
        extracted = Path(tmp)
        run('ditto','-x','-k',zipfile,extracted)
        contents = extracted / 'Electron.app/Contents'
        resources = contents / 'Resources'
        shutil.copy2(extracted / 'LICENSE',resources / 'ELECTRON-LICENSE.txt')
        shutil.copy2(extracted / 'LICENSES.chromium.html',resources)
        app = resources / 'app'
        app.mkdir()
        payload = resources / 'workbench'
        copy(BUILD/'js/node_modules', payload/'node_modules')
        office_dest = payload/'node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64'
        office_dest.mkdir(exist_ok=True)
        run('tar','-xzf', office,'--strip-components=1','-C',office_dest)
        copy(BUILD/'python',payload/'runtime/python')
        copy(node,payload/'runtime/node')
        copy(HARNESS/'packaging/LICENSE.node.txt',payload/'runtime/LICENSE.node.txt')
        refresh(contents,node)
        plist = contents/'Info.plist'
        with plist.open('rb') as stream: info=plistlib.load(stream)
        info.update(CFBundleIdentifier='cn.qunxing.harness.mac', CFBundleName='AI师兄法律助手平台',
                    CFBundleDisplayName='AI师兄法律助手平台',CFBundleVersion=APP_VERSION,
                    CFBundleShortVersionString=APP_VERSION)
        with plist.open('wb') as stream: plistlib.dump(info,stream)
        (resources/'default_app.asar').unlink(missing_ok=True)
        (extracted/'Electron.app').rename(APP)

def refresh(contents,node):
    resources = contents/'Resources'
    app = resources/'app'
    payload = resources/'workbench'
    if not (payload/'browser/node_modules/bb-browser/dist/cli.js').is_file():
        copy(BUILD/'browser/node_modules',payload/'browser/node_modules')
    restic_archive = BUILD/'cache/restic.mac.bz2'
    verify(restic_archive, RESTIC_SHA256)
    restic = payload/'runtime/restic'
    restic.write_bytes(bz2.decompress(restic_archive.read_bytes()))
    restic.chmod(0o755)
    for folder in ('bridge','plugins','legacy','workspace-seed'):
        shutil.copytree(HARNESS/folder,payload/folder,dirs_exist_ok=True,ignore=IGNORE)
    copy(HARNESS/'packaging/payload-config',payload/'config')
    copy(HERE/'case-memory-macos-arm64.lock',payload/'config/case-memory-macos-arm64.lock')
    for name in ('backup-settings.json','postgres-backup-runtime.json','skill-labels.zh-CN.json','tool-labels.zh-CN.json'):
        copy(HARNESS/'config'/name,payload/'config'/name)
    pg_config=json.loads((payload/'config/postgres-backup-runtime.json').read_text())
    pg_files=pg_config['darwinArm64']['files']
    for name in ('pg_controldata','pg_checksums','pg_waldump'):
        relative='bin/'+name
        file=BUILD/'cache/pg-tools'/relative
        verify(file,pg_files[relative])
        copy(file,payload/'runtime/postgres-backup'/relative)
    for name in ('media-source-registry.json','xiaohongshu-mcp-Apache-2.0.txt','restic-BSD-2-Clause.txt','Harness-MIT-LICENSE.txt','wechat-MIT-LICENSE.txt','wechat-tencent-MIT-LICENSE.txt'):
        copy(HARNESS/'sources'/name,payload/'sources'/name)
    copy(HARNESS/'scripts/prepare-content-watch.mjs',payload/'scripts/prepare-content-watch.mjs')
    for name in ('python-tool.py','component-install.py'):
        copy(HARNESS/'packaging'/name,payload/name)
    copy(HARNESS/'packaging/runtime-overrides',payload/'node_modules')
    for folder in ('desktop/integration','node_modules/@qunxing/desktop-session'):
        shutil.copytree(HARNESS/'desktop/integration',payload/folder,dirs_exist_ok=True,ignore=IGNORE)
    for src in (HARNESS/'desktop').iterdir():
        if src.suffix in ('.cjs','.js','.css','.html','.json') and src.is_file() and '.test.' not in src.name and not src.name.startswith('check_'):
            copy(src,app/src.name)
            copy(src,payload/'desktop-runner'/src.name)
    copy(HARNESS/'packaging/app-template.json',app/'package.json')
    for link, target in [(app/'node_modules','../workbench/node_modules'),(resources/'config','workbench/config')]:
        if not link.exists(): link.symlink_to(target, target_is_directory=True)
    desktop_archive=BUILD/'cache/agent-desktop-arm64.tgz'
    verify(desktop_archive,AGENT_DESKTOP_ARCHIVE_SHA256)
    tool_dir=payload/'tools/agent-desktop/1.2.0'
    tool_dir.mkdir(parents=True,exist_ok=True)
    run('tar','-xzf',desktop_archive,'-C',tool_dir,*AGENT_DESKTOP_FILES)
    for name,digest in AGENT_DESKTOP_FILES.items():
        verify(tool_dir/name,digest)
    copy(HARNESS/'sources/agent-desktop-Apache-2.0.txt',tool_dir/'LICENSE')
    run(node,HERE/'portable-config.cjs',payload/'config/portable.json')
    run(node,'-e',"const [root,p]=process.argv.slice(1);require(root+'/packaging/stage.cjs').copySkillLabels(root+'/config/skill-labels.zh-CN.json',p,[]);require(root+'/scripts/tool-labels.cjs').stageToolLabels(root,p,[]);", HARNESS,payload)
    run('xcrun','swiftc','-O',HERE/'credential.swift','-o',payload/'runtime/credential-helper')
    digest=hashlib.sha256()
    for directory in ('workspace-seed', 'config', 'desktop-runner', 'plugins'):
        for source in sorted((payload/directory).rglob('*')):
            if source.is_file() and source != payload/'config/initialization.json':
                digest.update(str(source.relative_to(payload)).encode()+b'\0')
                digest.update(hashlib.sha256(source.read_bytes()).digest())
    (payload/'config/initialization.json').write_text(json.dumps({'schema':1,'id':digest.hexdigest()}))
    run(node,'-e',"const r=require('module').createRequire(process.argv[1]);for(const s of ['@deepseek-ai/dsh/package.json','diff/package.json','@qunxing/desktop-session/package.json']) console.log(s,r(s).version)",payload/'package.json')

def check_payload():
    payload=APP/'Contents/Resources/workbench'
    verify(payload/'runtime/restic','06582569ff2f10e1935a6f12187c76db02f0bae99e6e54098f2cdc374766d768')
    desktop=payload/'tools/agent-desktop/1.2.0'
    for name,digest in AGENT_DESKTOP_FILES.items():
        verify(desktop/name,digest)
        run('codesign','--verify','--strict',desktop/name)
    run(desktop/'agent-desktop','--version')
    memory_lock=payload/'config/case-memory-macos-arm64.lock'
    if not memory_lock.is_file() or not memory_lock.read_bytes() or memory_lock.read_bytes()!=(HERE/memory_lock.name).read_bytes():
        raise ValueError('Missing or outdated macOS enhanced-memory lock')
    pinned={}
    for line in (HERE/'requirements.lock').read_text().splitlines():
        match=re.match(r'^(\S+?)==([^ ;\\]+)',line)
        if match: pinned[match[1]]=match[2]
    python=payload/'runtime/python/bin/python3'
    run(python,'-I','-B','-c',
        "import json,platform,sys; from importlib.metadata import version; "
        "assert sys.version_info[:3]==(3,12,13) and platform.machine()=='arm64'; "
        "p=json.loads(sys.argv[1]); assert all(version(name)==v for name,v in p.items()); "
        "from mcp.server.mcpserver import MCPServer; import docx,onnxruntime",json.dumps(pinned))

def disk_image():
    if DMG.exists(): raise FileExistsError(DMG)
    with tempfile.TemporaryDirectory(dir=OUTPUT) as folder:
        work=Path(folder)
        source=work/'contents'
        source.mkdir()
        candidate=work/'installer.dmg'
        copy(APP,source/APP.name)
        (source/'Applications').symlink_to('/Applications')
        run('hdiutil','create','-fs','HFS+','-format','UDZO','-volname','AI师兄法律助手平台','-srcfolder',source,candidate)
        run('hdiutil','verify',candidate)
        candidate.rename(DMG)

if __name__=='__main__':
    import platform
    if (platform.system(), platform.machine()) != ('Darwin','arm64'): raise SystemExit('Requires an Apple Silicon Mac')
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node',type=Path,default=shutil.which('node'))
    parser.add_argument('--output',type=Path,default=OUTPUT,help='Directory for the application and disk image')
    parser.add_argument('--refresh',action='store_true',help='Update the first-party code of this build')
    parser.add_argument('--dmg-only',action='store_true')
    parser.add_argument('--app-only',action='store_true')
    args=parser.parse_args()
    OUTPUT=args.output.resolve()
    APP=OUTPUT/APP.name
    DMG=OUTPUT/DMG.name
    if not args.dmg_only:
        if not args.node or not args.node.is_file(): raise SystemExit('Select a standalone Node 24.22.3 ARM64 binary with --node')
        run(args.node,'-e',"if(process.version!=='v24.22.3'||process.arch!=='arm64')process.exit(1)")
        if args.refresh: refresh(APP/'Contents',args.node)
        else: prepare_app(args.node)
        run('codesign','--force','--deep','--preserve-metadata=entitlements','--sign','-',APP)
        run('codesign','--verify','--deep','--strict',APP)
    check_payload()
    if not args.app_only: disk_image()
