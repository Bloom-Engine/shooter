#!/usr/bin/env python3
"""Windows release: a signed portable zip and an MSIX package (sideload or Microsoft Store).

  python tools/release/windows_release.py                  # build, stage, sign, zip, sideload MSIX
  python tools/release/windows_release.py --store          # MSIX with the Partner Center identity
  python tools/release/windows_release.py --skip-build     # reuse dist/windows/build/BloomShooter.exe
  python tools/release/windows_release.py --no-sign        # nothing is signed (a quick local check)

Everything lands in dist/windows/:
  BloomShooter/                       the staged game: exe, runtime DLLs, pruned assets
  BloomShooter-<ver>-win64.zip        portable copy (signed exe)
  BloomShooter-<ver>.msix             sideload package, signed with our certificate
  BloomShooter-<ver>-store.msix       Store package: Partner Center identity, unsigned
                                      (the Store signs what it publishes)

Identity, names and the certificate are in tools/release/windows.json. The certificate is used
from the Windows certificate store by thumbprint (signtool /sha1), so no key file or password is
handled here; an EV certificate on a token asks for its PIN in a Windows dialog.

What the game needs at run time besides the exe: the Visual C++ runtime (msvcp140, vcruntime140,
vcruntime140_1: shipped beside the exe, Microsoft allows that) and the DirectX shader compiler
(dxcompiler.dll, dxil.dll, from the engine's tools/fetch-dxc.ps1; without them wgpu falls back to
FXC and hardware ray query is off). An installed copy is read-only: the engine then keeps
settings.json, profile.json and crash reports in %LOCALAPPDATA%\\BloomShooter (engine
native/windows/src/install_paths.rs), which inside an MSIX is the package's own storage.
"""
import argparse, json, os, re, shutil, subprocess, sys, tomllib, zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from assets_bundle import prune_assets  # noqa: E402

GAME = Path(__file__).resolve().parents[2]
DIST = GAME / "dist" / "windows"
CONFIG = json.loads((GAME / "tools/release/windows.json").read_text(encoding="utf-8"))
EXE = CONFIG["exeName"] + ".exe"
KITS = Path(r"C:\Program Files (x86)\Windows Kits\10\bin")
CRT_GLOB = r"Microsoft Visual Studio\*\*\VC\Redist\MSVC\*\x64\Microsoft.VC14*.CRT"
CRT_DLLS = ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")
DXC_DLLS = ("dxcompiler.dll", "dxil.dll")


def die(msg):
    sys.exit(f"windows_release: {msg}")


def sdk_tool(name):
    """The newest Windows SDK's x64 copy of signtool / makeappx."""
    found = sorted(KITS.glob(f"10.*/x64/{name}"), key=lambda p: [int(x) for x in p.parts[-3].split(".")])
    if not found:
        die(f"{name} not found under {KITS} (install the Windows 10/11 SDK)")
    return str(found[-1])


def crt_dir():
    for root in (Path(r"C:\Program Files"), Path(r"C:\Program Files (x86)")):
        hits = sorted(root.glob(CRT_GLOB))
        if hits:
            return hits[-1]
    die("the Visual C++ redistributable folder (VC\\Redist\\MSVC\\...\\x64) was not found")


def version():
    proj = tomllib.loads((GAME / "perry.toml").read_text(encoding="utf-8"))["project"]
    parts = [int(x) for x in proj["version"].split(".")] + [0, 0]
    # MSIX: four numbers, the last must be 0 for the Store. Build number goes third.
    return proj["version"], f"{parts[0]}.{parts[1]}.{int(proj.get('build_number', 0))}.0"


def run(cmd, **kw):
    print("  $", " ".join(str(c) for c in cmd))
    r = subprocess.run([str(c) for c in cmd], **kw)
    if r.returncode != 0:
        die(f"{Path(str(cmd[0])).name} failed ({r.returncode})")


