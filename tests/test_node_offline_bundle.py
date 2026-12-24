"""Portable tests; Windows dependency smoke needs real Windows x64."""
import base64
import hashlib
import io
import json
import sys
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/validation"))
import node_offline_bundle as bundle


def sri(data):
    return "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()


def tarball(contents):
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode="w:gz") as archive:
        for name, data in contents.items():
            entry = tarfile.TarInfo(name)
            entry.size = len(data)
            archive.addfile(entry, io.BytesIO(data))
    return stream.getvalue()


def create_fixture(root):
    desktop = root / "desktop"
    desktop.mkdir()
    target_version = "38.8.6"
    electron_zip = io.BytesIO()
    with zipfile.ZipFile(electron_zip, "w") as z:
        z.writestr("electron.exe", b"fixture")
        z.writestr("version", target_version)
    electron_zip = electron_zip.getvalue()
    sha = hashlib.sha256(electron_zip).hexdigest()
    packages = {
        "node_modules/electron": tarball({
            "package/package.json": b'{"name":"electron","version":"38.8.6","scripts":{"postinstall":"node install.js"}}',
            "package/checksums.json": json.dumps({f"electron-v{target_version}-win32-x64.zip": sha}).encode(),
        }),
        "node_modules/native-win": tarball({"package/package.json": b'{"name":"native-win","version":"1.0.0"}'}),
        "node_modules/native-linux": tarball({"package/package.json": b'{"name":"native-linux","version":"1.0.0"}'}),
    }
    rows = {"": {"name": "fixture", "version": "1.0.0"}}
    for name, data in packages.items():
        key = name.split("/")[-1]
        version = target_version if key == "electron" else "1.0.0"
        item = {"version": version, "resolved": f"https://registry.npmjs.org/{key}/-/{key}-{version}.tgz", "integrity": sri(data)}
        if key == "electron":
            item["hasInstallScript"] = True
        else:
            item.update(optional=True, os=["win32" if key == "native-win" else "linux"], cpu=["x64"])
        rows[name] = item
    (desktop / "package.json").write_text('{"name":"fixture","version":"1.0.0","private":true}')
    (desktop / "package-lock.json").write_text(json.dumps({"lockfileVersion": 3, "packages": rows}))
    _, plan, version, _ = bundle.artifact_plan(desktop)
    files = {a["name"]: next(data for name, data in packages.items() if rows[name]["resolved"] == a["url"]) for a in plan}
    files["electron.zip"] = electron_zip
    files["manifest.json"] = json.dumps(bundle.manifest_for(desktop, plan, version, sha)).encode()
    return desktop, files


def archive_fixture(root, files):
    path = root / "offline.zip"
    with zipfile.ZipFile(path, "w") as z:
        for name, value in files.items():
            z.writestr(name, value)
    work = root / "import"
    work.mkdir()
    return path, work


