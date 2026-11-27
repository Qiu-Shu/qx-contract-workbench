"""Validate the actual Developer ID, Team ID, timestamp and runtime flag of each staged executable/library."""
import argparse
import json
from pathlib import Path
import re
import subprocess


def identity(file):
    subprocess.run(["codesign","--verify","--strict",str(file)],check=True)
    details = subprocess.run(["codesign","--display","--verbose=4",str(file)],check=True,capture_output=True,text=True).stderr
    team = re.search(r"^TeamIdentifier=([A-Z0-9]+)$", details, re.M)
    if not (team and re.search(r"^Authority=Developer ID Application:", details, re.M)
            and re.search(r"^Timestamp=.+$", details, re.M) and re.search(r"flags=0x[0-9a-f]+\([^)]*runtime", details)):
        raise ValueError("Missing Developer ID / timestamp / hardened runtime: " + str(file))
    return team.group(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("app",type=Path)
    parser.add_argument("native",type=Path)
    args = parser.parse_args()
    team = identity(args.app)
    files = json.loads(args.native.read_text(encoding="utf8"))
    for relative in files:
        if identity(args.app / "Contents/Resources/workbench" / relative) != team:
            raise ValueError("Native binary has a different signing team: " + relative)
    print(f"Verified Developer ID, timestamp and hardened runtime on app and {len(files)} workbench native files")
