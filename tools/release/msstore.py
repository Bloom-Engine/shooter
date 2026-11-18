#!/usr/bin/env python3
"""Microsoft Store submission API (Partner Center) for the Windows release.

  python tools/release/msstore.py status                 # read only: the app and its submissions
  python tools/release/msstore.py publish <store.msix>   # new submission with this package, committed
  python tools/release/msstore.py publish <store.msix> --no-commit   # stop before certification

Credentials: an Entra application with the Manager role in Partner Center (Account settings ->
User management -> Microsoft Entra applications). Four values, read from the environment or, when a
session started before they were set, from the user's saved variables (HKCU\\Environment):
MSSTORE_TENANT_ID, MSSTORE_CLIENT_ID, MSSTORE_CLIENT_SECRET, MSSTORE_SELLER_ID. The secret never
goes into a file or a log here.

`publish` clones the last published submission (listing, pricing, age rating stay as they are),
replaces its package with the given .msix, uploads it and commits; certification then runs in
Partner Center. The API only works on an app whose FIRST submission was made in Partner Center, and
it refuses to start while another submission is pending: finish or delete that one first.
Docs: https://learn.microsoft.com/windows/uwp/monetize/create-and-manage-submissions-using-windows-store-services
"""
import json, os, sys, time, urllib.error, urllib.parse, urllib.request, zipfile
from pathlib import Path

GAME = Path(__file__).resolve().parents[2]
CONFIG = json.loads((GAME / "tools/release/windows.json").read_text(encoding="utf-8"))
API = "https://manage.devcenter.microsoft.com/v1.0/my"
VARS = ("MSSTORE_TENANT_ID", "MSSTORE_CLIENT_ID", "MSSTORE_CLIENT_SECRET", "MSSTORE_SELLER_ID")


def die(msg):
    sys.exit(f"msstore: {msg}")


def cred(name):
    v = os.environ.get(name)
    if not v and sys.platform == "win32":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
                v = winreg.QueryValueEx(k, name)[0]
        except OSError:
            v = None
    if not v:
        die(f"{name} is not set (see the docstring)")
    return v.strip()


def token():
    body = urllib.parse.urlencode({
        "grant_type": "client_credentials",
        "client_id": cred("MSSTORE_CLIENT_ID"),
        "client_secret": cred("MSSTORE_CLIENT_SECRET"),
        "resource": "https://manage.devcenter.microsoft.com",
    }).encode()
    url = f"https://login.microsoftonline.com/{cred('MSSTORE_TENANT_ID')}/oauth2/token"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, body), timeout=60) as r:
            return json.load(r)["access_token"]
    except urllib.error.HTTPError as e:
        err = json.loads(e.read() or b"{}")
        die(f"sign-in failed ({e.code}): {err.get('error')}: {err.get('error_description', '')[:300]}")


def call(tok, method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(API + path, data, method=method, headers={
        "Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        die(f"{method} {path} -> {e.code}: {e.read().decode(errors='replace')[:600]}")


def app_id():
    return CONFIG["store"]["storeId"]


def status():
    tok = token()
    print("sign-in: ok")
    app = call(tok, "GET", f"/applications/{app_id()}")
    print(f"app: {app.get('primaryName')} ({app.get('id')}), PFN {app.get('packageFamilyName')}")
    for key in ("lastPublishedApplicationSubmission", "pendingApplicationSubmission"):
        sub = app.get(key)
        if not sub:
            print(f"{key}: none")
            continue
        s = call(tok, "GET", f"/applications/{app_id()}/submissions/{sub['id']}")
        pkgs = ", ".join(f"{p.get('fileName')} [{p.get('fileStatus')}]" for p in s.get("applicationPackages", []))
        print(f"{key}: {sub['id']} status={s.get('status')} packages: {pkgs or '-'}")
        for err in (s.get("statusDetails") or {}).get("errors", []) or []:
            print(f"   error {err.get('code')}: {err.get('details')}")
    return app


def upload_blob(url, path):
    size = path.stat().st_size
    print(f"upload {path.name} ({size / 2**20:.0f} MB)")
    with open(path, "rb") as f:
        req = urllib.request.Request(url, f, method="PUT", headers={
            "x-ms-blob-type": "BlockBlob", "x-ms-version": "2020-10-02",
            "Content-Length": str(size)})
        with urllib.request.urlopen(req, timeout=3600):
            pass


def publish(msix, commit=True):
    msix = Path(msix).resolve()
    if not msix.exists():
        die(f"{msix} not found")
    app = status()
    if app.get("pendingApplicationSubmission"):
        die("a submission is already pending in Partner Center: finish or delete it first")
    if not app.get("lastPublishedApplicationSubmission"):
        die("the app has no published submission yet: the first one must be made in Partner Center")
    tok = token()
    sub = call(tok, "POST", f"/applications/{app_id()}/submissions")
    sid = sub["id"]
    print(f"new submission {sid}")
    for p in sub.get("applicationPackages", []):
        p["fileStatus"] = "PendingDelete"
    sub["applicationPackages"].append({"fileName": msix.name, "fileStatus": "PendingUpload",
                                       "minimumDirectXVersion": "None", "minimumSystemRam": "None"})
    sub = call(tok, "PUT", f"/applications/{app_id()}/submissions/{sid}", sub)
    # The upload is a ZIP holding the package (and any listing images the submission names).
    bundle = msix.with_suffix(".upload.zip")
    with zipfile.ZipFile(bundle, "w", zipfile.ZIP_STORED) as z:
        z.write(msix, msix.name)
    try:
        upload_blob(sub["fileUploadUrl"], bundle)
    finally:
        bundle.unlink(missing_ok=True)
    if not commit:
        print(f"uploaded; not committed. Commit it in Partner Center, or delete submission {sid}.")
        return
    call(tok, "POST", f"/applications/{app_id()}/submissions/{sid}/commit")
    print("committed; waiting for Partner Center to accept it")
    for _ in range(60):
        time.sleep(20)
        s = call(token(), "GET", f"/applications/{app_id()}/submissions/{sid}/status")
        st = s.get("status")
        print(f"   {st}")
        if st != "CommitStarted":
            for err in (s.get("statusDetails") or {}).get("errors", []) or []:
                print(f"   error {err.get('code')}: {err.get('details')}")
            if st == "CommitFailed":
                die("commit failed (errors above)")
            print("in certification now; Partner Center shows its progress")
            return
    print("still committing after 20 minutes; check Partner Center")


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args or args[0] not in ("status", "publish") or (args[0] == "publish" and len(args) != 2):
        sys.exit(__doc__)
    if args[0] == "status":
        status()
    else:
        publish(args[1], commit="--no-commit" not in sys.argv)