class OfflineBundleTests(unittest.TestCase):
    def test_prepare_reuses_only_verified_explicit_electron_zip(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            _, plan, _, _ = bundle.artifact_plan(desktop)
            by_url = {a["url"]: files[a["name"]] for a in plan}
            official = root / "electron.zip"
            official.write_bytes(files["electron.zip"])
            work = root / "downloads"
            work.mkdir()
            output = root / "prepared.zip"
            def fetch(url, destination, _proxy):
                destination.write_bytes(by_url[url])
            with patch.object(bundle, "download", side_effect=fetch) as downloads:
                bundle.make_bundle(desktop, output, work, electron_archive=official)
            self.assertEqual(downloads.call_count, len(plan))
            imported = root / "import"
            imported.mkdir()
            self.assertEqual(bundle.import_bundle(desktop, output, imported)[2], "38.8.6")
            official.write_bytes(b"tampered")
            work = root / "bad-downloads"
            work.mkdir()
            with patch.object(bundle, "download", side_effect=fetch):
                with self.assertRaisesRegex(bundle.BundleError, "Provided Electron ZIP SHA256"):
                    bundle.make_bundle(desktop, root / "bad.zip", work, electron_archive=official)
            self.assertFalse((root / "bad.zip").exists())

    def test_platform_and_manifest(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            path, work = archive_fixture(root, files)
            packages, artifacts, version = bundle.import_bundle(desktop, path, work)
            self.assertEqual(set(packages), {"node_modules/electron", "node_modules/native-win"})
            self.assertEqual(len(artifacts), 2)
            self.assertEqual(version, "38.8.6")
            self.assertFalse((work / "manifest.json").exists())

    def test_missing_optional_win_is_not_pass(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            _, plan, _, _ = bundle.artifact_plan(desktop)
            del files[next(x["name"] for x in plan if "native-win" in x["url"])]
            path, work = archive_fixture(root, files)
            with self.assertRaises(bundle.BundleError) as error:
                bundle.import_bundle(desktop, path, work)
            self.assertEqual(error.exception.code, "cache_miss")

    def test_tampered_tarball_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            first = next(x for x in files if x.startswith("tarballs"))
            files[first] += b"tamper"
            path, work = archive_fixture(root, files)
            with self.assertRaisesRegex(bundle.BundleError, "SHA512"):
                bundle.import_bundle(desktop, path, work)

    def test_tampered_electron_and_manifest_rejected_even_if_attacker_updates_hash(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            files["electron.zip"] += b"tamper"
            manifest = json.loads(files["manifest.json"])
            manifest["electron_sha256"] = hashlib.sha256(files["electron.zip"]).hexdigest()
            files["manifest.json"] = json.dumps(manifest).encode()
            path, work = archive_fixture(root, files)
            with self.assertRaisesRegex(bundle.BundleError, "Electron ZIP SHA256"):
                bundle.import_bundle(desktop, path, work)

    def test_manifest_is_bound_to_exact_lock_bytes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            with (desktop / "package-lock.json").open("a") as file:
                file.write("\n")
            path, work = archive_fixture(root, files)
            with self.assertRaisesRegex(bundle.BundleError, "identity mismatch"):
                bundle.import_bundle(desktop, path, work)

    def test_unexpected_zip_path_and_config_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            files["../secret.txt"] = b"ignored"
            path, work = archive_fixture(root, files)
            with self.assertRaisesRegex(bundle.BundleError, "Unexpected/unsafe"):
                bundle.import_bundle(desktop, path, work)
            self.assertFalse((root / "secret.txt").exists())

    def test_unreviewed_install_script_in_lock_is_blocked(self):
        with tempfile.TemporaryDirectory() as temp:
            desktop, _ = create_fixture(Path(temp))
            lock = bundle.load_json(desktop / "package-lock.json")
            lock["packages"]["node_modules/native-win"]["hasInstallScript"] = True
            (desktop / "package-lock.json").write_text(json.dumps(lock))
            with self.assertRaisesRegex(bundle.BundleError, "Unreviewed"):
                bundle.artifact_plan(desktop)

    def test_private_registry_and_non_registry_artifacts_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            desktop, _ = create_fixture(Path(temp))
            lock = bundle.load_json(desktop / "package-lock.json")
            lock["packages"]["node_modules/native-win"]["resolved"] = "https://token@example.invalid/package.tgz"
            (desktop / "package-lock.json").write_text(json.dumps(lock))
            with self.assertRaisesRegex(bundle.BundleError, "public npm"):
                bundle.artifact_plan(desktop)

    def test_optional_package_missing_after_npm_success_fails_closed(self):
        with tempfile.TemporaryDirectory() as temp:
            desktop, _ = create_fixture(Path(temp))
            packages = bundle.target_packages(desktop)
            folder = desktop / "node_modules/electron"
            folder.mkdir(parents=True)
            (folder / "package.json").write_text('{"version":"38.8.6","scripts":{"postinstall":"node install.js"}}')
            with self.assertRaisesRegex(bundle.BundleError, "native-win"):
                bundle.audit_installed(desktop, packages)
            folder = desktop / "node_modules/native-win"
            folder.mkdir()
            (folder / "package.json").write_text('{"version":"1.0.0","scripts":{"postinstall":"download"}}')
            with self.assertRaisesRegex(bundle.BundleError, "Unreviewed installed"):
                bundle.audit_installed(desktop, packages)

    def test_ci_commands_disable_network_fetch_and_arbitrary_lifecycle(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            desktop, files = create_fixture(root)
            path, work = archive_fixture(root, files)
            with patch.object(bundle, "run_command", side_effect=["", bundle.BundleError("cache_miss", "fixture")]) as runner:
                with self.assertRaises(bundle.BundleError):
                    bundle.install_bundle(desktop, path, work, ["node", "npm-cli.js"], {"HTTP_PROXY": "secret"}, native=False)
            self.assertEqual(runner.call_count, 2)
            for call in runner.call_args_list:
                args, _, env = call.args[:3]
                self.assertIn("--offline", args)
                self.assertIn("--fetch-retries=0", args)
                self.assertIn("--ignore-scripts", args)
                self.assertNotIn("HTTP_PROXY", env)
            self.assertIn("ci", runner.call_args.args[0])
            self.assertIn("--include=optional", runner.call_args.args[0])


if __name__ == "__main__":
    unittest.main()
