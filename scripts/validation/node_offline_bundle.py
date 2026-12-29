"""Prepare/import *public*, lock-pinned Windows x64 Node dependencies.

A bundle contains tarballs, a verified Electron release ZIP and a manifest,
never node_modules, user cache indexes, profile, config or logs. No package
lifecycle script runs during npm ci; the reviewed local effects of the current
lock's install scripts are applied and checked explicitly.
"""
from __future__ import annotations

import argparse
import base64
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
import zipfile

import windows_p0_validation as p0

ROOT = Path(__file__).resolve().parents[2]
TARGET = {"os": "win32", "cpu": "x64"}
MAX_ARTIFACT = 512 * 1024**2
MAX_BUNDLE = 3 * 1024**3
# Fail closed if a later lock introduces *any* new lifecycle effects.
REVIEWED_SCRIPTS = {
    "node_modules/electron": ("38.8.6", {"postinstall": "node install.js"}),
    "node_modules/electron-winstaller": ("5.4.0", {"install": "node ./script/select-7z-arch.js"}),
    "node_modules/esbuild": ("0.28.2", {"postinstall": "node install.js"}),
    # Its darwin-only install script is never selected for Windows.
}
LIFECYCLE = {"preinstall", "install", "postinstall", "prepare", "prepublish", "prepublishOnly"}


class BundleError(RuntimeError):
    def __init__(self, code, detail):
        super().__init__(detail)
        self.code = code


def fail(code, detail):
    raise BundleError(code, detail)


def filehash(path, algorithm="sha256"):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, algorithm).digest()


def load_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def applies(values, token):
    if not values:
        return True
    if not isinstance(values, list) or not all(isinstance(x, str) for x in values):
        fail("lock_invalid", "Unsupported architecture constraint")
    positives = {x for x in values if not x.startswith("!")}
    return "!" + token not in values and (not positives or token in positives)


def target_packages(desktop):
    """Return all compatible locked entries (even matching optional entries).
    An optional package deliberately excluded by OS/CPU excludes its subtree.
    Do not silently drop matching optional dependencies.
    """
    lock = load_json(desktop / "package-lock.json")
    pkgs = lock.get("packages")
    if lock.get("lockfileVersion") != 3 or not isinstance(pkgs, dict) or "" not in pkgs:
        fail("lock_invalid", "Expected npm lockfileVersion 3 package graph")
    allowed = {}
    for name, item in sorted(pkgs.items(), key=lambda kv: (kv[0].count("/"), kv[0])):
        if not name:
            continue
        if not re.fullmatch(r"(?:node_modules/(?:@[a-zA-Z0-9_.-]+/)?[a-zA-Z0-9_.-]+/)*node_modules/(?:@[a-zA-Z0-9_.-]+/)?[a-zA-Z0-9_.-]+", name) or any(part in {".", ".."} for part in name.split("/")):
            fail("lock_invalid", "Unsupported package path")
        parent = name.rsplit("/node_modules/", 1)[0] if "/node_modules/" in name else None
        if parent and parent not in allowed:
            if item.get("optional") or (pkgs.get(parent) or {}).get("optional"):
                continue
            fail("lock_invalid", "Missing required ancestor")
        compatible = applies(item.get("os"), TARGET["os"]) and applies(item.get("cpu"), TARGET["cpu"])
        # libc tags describe Linux; on Windows they are not applicable.
        if item.get("libc") and compatible:
            fail("lock_invalid", "Unexpected libc restriction on Windows-compatible lock entry")
        if not compatible:
            if not item.get("optional"):
                fail("lock_invalid", "Required dependency is incompatible with Windows x64")
            continue
        if item.get("link") or item.get("inBundle") or not isinstance(item.get("version"), str):
            fail("lock_invalid", "Unsupported local/link/bundled dependency")
        url = item.get("resolved", "")
        parsed = urllib.parse.urlsplit(url)
        if (parsed.scheme != "https" or parsed.netloc != "registry.npmjs.org" or parsed.query or parsed.fragment
                or not parsed.path.endswith(".tgz") or re.search(r"[\x00-\x20\\]", url)):
            fail("lock_invalid", "Expected public npm registry tarball URL in lock")
        integrity = item.get("integrity", "")
        if not re.fullmatch(r"sha512-[A-Za-z0-9+/]{86}==", integrity):
            fail("lock_invalid", "Expected exact sha512 SRI for locked tarball")
        if item.get("hasInstallScript") and (name not in REVIEWED_SCRIPTS or item["version"] != REVIEWED_SCRIPTS[name][0]):
            fail("unreviewed_lifecycle", "Unreviewed Windows install lifecycle: " + name)
        allowed[name] = item
    root = load_json(desktop / "package.json")
    if LIFECYCLE & set(root.get("scripts", {})):
        fail("unreviewed_lifecycle", "Unreviewed root package lifecycle")
    return allowed


