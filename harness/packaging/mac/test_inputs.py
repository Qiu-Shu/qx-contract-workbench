import hashlib
import json
from pathlib import Path
import struct
import tempfile
import unittest
from zipfile import ZipFile

from verify_inputs import inspect
from verify_python_inputs import artifacts, check_mach
from verify_wheels import verify


class Inputs(unittest.TestCase):
    def test_expected_manifest_and_wheel_targets(self):
        self.assertEqual(len(artifacts()), 118)
        metadata = json.loads(Path(__file__).with_name("inputs.json").read_text(encoding="utf8"))
        self.assertEqual({i["id"] for i in metadata}, {"electron","node","python","office"})
        self.assertTrue(all(i["url"].startswith("https://") and len(i["sha256"]) == 64 for i in metadata))

    def test_platform_specific_archive_hash_license_architecture(self):
        with tempfile.TemporaryDirectory() as work:
            file = Path(work) / "engine.zip"
            with ZipFile(file, "w") as archive:
                archive.writestr("engine", struct.pack("<II", 0xfeedfacf, 0x01000007))
                archive.writestr("license", "Synthetic fixture")
            item = dict(archive=file.name, binary="engine", license="license",
                        sha256=hashlib.sha256(file.read_bytes()).hexdigest())
            with self.assertRaisesRegex(ValueError, "arm64"):
                inspect(file,item)
            with self.assertRaisesRegex(ValueError, "checksum|SHA-256"):
                inspect(file,{**item,"sha256":"0"*64})
            with self.assertRaises(KeyError):
                inspect(file,{**item,"license":"missing"})

    def test_native_extension_and_incomplete_wheelhouse(self):
        with self.assertRaisesRegex(ValueError, "foreign"):
            check_mach(b"MZxx", "runtime")
        with self.assertRaisesRegex(ValueError, "architecture"):
            check_mach(struct.pack("<II",0xfeedfacf,0x01000007),"x86")
        self.assertTrue(check_mach(struct.pack(">III",0xcafebabe,1,0x0100000c)+bytes(16),"universal"))
        with tempfile.TemporaryDirectory() as work:
            with self.assertRaisesRegex(ValueError, "wheel set"):
                verify("scrapling",Path(work))


if __name__ == "__main__":
    unittest.main()
