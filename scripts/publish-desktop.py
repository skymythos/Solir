import argparse
import hashlib
import json
import re
import runpy
import subprocess
import tempfile
from pathlib import Path

release = runpy.run_path(str(Path(__file__).with_name("desktop-release.py")))
REPO = "skymythos/Solir"
ARCHES = release["ARCHES"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def api(route, *args):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{route}", *args]))


def digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def verified_data(path, version, keys):
    require(path.stat().st_size <= 65536, "Oversize signed proof")
    proof = json.loads(path.read_bytes())
    manifest = proof["manifest"]
    seq = release["sequence"](version)
    require(manifest["version"] == manifest["manifestSeq"] == seq, "Wrong proof version")
    request = {"manifest": manifest, "payloadHex": proof["data"].encode().hex()}
    for scheme in ("ed25519", "mlDsa87"):
        request[scheme + "PubHex"] = bytes(keys["hybrid"][scheme + "Pk"]).hex()
        request[scheme + "SigHex"] = bytes(manifest.pop(scheme + "Sig")).hex()
    with tempfile.NamedTemporaryFile() as tmp:
        tmp.write(json.dumps(request).encode())
        tmp.flush()
        verified = json.loads(subprocess.check_output([
            "target/release/solir-pqc-updater", "verify", "--request", tmp.name,
        ]))
    require(verified["ok"] and verified["verifiedDualPqc"], "Invalid update signature")
    return json.loads(proof["data"])


def check_apple(app, arch, version, keys):
    target = release["app_identity"](app, arch, version)
    subprocess.run(["spctl", "--assess", "--type", "execute", app], check=True)
    binary = (app / "Contents/MacOS/Solir").read_bytes()
    require(release["encode"](keys).encode() in binary, "Wrong embedded public keys")
    channel = f"https://github.com/{REPO}/releases/latest/download/"
    require(channel.encode() in binary, "Wrong embedded channel")
    return target


def check_build(dmg, archive, arch, version, keys):
    subprocess.run(["xcrun", "stapler", "validate", dmg], check=True)
    with tempfile.TemporaryDirectory() as root:
        mount = Path(root) / "image"
        mount.mkdir()
        subprocess.run(["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen",
                        "-mountpoint", mount, dmg], check=True)
        try:
            initial = check_apple(mount / "Solir.app", arch, version, keys)
        finally:
            subprocess.run(["hdiutil", "detach", mount], check=True)
        subprocess.run(["/usr/bin/tar", "-xzf", archive, "-C", root], check=True)
        app = Path(root) / "Solir.app"
        subprocess.run(["xcrun", "stapler", "validate", app], check=True)
        target = check_apple(app, arch, version, keys)
        require(initial == target, "DMG and update identities differ")
        return target


def verify_assets(root, version, previous, sources, keys, notes):
    require(set(sources) == set(ARCHES), "Missing source architecture")
    expected = set()
    checksums = []
    builds = {}
    for arch in ARCHES:
        dmg = root / f"Solir-{version}-{arch}.dmg"
        sha = root / (dmg.name + ".sha256")
        checksum = f"{digest(dmg)}  {dmg.name}\n"
        require(sha.read_text() == checksum, "DMG checksum mismatch")
        checksums.append(checksum)
        archive = root / f"Solir-{arch}.app.tar.gz"
        identity = root / f"identity-{arch}.json"
        expected.update([dmg, sha, archive, identity])
        size = archive.stat().st_size
        require(0 < size <= release["MAX_PACKAGE"], "Invalid archive length")
        target = check_build(dmg, archive, arch, version, keys)
        require(verified_data(identity, version, keys) == target, "Invalid build identity")
        builds[arch] = [target]
        origins = release["sources"](json.dumps(sources[arch]), target)
        if previous != "0.1.3":
            require(any(item["version"] == previous for item in origins), "Missing previous build")
        package_hash = digest(archive)
        for origin in origins:
            path = root / f"solir-{arch}-{origin['hash']}.json"
            expected.add(path)
            body = verified_data(path, version, keys)
            signature = body.pop("signature")
            require(release["key_id"](keys["tauri"]) == release["key_id"](signature), "Wrong Tauri key")
            require(body == {
                "version": version, "from": origin["version"], "previousHash": origin["hash"],
                "nextHash": target["hash"], "packageBytes": size, "packageSha256": package_hash,
                "url": f"https://github.com/{REPO}/releases/download/v{version}/{archive.name}",
                "notes": release["highlights"](notes),
            }, "Proof does not match package or notes")
    require(set(root.iterdir()) == expected, "Unexpected release assets")
    (root / "SHA256SUMS.txt").write_text("".join(checksums))
    return builds


def check_remote(tag, previous):
    require(api("releases/latest")["tag_name"] == "v" + previous, "Latest release changed")
    refs = api("git/matching-refs/tags/" + tag)
    require(all(ref["ref"] != "refs/tags/" + tag for ref in refs), "Tag already exists")


def check_draft(draft, tag, commit, assets):
    require(draft["draft"] and not draft["prerelease"] and draft["tag_name"] == tag
            and draft["target_commitish"] == commit, "Draft no longer matches candidate")
    actual = {a["name"]: a["digest"] for a in draft["assets"] if a["state"] == "uploaded"}
    require(len(draft["assets"]) == len(assets) and actual == assets, "Draft assets differ")


def publish(root, tag, args):
    assets = {p.name: "sha256:" + digest(p) for p in root.iterdir()}
    check_remote(tag, args.previous)
    draft = api("releases", "-F", "draft=true", "-f", "tag_name=" + tag,
                "-f", "target_commitish=" + args.commit, "-f", "name=Solir " + tag,
                "-f", "body=" + args.notes)
    route = f"releases/{draft['id']}"
    print("Draft", draft["html_url"], flush=True)
    subprocess.run(["gh", "release", "upload", tag, "--repo", REPO, *sorted(root.iterdir())], check=True)
    check_remote(tag, args.previous)
    check_draft(api(route), tag, args.commit, assets)
    result = api(route, "-X", "PATCH", "-F", "draft=false", "-f", "make_latest=true")
    require(not result["draft"] and result["tag_name"] == tag, "Check publication state")
    print(result["html_url"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--run", type=int, required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--previous", required=True)
    parser.add_argument("--keys", type=Path, required=True)
    parser.add_argument("--notes", required=True)
    parser.add_argument("--publish", action="store_true")
    args = parser.parse_args()
    version = json.loads(Path("apps/desktop/src-tauri/tauri.conf.json").read_text())["version"]
    require(release["sequence"](version) > release["sequence"](args.previous), "No forward release")
    tag = "v" + version
    require(re.fullmatch("[0-9a-f]{40}", args.commit), "Full commit ID required")
    run = api(f"actions/runs/{args.run}")
    require(run["conclusion"] == "success" and run["event"] == "workflow_dispatch"
            and run["path"] == ".github/workflows/release-macos.yml"
            and run["head_sha"] == args.commit and run["head_branch"] == "release/desktop-" + tag,
            "Release verification missing or stale")
    quick = api(f"actions/workflows/ci.yml/runs?head_sha={args.commit}&event=push")
    require(quick["workflow_runs"] and quick["workflow_runs"][0]["conclusion"] == "success",
            "Quick CI has not passed")
    check_remote(tag, args.previous)
    sources = json.loads(api("actions/variables/SOLIR_DESKTOP_UPDATE_SOURCES")["value"])
    keys = json.loads(args.keys.read_bytes())
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["gh", "run", "download", str(args.run), "--repo", REPO, "--dir", work,
                        "--pattern", "solir-macos-*"], check=True)
        root = Path(work) / "release"
        root.mkdir()
        for arch in ARCHES:
            for prefix in ("solir-macos-", "solir-macos-updates-"):
                for asset in (Path(work) / (prefix + arch)).iterdir():
                    require(asset.is_file() and not asset.is_symlink() and not (root / asset.name).exists(),
                            "Unexpected or duplicate artifact")
                    asset.rename(root / asset.name)
        builds = verify_assets(root, version, args.previous, sources, keys, args.notes)
        print("Verified identities", release["encode"](builds), flush=True)
        if args.publish:
            publish(root, tag, args)


if __name__ == "__main__":
    main()
