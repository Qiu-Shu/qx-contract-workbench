"""Verify pinned Darwin inputs without executing downloaded code. Python 3.11+."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import struct
import tarfile
import tempfile
import urllib.request
import zipfile


def verify_arm64(header):
    # All four pinned standalone executables are little-endian, thin 64-bit Mach-O.
    if len(header) < 8 or struct.unpack("<II", header[:8]) != (0xFEEDFACF, 0x0100000C):
        raise ValueError("Expected a native arm64 Mach-O executable")


def inspect(file, item):
    with file.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != item["sha256"]:
            raise ValueError("SHA-256 mismatch: " + item["archive"])
    if item["archive"].endswith(".zip"):
        with zipfile.ZipFile(file) as archive:
            archive.getinfo(item["license"])
            with archive.open(item["binary"]) as binary:
                verify_arm64(binary.read(8))
    else:
        with tarfile.open(file, "r:gz") as archive:
            archive.getmember(item["license"])
            with archive.extractfile(item["binary"]) as binary:
                verify_arm64(binary.read(8))


def verify(cache, fetch):
    cache.mkdir(parents=True, exist_ok=True)
    for item in json.loads(Path(__file__).with_name("inputs.json").read_text(encoding="utf8")):
        file = cache / item["archive"]
        if not file.exists() and fetch:
            with tempfile.TemporaryDirectory(dir=cache) as directory:
                partial = Path(directory) / "archive"
                req = urllib.request.Request(item["url"], headers={"User-Agent": "QX-mac-release"})
                with urllib.request.urlopen(req, timeout=180) as response, partial.open("xb") as dest:
                    shutil.copyfileobj(response, dest)
                inspect(partial, item)
                partial.replace(file)
        else:
            inspect(file, item)
        print(item["id"], item["version"], "Mach-O arm64", item["sha256"], flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cache", type=Path)
    parser.add_argument("--fetch", action="store_true")
    args = parser.parse_args()
    verify(args.cache, args.fetch)