def build(out_exe):
    env = dict(os.environ)
    env.setdefault("PERRY_LLVM_INPROCESS", "0")
    env.setdefault("PERRY_RUNTIME_DIR", r"C:\Users\Ralph\projects\perry-main-latest\target\release")
    env.setdefault("INTERPROCEDURAL_OPTIMIZATION", "OFF")
    perry = env.get("PERRY", shutil.which("perry.exe") or
                    r"C:\Users\Ralph\projects\perry-main-latest\target\release\perry.exe")
    # the engine the game links: node_modules/bloom may be a junction to another worktree than ../engine
    linked = GAME / "node_modules" / "bloom"
    engine = (linked if (linked / "native").exists() else GAME.parent / "engine").resolve() / "native" / "windows" / "Cargo.toml"
    print("== engine")
    run(["cargo", "build", "--release", "--manifest-path", engine], env=env)
    print("== game")
    shutil.rmtree(GAME / "node_modules" / ".cache" / "perry", ignore_errors=True)
    out_exe.parent.mkdir(parents=True, exist_ok=True)
    run([perry, "compile", "src/main.ts", "-o", out_exe, "--debug-symbols"], cwd=GAME, env=env)


def stage(built_exe):
    """dist/windows/BloomShooter: exactly what both packages contain."""
    app = DIST / CONFIG["exeName"]
    shutil.rmtree(app, ignore_errors=True)
    app.mkdir(parents=True)
    shutil.copy2(built_exe, app / EXE)
    crt = crt_dir()
    for dll in CRT_DLLS:
        shutil.copy2(crt / dll, app / dll)
    for dll in DXC_DLLS:
        src = GAME / dll
        if not src.exists():
            die(f"{dll} is missing beside the game (run the engine's tools/fetch-dxc.ps1)")
        shutil.copy2(src, app / dll)
    print("== assets")
    shutil.copytree(GAME / "assets", app / "assets")
    # Desktop GPUs do not decode ASTC: ship the plain GLBs (as the web build does).
    prune_assets(app / "assets", astc=False, desktop=True)
    shutil.copy2(GAME / "LICENSE", app / "LICENSE.txt")
    for leftover in ("settings.json", "profile.json", "level.txt"):
        if (app / leftover).exists():
            die(f"{leftover} must not ship")
    return app


def sign(paths):
    """The certificate's key lives in Google Cloud KMS (Google Cloud KMS Provider for CNG), so
    signtool is given the public certificate (exported from the user's store by thumbprint), the
    provider and the key version instead of /sha1, which fails with 'unsupported legacy key spec'.
    The provider signs with the gcloud application-default credentials: when they have expired
    signtool says 'No private key is available' after an oauth2 'invalid_grant'; run
    `gcloud auth application-default login` and sign again. The key container the Windows
    certificate store names for this certificate (global/code-signing) is NOT the key it was issued
    for ('private key does not match the public key'); windows.json names the right one
    (europe-west3/code-signing-eu)."""
    thumb = os.environ.get("BLOOM_SIGN_THUMBPRINT", CONFIG["certThumbprint"])
    cer = DIST / "codesign.cer"
    ps = (f"$c = Get-Item Cert:\\CurrentUser\\My\\{thumb}; "
          f"[IO.File]::WriteAllBytes('{cer}', $c.Export('Cert'))")
    run(["powershell", "-NoProfile", "-Command", ps])
    run([sdk_tool("signtool.exe"), "sign", "/fd", "SHA256", "/f", cer,
         "/csp", CONFIG["signingProvider"], "/kc", CONFIG["signingKey"],
         "/tr", CONFIG["timestampUrl"], "/td", "SHA256", *paths])


