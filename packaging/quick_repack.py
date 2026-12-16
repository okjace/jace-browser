#!/usr/bin/env python3
"""Quick release: make a new version's downloads from the last release's,
without rebuilding Firefox.

Almost every change is to Jace Browser's own files (src/jace: its code,
look, settings and jace.cfg), which sit unpacked next to Firefox in the
package. So a new version only needs those swapped in, plus Jace's default
settings (inside browser/omni.ja) with the new version number. Minutes
instead of hours, on GitHub's free runners.

  python3 packaging/quick_repack.py can-quick BASE_TAG
      Prints "true" if everything that changed since BASE_TAG can be quick
      released (else "false" and why). Firefox's version, the USB helper,
      the branding or the build script changing need a full build.
  python3 packaging/quick_repack.py install DIR VERSION
      Update one browser folder (where jace.cfg is; on macOS the .app's
      Contents/Resources).
  python3 packaging/quick_repack.py linux BASE_DIR OUT_DIR VERSION
  python3 packaging/quick_repack.py windows BASE_DIR OUT_DIR VERSION
      BASE_DIR has the base release's downloads for that platform.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "src" / "jace"

# What a quick release can carry. Anything else changing (Firefox's version,
# the build script, branding, the USB helper, ...) needs a full build.
QUICK_OK = [
    r"src/jace/.*",
    r"packaging/appimage/.*",
    r"packaging/[^/]+\.(py|mjs|sh)",
    r"(.*/)?[^/]+\.md",
    r"LICENSE",
    r"docs/.*", r"site/.*", r"tests/.*", r"extension/.*", r"\.github/.*",
    r"scripts/(try\.sh|dev-install\.py|check_package\.py)",
    r"jace\.json",  # checked below: only "version" may change
]


# Sync's Google Drive / Dropbox app IDs, from GitHub secrets (as scripts/build.py).
STORAGE_APP_ENV = {
    "JACE_GOOGLE_CLIENT_ID": "jace.sync.google.clientId",
    "JACE_GOOGLE_CLIENT_SECRET": "jace.sync.google.clientSecret",
    "JACE_DROPBOX_APP_KEY": "jace.sync.dropbox.appKey",
}


def storage_app_prefs():
    return "".join(
        f"pref({json.dumps(pref)}, {json.dumps(os.environ[env].strip())});\n"
        for env, pref in STORAGE_APP_ENV.items()
        if os.environ.get(env, "").strip()
    )


def run(cmd, **kw):
    print("+", " ".join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], check=True, **kw)


def can_quick(base):
    changed = subprocess.run(["git", "diff", "--name-only", base, "HEAD"], cwd=ROOT,
                             check=True, capture_output=True, text=True).stdout.split()
    blockers = [f for f in changed if not any(re.fullmatch(p, f) for p in QUICK_OK)]
    if "jace.json" in changed:
        old = json.loads(subprocess.run(["git", "show", f"{base}:jace.json"], cwd=ROOT, check=True,
                                        capture_output=True, text=True).stdout)
        new = json.loads((ROOT / "jace.json").read_text())
        old.pop("version", None), new.pop("version", None)
        if old != new:
            blockers.append("jace.json (more than the version changed)")
    if blockers:
        print("false")
        print("Needs a full build because of: " + ", ".join(blockers[:20]), file=sys.stderr)
    else:
        print("true")


def install(d, version):
    """Swap this commit's Jace files into a browser folder."""
    d = Path(d)
    if not (d / "jace.cfg").exists():
        sys.exit(f"{d}: no jace.cfg here - not a Jace Browser folder")
    shutil.copy(SRC / "autoconfig" / "jace.cfg", d / "jace.cfg")
    shutil.copy(SRC / "policies" / "policies.json", d / "distribution" / "policies.json")
    # jacebrowser/: replace everything but the USB helper (bin/, built with Firefox).
    jb = d / "jacebrowser"
    for p in jb.iterdir():
        if p.name != "bin":
            shutil.rmtree(p) if p.is_dir() else p.unlink()
    for p in SRC.iterdir():
        if p.name in ("autoconfig", "defaults", "policies", "README.md", "moz.build"):
            continue
        shutil.copytree(p, jb / p.name) if p.is_dir() else shutil.copy(p, jb / p.name)
    # Jace's default settings are packed in browser/omni.ja: swap that one file.
    omni = (d / "browser" / "omni.ja").resolve()
    rel = "defaults/preferences/jace-prefs.js"
    with tempfile.TemporaryDirectory() as t:
        (Path(t) / rel).parent.mkdir(parents=True)
        text = (SRC / "defaults" / "jace-prefs.js").read_text()
        text += f'\n// Set by packaging/quick_repack.py\npref("jace.version", "{version}");\n'
        text += storage_app_prefs()
        (Path(t) / rel).write_text(text)
        run(["zip", "-q", omni, rel], cwd=t)
    run(["unzip", "-tq", omni])
    print(f"Updated {d} to Jace Browser {version}")