def artifact_plan(desktop):
    packages = target_packages(desktop)
    by_url = {}
    for item in packages.values():
        url, sri = item["resolved"], item["integrity"]
        if url in by_url and by_url[url] != sri:
            fail("lock_invalid", "Conflicting tarball integrity")
        by_url[url] = sri
    artifacts = [
        {"name": f"tarballs/{index:04d}.tgz", "url": url, "integrity": sri}
        for index, (url, sri) in enumerate(sorted(by_url.items()))
    ]
    electron = packages.get("node_modules/electron")
    if not electron:
        fail("lock_invalid", "Electron missing from lock")
    electron_tar = next(a["name"] for a in artifacts if a["url"] == electron["resolved"])
    return packages, artifacts, electron["version"], electron_tar


def verify_sri(path, sri):
    actual = "sha512-" + base64.b64encode(filehash(path, "sha512")).decode("ascii")
    if actual != sri:
        fail("dependency_input_or_integrity", "Locked tarball SHA512 mismatch: " + Path(path).name)


def electron_sha(tar_path, version):
    try:
        with tarfile.open(tar_path, "r:gz") as archive:
            member = archive.getmember("package/checksums.json")
            if not member.isfile() or member.size > 1024**2:
                fail("dependency_input_or_integrity", "Invalid Electron checksum record")
            checksums = json.load(archive.extractfile(member))
        expected = checksums[f"electron-v{version}-win32-x64.zip"]
        if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
            fail("dependency_input_or_integrity", "Invalid Electron SHA256 in locked package")
        return expected
    except (OSError, KeyError, ValueError, tarfile.TarError) as exc:
        fail("dependency_input_or_integrity", "Missing Electron checksum in verified package: " + type(exc).__name__)


def manifest_for(desktop, artifacts, version, sha):
    return {"schema": 1, "target": TARGET,
            "package_json_sha256": filehash(desktop / "package.json").hex(),
            "package_lock_sha256": filehash(desktop / "package-lock.json").hex(),
            "electron_version": version, "electron_sha256": sha,
            "artifact_count": len(artifacts)}


class PublicRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urllib.parse.urlsplit(newurl)
        if (target.scheme != "https" or target.netloc not in
                {"registry.npmjs.org", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"}):
            fail("network", "Unexpected public dependency redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def download(url, destination, allow_proxy):
    # Only explicit download proxy opt-in, no npm config/auth/cookies.
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler() if allow_proxy else urllib.request.ProxyHandler({}),
        PublicRedirect())
    try:
        with opener.open(urllib.request.Request(url, headers={"User-Agent": "LCA-P0-Offline/1"}), timeout=60) as response, destination.open("xb") as out:
            total = 0
            while chunk := response.read(1024**2):
                total += len(chunk)
                if total > MAX_ARTIFACT:
                    fail("dependency_input_or_integrity", "Dependency exceeds size limit")
                out.write(chunk)
    except (OSError, urllib.error.URLError):
        # No proxy credentials, local paths or internal diagnostics in summary.
        fail("network", "Public dependency download failed")


def make_bundle(desktop, output, work, allow_proxy=False, electron_archive=None):
    packages, artifacts, version, electron_tar = artifact_plan(desktop)
    (work / "tarballs").mkdir()
    def fetch(item):
        dest = work / item["name"]
        print("Fetching " + item["name"], flush=True)
        download(item["url"], dest, allow_proxy)
        verify_sri(dest, item["integrity"])
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=12)
    pending = [pool.submit(fetch, item) for item in artifacts]
    try:
        for job in concurrent.futures.as_completed(pending):
            job.result()
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    sha = electron_sha(work / electron_tar, version)
    electron_zip = work / "electron.zip"
    if electron_archive:
        if electron_archive.stat().st_size > MAX_ARTIFACT or filehash(electron_archive).hex() != sha:
            fail("dependency_input_or_integrity", "Provided Electron ZIP SHA256 mismatch")
        shutil.copyfile(electron_archive, electron_zip)
    else:
        print("Fetching official Electron Windows x64 ZIP", flush=True)
        download(f"https://github.com/electron/electron/releases/download/v{version}/electron-v{version}-win32-x64.zip",
                 electron_zip, allow_proxy)
    if filehash(electron_zip).hex() != sha:
        fail("dependency_input_or_integrity", "Official Electron ZIP SHA256 mismatch")
    manifest = manifest_for(desktop, artifacts, version, sha)
    with zipfile.ZipFile(output, "x", zipfile.ZIP_STORED) as archive:
        archive.writestr("manifest.json", json.dumps(manifest, sort_keys=True))
        for item in artifacts:
            archive.write(work / item["name"], item["name"])
        archive.write(electron_zip, "electron.zip")
    return manifest


def import_bundle(desktop, bundle, work):
    packages, artifacts, version, electron_tar = artifact_plan(desktop)
    names = {"manifest.json", "electron.zip", *(a["name"] for a in artifacts)}
    with zipfile.ZipFile(bundle) as archive:
        entries = archive.infolist()
        actual_names = [entry.filename for entry in entries]
        missing = names - set(actual_names)
        if missing:
            fail("cache_miss", f"Offline bundle missing {len(missing)} locked artifact(s)")
        if (set(actual_names) != names or len(entries) != len(names)
                or any(entry.is_dir() or entry.file_size > MAX_ARTIFACT or entry.flag_bits & 1 or
                       (entry.external_attr >> 16) & 0o170000 == 0o120000 for entry in entries)
                or sum(entry.file_size for entry in entries) > MAX_BUNDLE):
            fail("dependency_input_or_integrity", "Unexpected/unsafe offline bundle entries")
        if archive.getinfo("manifest.json").file_size > 8192:
            fail("dependency_input_or_integrity", "Oversized manifest")
        manifest = json.loads(archive.read("manifest.json"))
        if not isinstance(manifest, dict):
            fail("dependency_input_or_integrity", "Invalid manifest")
        expected = manifest_for(desktop, artifacts, version, manifest.get("electron_sha256"))
        if manifest != expected:
            fail("dependency_input_or_integrity", "Bundle lock/package/target identity mismatch")
        # Extract only exact expected names into new temporary directory.
        (work / "tarballs").mkdir()
        for name in sorted(names - {"manifest.json"}):
            with archive.open(name) as source, (work / name).open("xb") as destination:
                shutil.copyfileobj(source, destination)
    for item in artifacts:
        verify_sri(work / item["name"], item["integrity"])
    sha = electron_sha(work / electron_tar, version)
    if manifest["electron_sha256"] != sha or filehash(work / "electron.zip").hex() != sha:
        fail("dependency_input_or_integrity", "Electron ZIP SHA256 mismatch")
    return packages, artifacts, version


def npm_tools():
    node = shutil.which("node")
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not node or not npm:
        fail("environment", "Node 22.12+ with npm required")
    candidates = [Path(npm).parent / "node_modules/npm/bin/npm-cli.js",
                  Path(node).parent / "node_modules/npm/bin/npm-cli.js",
                  Path(npm).resolve()]
    cli = next((p for p in candidates if p.is_file() and p.name == "npm-cli.js"), None)
    if cli is None:
        fail("environment", "Could not locate npm-cli.js")
    return [node, str(cli)]


def run_command(args, cwd, env, timeout=300, parent_job=False):
    if os.name == "nt" and not parent_job:
        sys.path.insert(0, str(ROOT))
        from agent.tools.windows_job import WindowsJob
        job = proc = None
        try:
            proc = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    creationflags=subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP | 4)
            job = WindowsJob(proc.pid)
            job.resume(proc.pid)
            output, _ = proc.communicate(timeout=timeout)
        finally:
            if job:
                try:
                    job.terminate_and_wait_sync()
                    if not job.last_cleanup.get("confirmed_exit") or job.last_cleanup.get("active_processes") != 0:
                        fail("cleanup_unconfirmed", "Offline validation Job cleanup unconfirmed")
                finally:
                    job.close()
            elif proc:
                proc.kill()
                proc.wait(timeout=5)
    elif os.name != "nt":
        proc = subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            output, _ = proc.communicate(timeout=timeout)
        finally:
            # communicate() may already have reaped a successful subprocess.
            # Never signal a process group by stale PID after root exit; the
            # known npm fixture runs no package lifecycle scripts.
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait(timeout=5)
    else:
        # Called under the runner's already-owned, kill-on-close Job.
        proc = subprocess.run(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
        output = proc.stdout
    text = output.decode("utf-8", errors="replace")
    if proc.returncode != 0:
        print(p0.redact(text, [(str(cwd), "<isolated>"), (str(Path.home()), "<profile>")])[-4000:], flush=True)
        fail("cache_miss" if re.search(r"ENOTCACHED|only-if-cached", text, re.I) else "install_or_cleanup",
             "Offline dependency subprocess failed")
    return text


def audit_installed(desktop, packages):
    # npm ci may omit optional dependencies without failing; do not accept that.
    missing = []
    for name, item in packages.items():
        folder = desktop / name
        try:
            installed = load_json(folder / "package.json")
        except (OSError, ValueError):
            missing.append(name)
            continue
        if installed.get("version") != item["version"]:
            fail("dependency_input_or_integrity", "Installed version differs from lock: " + name)
        scripts = installed.get("scripts", {})
        # npm dependencies only run these three lifecycle scripts; prepare
        # scripts run for git/local dependencies (prohibited by the lock audit).
        actual = {key: scripts[key] for key in ("preinstall", "install", "postinstall") if key in scripts}
        expected = REVIEWED_SCRIPTS.get(name, (None, {}))[1]
        if actual != expected or ((folder / "binding.gyp").exists() and not actual):
            fail("unreviewed_lifecycle", "Unreviewed installed lifecycle: " + name)
    if missing:
        fail("cache_miss", "Missing compatible locked packages: " + ", ".join(missing[:20]) + f" ({len(missing)} total)")


def install_bundle(desktop, bundle, work, npm, env, native, parent_job=False):
    packages, artifacts, version = import_bundle(desktop, bundle, work)
    # populate fresh cache using npm's own public cache add; no requests needed.
    cache = work / "npm-cache"
    offline = ["--offline", "--fetch-retries=0", "--no-audit", "--no-fund", "--ignore-scripts", "--cache", str(cache)]
    env = {k: v for k, v in env.items() if k.upper() not in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}}
    # npm --offline controls its own fetchers, ignore-scripts prevents dependency
    # scripts from defeating it (esbuild has a direct-download fallback).
    env.update(NPM_CONFIG_OFFLINE="true", NPM_CONFIG_FETCH_RETRIES="0",
               NPM_CONFIG_CACHE=str(cache), ELECTRON_SKIP_BINARY_DOWNLOAD="1")
    if native and run_command([npm[0], "-p", "process.platform+'-'+process.arch"], desktop, env, 30, parent_job).strip() != "win32-x64":
        fail("environment", "Use Windows x64 Node.js, not ia32/arm64")
    for offset in range(0, len(artifacts), 40):
        batch = artifacts[offset:offset+40]
        run_command(npm + ["cache", "add", *offline] + ["./" + a["name"] for a in batch], work, env, 90, parent_job)
    before = filehash(desktop / "package-lock.json")
    run_command(npm + ["ci", *offline, "--os=win32", "--cpu=x64", "--include=optional"], desktop, env, 300, parent_job)
    if filehash(desktop / "package-lock.json") != before:
        fail("dependency_input_or_integrity", "npm ci changed committed lock")
    audit_installed(desktop, packages)
    p0.stage_electron_zip(desktop / "node_modules/electron", work / "electron.zip", version)
    if p0.check_electron(desktop) != version:
        fail("dependency_input_or_integrity", "Electron version mismatch")
    # electron-winstaller's audited install script copies exactly these files
    # from vendor. Reproduce locally instead of executing any package install hook.
    vendor = desktop / "node_modules/electron-winstaller/vendor"
    for ext in ("exe", "dll"):
        src, dest = vendor / ("7z-x64." + ext), vendor / ("7z." + ext)
        if not src.is_file():
            fail("cache_miss", "Locked electron-winstaller vendor binary missing")
        shutil.copyfile(src, dest)
        if filehash(src) != filehash(dest):
            fail("dependency_input_or_integrity", "7-Zip local setup mismatch")
    esbuild_bin = desktop / "node_modules/@esbuild/win32-x64/esbuild.exe"
    rollup_bin = desktop / "node_modules/@rollup/rollup-win32-x64-msvc/rollup.win32-x64-msvc.node"
    if not esbuild_bin.is_file() or not rollup_bin.is_file():
        fail("cache_miss", "Windows esbuild/Rollup native package missing")
    # Windows native smoke checks. esbuild's JS CLI resolves the locked native
    # binary without install.js and never needs its fallback download.
    if native:
        actual = run_command([npm[0], "node_modules/esbuild/bin/esbuild", "--version"], desktop, env, 30, parent_job).strip()
        if actual != packages["node_modules/esbuild"]["version"]:
            fail("dependency_input_or_integrity", "esbuild binary version differs from lock")
        run_command([npm[0], "-e", "require('esbuild').transformSync('let x=1');require('rollup');"], desktop, env, 30, parent_job)
    return {"lock_validated": True, "bundle_verified": True, "offline_ci_verified": True,
            "native_dependency_smoke": native, "electron_version": version, "locked_packages": len(packages)}


