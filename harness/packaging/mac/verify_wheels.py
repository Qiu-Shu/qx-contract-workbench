"""Check an offline wheelhouse against the checked-in platform pins before use."""
import argparse
import email
import hashlib
from pathlib import Path
import re
from urllib.parse import urlsplit
import zipfile

from verify_python_inputs import PIN


def verify(family, directory):
    pinned = {}
    for line in Path(__file__).with_name(f"{family}-macos14-cp312.lock").read_text(encoding="utf8").splitlines():
        name, url, digest = PIN.fullmatch(line).groups()
        pinned[name] = (Path(urlsplit(url).path).name, digest)
    result = []
    for wheel in sorted(directory.glob("*.whl")):
        with zipfile.ZipFile(wheel) as archive:
            metadata, = [p for p in archive.namelist() if p.endswith(".dist-info/METADATA")]
            record = email.message_from_bytes(archive.read(metadata))
        name = re.sub(r"[-_.]+","-",record["Name"]).lower()
        filename, expected = pinned.pop(name)
        with wheel.open("rb") as f:
            digest = hashlib.file_digest(f,"sha256").hexdigest()
        if filename.endswith(".whl"):
            if wheel.name != filename or expected != digest:
                raise ValueError("Wheel differs from pinned upstream: " + name)
        elif not (name == "odfpy" and filename == f"odfpy-{record['Version']}.tar.gz" and wheel.name.endswith("-none-any.whl")):
            raise ValueError("Unexpected local build: " + name)
        result.append(f"{record['Name']}=={record['Version']} --hash=sha256:{digest}")
    if pinned or result != (directory / "requirements.lock").read_text(encoding="utf8").splitlines():
        raise ValueError("Offline wheel set or installation lock differs from expected inputs")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory",type=Path)
    args = parser.parse_args()
    for family in ("documents","scrapling"):
        print(family,len(verify(family, args.directory / family)))
