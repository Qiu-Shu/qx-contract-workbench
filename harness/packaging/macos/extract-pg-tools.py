"""Extract the three read-only PostgreSQL verification tools from the pinned pg0 wheel."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import zipfile
import zlib

pin_file = Path(__file__).resolve().parents[2] / 'config/postgres-backup-runtime.json'
pin = json.loads(pin_file.read_bytes())['darwinArm64']


def extract(wheel, destination):
    raw = wheel.read_bytes()
    if hashlib.sha256(raw).hexdigest() != pin['wheelSha256']:
        raise ValueError('Unexpected pg0 wheel digest')
    with zipfile.ZipFile(io.BytesIO(raw)) as package:
        pg0 = package.read('pg0/bin/pg0')
    if hashlib.sha256(pg0).hexdigest() != pin['pg0Sha256']:
        raise ValueError('Unexpected pg0 binary digest')
    # pg0 embeds multiple tar.gz bundles; read only exact, independently hashed members.
    for match in re.finditer(b'\x1f\x8b\x08', pg0):
        try:
            stream = zlib.decompress(pg0[match.start():], wbits=31)
            archive = tarfile.open(fileobj=io.BytesIO(stream))
        except (zlib.error, tarfile.TarError):
            continue
        with archive:
            names = archive.getnames()
            prefix = 'postgresql-18.1.0-aarch64-apple-darwin/'
            if prefix+'bin/pg_controldata' not in names:
                continue
            for name, digest in pin['files'].items():
                content = archive.extractfile(prefix+name).read()
                if hashlib.sha256(content).hexdigest() != digest:
                    raise ValueError('Unexpected digest for '+name)
                out = destination / name
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(content)
                out.chmod(0o755)
            return
    raise ValueError('PostgreSQL 18.1.0 ARM64 archive is missing')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('wheel', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    extract(args.wheel, args.destination)