def isolated_desktop(source, temporary):
    desktop = temporary / "desktop-src"
    desktop.mkdir()
    for name in ("package.json", "package-lock.json"):
        shutil.copyfile(source / name, desktop / name)
    return desktop


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    prep = sub.add_parser("prepare", help="download public artifacts + prove cross-target offline npm ci")
    prep.add_argument("--output", type=Path, required=True)
    prep.add_argument("--dependency-proxy", action="store_true")
    prep.add_argument("--electron-zip", type=Path, help="existing official Electron ZIP; recheck SHA256 against locked tarball")
    val = sub.add_parser("validate", help="independent native Windows dependency acceptance")
    val.add_argument("--bundle", type=Path, required=True)
    # Used exclusively by the isolated one-command runner; no user tree writes.
    ins = sub.add_parser("install", help=argparse.SUPPRESS)
    ins.add_argument("--bundle", type=Path, required=True)
    ins.add_argument("--desktop", type=Path, required=True)
    ins.add_argument("--work", type=Path, required=True)
    ins.add_argument("--node", required=True)
    ins.add_argument("--npm-cli", required=True)
    try:
        args = parser.parse_args()
        if sys.version_info < (3, 11):
            fail("environment", "Python >=3.11 required")
        if args.action == "install":
            if os.name != "nt" or platform.machine().lower() not in {"amd64", "x86_64"}:
                fail("environment", "Native bundle import requires Windows x64")
            # Parent validation runner exclusively supplies a fresh export + Job.
            root = args.work.parent.resolve()
            if (not root.name.startswith("lca-p0-validation-") or
                    args.desktop.resolve() != root / "repo" / "desktop" or
                    args.work.resolve() != root / "offline-node-import" or
                    (args.desktop / "node_modules").exists() or args.work.exists()):
                fail("environment", "Fresh isolated validation export required")
            args.work.mkdir()
            result = install_bundle(args.desktop, args.bundle, args.work, [args.node, args.npm_cli],
                                    dict(os.environ), native=True, parent_job=True)
        else:
            with tempfile.TemporaryDirectory(prefix="lca-node-bundle-") as raw:
                temporary = Path(raw)
                source = isolated_desktop(ROOT / "desktop", temporary)
                env = p0.clean_environment(temporary)
                npm = npm_tools()
                version = run_command([npm[0], "--version"], source, env).strip()
                match = re.match(r"v(\d+)\.(\d+)", version)
                if not match or (int(match[1]), int(match[2])) < (22, 12):
                    fail("environment", "Node 22.12+ required")
                native = os.name == "nt" and platform.machine().lower() in {"amd64", "x86_64"}
                if args.action == "prepare":
                    if args.output.exists():
                        fail("environment", "Bundle output already exists; choose a new path")
                    downloads = temporary / "downloads"
                    downloads.mkdir()
                    # Keep unverified outputs temporary. Publish only after offline ci.
                    candidate = temporary / "candidate.zip"
                    make_bundle(source, candidate, downloads, args.dependency_proxy, args.electron_zip)
                    work = temporary / "import"
                    work.mkdir()
                    result = install_bundle(source, candidate, work, npm, env, native=native)
                    created = False
                    try:
                        with args.output.open("xb") as out, candidate.open("rb") as incoming:
                            created = True
                            shutil.copyfileobj(incoming, out)
                    except BaseException:
                        if created:
                            args.output.unlink(missing_ok=True)
                        raise
                    result["preparation_only"] = True
                else:
                    if not native:
                        fail("environment", "Native dependency validation requires Windows x64")
                    work = temporary / "import"
                    work.mkdir()
                    result = install_bundle(source, args.bundle, work, npm, env, native=True)
        status = "PREPARED" if args.action == "prepare" else "PASS"
        print("NODE_OFFLINE_SUMMARY " + json.dumps({"status": status, **result}, sort_keys=True), flush=True)
        return 0
    except (BundleError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, subprocess.SubprocessError, RuntimeError) as exc:
        code = exc.code if isinstance(exc, BundleError) else "dependency_input_or_integrity"
        print("NODE_OFFLINE_SUMMARY " + json.dumps({"status": "FAIL", "failure_kind": code}), flush=True)
        print(p0.redact(str(exc), [(str(ROOT), "<checkout>"), (str(Path.home()), "<profile>")]), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
