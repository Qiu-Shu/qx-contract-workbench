"""Cache exact PyPI inputs and check native wheel contents without importing foreign binaries."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import re
import struct
import subprocess
import tempfile
from urllib.parse import urlsplit
from zipfile import ZipFile

PIN = re.compile(r"([\w.-]+) @ (https://files\.pythonhosted\.org/\S+) --hash=sha256:([a-f0-9]{64})")
ARM64 = 0x0100000C


def artifacts():
    result = {}
    for family in ("documents", "scrapling"):
        lock = Path(__file__).with_name(f"{family}-macos14-cp312.lock")
        for line in lock.read_text(encoding="utf8").splitlines():
            _, url, digest = PIN.fullmatch(line).groups()
            name = Path(urlsplit(url).path).name
            if name in result and result[name] != (url, digest):
                raise ValueError("Conflicting pin: " + name)
            result[name] = (url, digest)
    return result


def check_mach(header, name):
    magic = header[:4]
    if magic[:2] == b"MZ" or magic == b"\x7fELF":
        raise ValueError("Unexpected foreign native extension: " + name)
    if magic == b"\xcf\xfa\xed\xfe":
        if struct.unpack_from("<I", header, 4)[0] != ARM64:
            raise ValueError("Wrong Mach-O architecture: " + name)
    elif magic in (b"\xca\xfe\xba\xbe", b"\xca\xfe\xba\xbf"):
        count = struct.unpack_from(">I", header, 4)[0]
        stride = 20 if magic[-1] == 0xbe else 32
        if count > 32 or not any(struct.unpack_from(">I", header, 8 + i*stride)[0] == ARM64 for i in range(count)):
            raise ValueError("Universal binary lacks arm64: " + name)
    else:
        return False
    return True


def fetch_one(cache, item):
    name, (url, expected) = item
    target = cache / name
    with tempfile.TemporaryDirectory(dir=cache) as work:
        candidate = target if target.is_file() else Path(work) / name
        if candidate != target:
            subprocess.run(["curl","--fail","--silent","--show-error","--location","--retry","2","-o",str(candidate),url],check=True)
        with candidate.open("rb") as src:
            if hashlib.file_digest(src,"sha256").hexdigest() != expected:
                raise ValueError("Wrong PyPI artifact checksum: " + name)
        native = 0
        if name.endswith(".whl"):
            with ZipFile(candidate) as archive:
                for entry in archive.infolist():
                    if entry.is_dir() or not (entry.filename.endswith((".so",".dylib",".node")) or
                                               entry.filename.rsplit("/",1)[-1] in {"node","ffmpeg"}):
                        continue
                    with archive.open(entry) as src:
                        if not check_mach(src.read(2048), entry.filename):
                            raise ValueError("Unrecognized native extension: " + entry.filename)
                    native += 1
        if candidate != target:
            candidate.rename(target)
    return native


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache",type=Path)
    args = parser.parse_args()
    args.cache.mkdir(exist_ok=True,parents=True)
    inputs = artifacts()
    with ThreadPoolExecutor(max_workers=4) as pool:
        native = sum(pool.map(lambda item: fetch_one(args.cache,item), inputs.items()))
    print(f"{len(inputs)} verified PyPI archives, {native} Mach-O arm64 native extension/executable members")