def make_zip(app, ver):
    out = DIST / f"{CONFIG['exeName']}-{ver}-win64.zip"
    out.unlink(missing_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in sorted(app.rglob("*")):
            if f.is_file():
                z.write(f, Path(app.name) / f.relative_to(app))
    return out


def logos(dest):
    """Tile and Store logos from the key icon (icons/icon-src.png). Unqualified file names, so
    the package needs no resources.pri."""
    from PIL import Image
    src = Image.open(GAME / "icons" / "icon-src.png").convert("RGBA")
    dest.mkdir(parents=True, exist_ok=True)
    for name, size in (("Square44x44Logo", 44), ("Square150x150Logo", 150), ("StoreLogo", 50),
                       ("Square310x310Logo", 310), ("Square71x71Logo", 71)):
        src.resize((size, size), Image.LANCZOS).save(dest / f"{name}.png")
    wide = Image.new("RGBA", (310, 150), (0, 0, 0, 255))
    wide.paste(src.resize((150, 150), Image.LANCZOS), (80, 0))
    wide.save(dest / "Wide310x150Logo.png")


def manifest(identity, publisher, publisher_display, msix_ver):
    esc = lambda s: (s.replace("&", "&amp;").replace('"', "&quot;")
                     .replace("<", "&lt;").replace(">", "&gt;"))
    return f"""<?xml version="1.0" encoding="utf-8"?>
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
         IgnorableNamespaces="uap rescap">
  <Identity Name="{esc(identity)}" Publisher="{esc(publisher)}" Version="{msix_ver}"
            ProcessorArchitecture="x64" />
  <Properties>
    <DisplayName>{esc(CONFIG['displayName'])}</DisplayName>
    <PublisherDisplayName>{esc(publisher_display)}</PublisherDisplayName>
    <Logo>Images\\StoreLogo.png</Logo>
    <Description>{esc(CONFIG['description'])}</Description>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19041.0" MaxVersionTested="10.0.26100.0" />
  </Dependencies>
  <Resources>
    <Resource Language="en-us" />
    <Resource Language="de-de" />
    <Resource Language="fr-fr" />
    <Resource Language="es-es" />
  </Resources>
  <Applications>
    <Application Id="{CONFIG['exeName']}" Executable="{EXE}" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="{esc(CONFIG['displayName'])}" Description="{esc(CONFIG['description'])}"
                          BackgroundColor="transparent"
                          Square150x150Logo="Images\\Square150x150Logo.png"
                          Square44x44Logo="Images\\Square44x44Logo.png">
        <uap:DefaultTile Wide310x150Logo="Images\\Wide310x150Logo.png"
                         Square310x310Logo="Images\\Square310x310Logo.png"
                         Square71x71Logo="Images\\Square71x71Logo.png" />
      </uap:VisualElements>
    </Application>
  </Applications>
  <Capabilities>
    <rescap:Capability Name="runFullTrust" />
  </Capabilities>
</Package>
"""


def make_msix(app, msix_ver, store):
    if store:
        s = CONFIG["store"]
        if not s["identityName"] or s["publisher"].startswith("CN=<"):
            die("fill store.identityName / store.publisher / store.publisherDisplayName in "
                "tools/release/windows.json from Partner Center (Product identity page)")
        identity, publisher, display = s["identityName"], s["publisher"], s["publisherDisplayName"]
        out = DIST / f"{CONFIG['exeName']}-{msix_ver}-store.msix"
    else:
        identity, publisher, display = CONFIG["identityName"], CONFIG["publisher"], CONFIG["publisherDisplayName"]
        out = DIST / f"{CONFIG['exeName']}-{msix_ver}.msix"
    layout = DIST / "msix-layout"
    shutil.rmtree(layout, ignore_errors=True)
    print("== msix layout")
    shutil.copytree(app, layout)
    logos(layout / "Images")
    (layout / "AppxManifest.xml").write_text(manifest(identity, publisher, display, msix_ver), encoding="utf-8")
    out.unlink(missing_ok=True)
    run([sdk_tool("makeappx.exe"), "pack", "/o", "/h", "SHA256", "/d", layout, "/p", out],
        stdout=subprocess.DEVNULL)
    shutil.rmtree(layout, ignore_errors=True)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--skip-build", action="store_true")
    ap.add_argument("--no-sign", action="store_true")
    ap.add_argument("--store", action="store_true", help="also make the Store MSIX")
    ap.add_argument("--no-zip", action="store_true")
    a = ap.parse_args()

    ver, msix_ver = version()
    built = DIST / "build" / EXE
    if not a.skip_build:
        build(built)
    if not built.exists():
        die(f"{built} not found (build first)")
    app = stage(built)
    if not a.no_sign:
        print("== sign exe")
        sign([app / EXE])
    if not a.no_zip:
        print("== zip")
        print("   ", make_zip(app, ver))
    print("== msix (sideload)")
    msix = make_msix(app, msix_ver, store=False)
    if not a.no_sign:
        sign([msix])
    print("   ", msix)
    if a.store:
        print("== msix (store)")
        print("   ", make_msix(app, msix_ver, store=True))
    size = sum(f.stat().st_size for f in app.rglob("*") if f.is_file())
    print(f"done: {ver} (msix {msix_ver}), staged game {size / 2**20:.0f} MB")


if __name__ == "__main__":
    main()
