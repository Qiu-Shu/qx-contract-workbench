"""Build the small source-only packages on Apple Silicon and make a reusable hashed offline wheelhouse."""
import argparse
import email
import hashlib
from pathlib import Path
import platform
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
import zipfile
from verify_python_inputs import PIN
from verify_wheels import verify


def prepare(inputs, output):
    if sys.platform != "darwin" or platform.machine() != "arm64" or sys.version_info[:2] != (3, 12):
        raise SystemExit("Requires native macOS arm64 CPython 3.12")
    output.mkdir(parents=True, exist_ok=False)
    from importlib.metadata import version
    if version("setuptools") != "84.0.0":
        raise SystemExit("Prepare the build venv with the repository requirements-build.lock")
    for family in ("documents", "scrapling"):
        lock = Path(__file__).with_name(f"{family}-macos14-cp312.lock")
        dest = output / family
        with tempfile.TemporaryDirectory(dir=output) as work:
            staging = Path(work) / family
            staging.mkdir()
            local = Path(work) / "local-inputs.lock"
            source_pins = []
            for line in lock.read_text(encoding="utf8").splitlines():
                name, url, digest = PIN.fullmatch(line).groups()
                file = inputs / Path(urlsplit(url).path).name
                source_pins.append(f"{name} @ {file.as_uri()} --hash=sha256:{digest}")
            local.write_text("\n".join(source_pins) + "\n", encoding="utf8")
            subprocess.run([sys.executable, "-m", "pip", "wheel", "--isolated", "--no-deps", "--no-index",
                            "--no-build-isolation", "--require-hashes", "--wheel-dir", str(staging), "-r", str(local)], check=True)
            packages = []
            for wheel in sorted(staging.glob("*.whl")):
                with zipfile.ZipFile(wheel) as archive:
                    metadata, = [name for name in archive.namelist() if name.endswith(".dist-info/METADATA")]
                    record = email.message_from_bytes(archive.read(metadata))
                with wheel.open("rb") as source:
                    digest = hashlib.file_digest(source, "sha256").hexdigest()
                packages.append(f"{record['Name']}=={record['Version']} --hash=sha256:{digest}")
            if len(packages) != len(lock.read_text(encoding="utf8").splitlines()):
                raise ValueError("Wheelhouse is incomplete")
            (staging / "requirements.lock").write_text("\n".join(packages) + "\n", encoding="utf8")
            verify(family,staging)
            staging.rename(dest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.inputs.resolve(), args.output.resolve())
