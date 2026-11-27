"""Refresh native inputs after resolving documents.in/scrapling.in with uv for CPython 3.12, macOS 14 arm64."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import urllib.parse
import subprocess

from packaging.tags import compatible_tags, cpython_tags, mac_platforms
from packaging.utils import parse_wheel_filename

platforms = list(mac_platforms((14, 0), "arm64"))
tags = [*cpython_tags((3, 12), abis=["cp312"], platforms=platforms),
        *compatible_tags((3, 12), interpreter="cp312", platforms=platforms)]
ranks = {tag: index for index, tag in enumerate(tags)}


def select(pin):
    name, version = pin.split("==")
    url = f"https://pypi.org/pypi/{name}/{version}/json"
    result = subprocess.run(["curl", "--fail", "--silent", "--show-error", "--retry", "2",
                             "--max-time", "60", url], check=True, capture_output=True)
    artifacts = json.loads(result.stdout)["urls"]
    candidates = []
    for item in artifacts:
        if item["yanked"]:
            continue
        if item["packagetype"] == "bdist_wheel":
            matches = [ranks[tag] for tag in parse_wheel_filename(item["filename"])[3] if tag in ranks]
            if matches:
                candidates.append((min(matches), item))
        elif item["packagetype"] == "sdist":
            candidates.append((len(tags), item))
    if not candidates:
        raise ValueError("No macOS arm64 source or compatible wheel for " + pin)
    chosen = min(candidates, key=lambda candidate: (candidate[0], candidate[1]["filename"]))[1]
    artifact = chosen["url"]
    if urllib.parse.urlsplit(artifact).netloc != "files.pythonhosted.org":
        raise ValueError("Unexpected source " + artifact)
    return f"{name} @ {artifact} --hash=sha256:{chosen['digests']['sha256']}"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("resolved", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    pins = [line for line in args.resolved.read_text(encoding="utf8").splitlines() if line and not line.startswith("#")]
    with ThreadPoolExecutor(max_workers=8) as pool:
        lines = list(pool.map(select, pins))
    args.output.write_text("\n".join(lines) + "\n", encoding="utf8")
    print(f"{len(lines)} pinned PyPI artifacts in {args.output.name}")
