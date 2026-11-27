"""Inspect packaged Mach-O architecture or compare a bundle before/after a native acceptance run."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

MACH = {bytes.fromhex(value) for value in ("feedfacf","cffaedfe","feedface","cefaedfe","cafebabe","bebafeca","cafebabf","bfbafeca")}


def inspect(root, hashes=False):
    manifest, native = {}, []
    root = root.resolve(strict=True)
    for directory, dirs, files in os.walk(root, followlinks=False):
        for name in sorted(dirs + files):
            path = Path(directory) / name
            rel = path.relative_to(root).as_posix()
            mode = path.lstat().st_mode
            if stat.S_ISLNK(mode):
                if not path.resolve(strict=True).is_relative_to(root):
                    raise ValueError("Link escapes bundle: " + rel)
                value = os.readlink(path)
                if os.path.isabs(value):
                    raise ValueError("Non-relocatable link: " + rel)
            elif stat.S_ISREG(mode):
                with path.open("rb") as source:
                    magic = source.read(4)
                    if magic[:2] == b"MZ" or magic == b"\x7fELF":
                        raise ValueError("Foreign executable: " + rel)
                    if magic in MACH:
                        subprocess.run(["lipo", "-verify_arch", "arm64", str(path)], check=True)
                        native.append(rel)
                    if hashes:
                        source.seek(0)
                        value = hashlib.file_digest(source, "sha256").hexdigest()
                    else:
                        value = None
            elif stat.S_ISDIR(mode):
                value = None
            else:
                raise ValueError("Unexpected bundle file type: " + rel)
            if hashes:
                manifest[rel] = [stat.S_IMODE(mode), value]
    return manifest, sorted(native)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("action", choices=["native","stamp","check"])
    parser.add_argument("record", type=Path)
    args = parser.parse_args()
    root = args.root.resolve(strict=True)
    if args.record.resolve().is_relative_to(root):
        raise SystemExit("Keep the audit record outside the bundle")
    manifest, native = inspect(root, args.action != "native")
    if not native:
        raise SystemExit("No native code found")
    if args.action == "check":
        if manifest != json.loads(args.record.read_text(encoding="utf8")):
            raise SystemExit("Bundle contents, links or permissions changed")
    else:
        with args.record.open("x", encoding="utf8") as output:
            json.dump(native if args.action == "native" else manifest, output, sort_keys=True)
    print(f"{args.action}: {len(native)} arm64 native files")