def one(base_dir, pattern):
    found = sorted(Path(base_dir).glob(pattern))
    if len(found) != 1:
        sys.exit(f"expected one {pattern} in {base_dir}, found {[f.name for f in found]}")
    return found[0]


def linux(base_dir, out_dir, version):
    out = Path(out_dir).resolve()
    out.mkdir(parents=True, exist_ok=True)
    stem = f"JaceBrowser-{version}"
    with tempfile.TemporaryDirectory() as t:
        t = Path(t)
        # tar.xz
        run(["tar", "-xf", one(base_dir, "*-linux-x86_64.tar.xz"), "-C", t])
        install(t / "jace", version)
        run(["tar", "-cJf", out / f"{stem}-linux-x86_64.tar.xz", "-C", t, "jace"])
        # AppImage: the same browser folder, with this commit's start script.
        app = one(base_dir, "*-x86_64.AppImage").resolve()
        app.chmod(0o755)
        run([app, "--appimage-extract"], cwd=t, stdout=subprocess.DEVNULL)
        sq = t / "squashfs-root"
        shutil.copy(ROOT / "packaging" / "appimage" / "AppRun", sq / "AppRun")
        shutil.copy(ROOT / "packaging" / "appimage" / "jace-browser.desktop", sq / "jace-browser.desktop")
        install(sq / "usr" / "lib" / "jace", version)
        # Extraction leaves folders readable only by us; an AppImage must be readable by everyone.
        run(["chmod", "-R", "u+rwX,go+rX", sq])
        (sq / "AppRun").chmod(0o755)
        tool = t / "appimagetool"
        run(["curl", "-fsSL", "-o", tool,
             "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage"])
        tool.chmod(0o755)
        run([tool, "--no-appstream", sq, out / f"{stem}-x86_64.AppImage"],
            env={**os.environ, "ARCH": "x86_64", "APPIMAGE_EXTRACT_AND_RUN": "1"})


SFX_START = b";!@Install@!UTF-8!"
SFX_END = b";!@InstallEnd@!"


def windows(base_dir, out_dir, version):
    out = Path(out_dir).resolve()
    out.mkdir(parents=True, exist_ok=True)
    stem = f"JaceBrowser-{version}"
    with tempfile.TemporaryDirectory() as t:
        t = Path(t)
        # Portable zip (a jace\ folder).
        run(["unzip", "-q", one(base_dir, "*-windows-x64-portable.zip").resolve()], cwd=t)
        install(t / "jace", version)
        run(["zip", "-qr9", out / f"{stem}-windows-x64-portable.zip", "jace"], cwd=t)
        shutil.rmtree(t / "jace")
        # Setup .exe: Firefox's installer is a 7-Zip self-extractor (stub +
        # config + archive). Keep the stub, fix the config's title, swap the
        # archive's core\ folder (the browser).
        data = one(base_dir, "*-windows-x64-setup.exe").read_bytes()
        a, b = data.find(SFX_START), data.find(SFX_END)
        if a < 0 or b < 0:
            sys.exit("setup .exe isn't the expected 7-Zip installer")
        stub, config, archive = data[:a], data[a:b + len(SFX_END)], data[b + len(SFX_END):]
        config = re.sub(rb'Title="[^"]*"', b'Title="Jace Browser"', config)
        (t / "base.7z").write_bytes(archive)
        x = t / "x"
        run(["7z", "x", "-y", "-bd", f"-o{x}", t / "base.7z"], stdout=subprocess.DEVNULL)
        install(x / "core", version)
        # The same settings as Firefox's own installer.
        run(["7z", "a", "-r", "-t7z", "-bd", t / "app.7z", "-mx", "-m0=BCJ2", "-m1=LZMA:d25",
             "-m2=LZMA:d19", "-m3=LZMA:d19", "-mb0:1", "-mb0s1:2", "-mb0s2:3", "core", "setup.exe"],
            cwd=x, stdout=subprocess.DEVNULL)
        (out / f"{stem}-windows-x64-setup.exe").write_bytes(stub + config + (t / "app.7z").read_bytes())


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cmd, args = sys.argv[1], sys.argv[2:]
    {"can-quick": can_quick, "install": install, "linux": linux, "windows": windows}[cmd](*args)


if __name__ == "__main__":
    main()
