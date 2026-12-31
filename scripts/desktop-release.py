import argparse
import base64
import hashlib
import json
import os
import plistlib
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit


MAX_PACKAGE = 256 * 1024 * 1024
MAX_SOURCES = 32
ARCHES = ("arm64", "x86_64")


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def sequence(version):
    if not isinstance(version, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){2}", version):
        raise ValueError("Expected a stable three-part version with components below 1000")
    major, minor, patch = map(int, version.split("."))
    return major * 1000000 + minor * 1000 + patch


def sources(raw, target):
    entries = json.loads(raw)
    if not isinstance(entries, list) or len(entries) > MAX_SOURCES:
        raise ValueError("Invalid source list")
    seen = {target["hash"]}
    latest = sequence(target["version"])
    for item in entries:
        if not isinstance(item, dict) or set(item) != {"version", "hash"}:
            raise ValueError("Invalid source identity")
        identity = item["hash"]
        if not isinstance(identity, str) or not re.fullmatch("[0-9a-f]{40}", identity):
            raise ValueError("Invalid source CDHash")
        if identity in seen or sequence(item["version"]) >= latest:
            raise ValueError("Only unique earlier builds are supported")
        seen.add(identity)
    return entries


def highlights(body):
    lines = []
    for raw in body.splitlines():
        text = raw.strip().lstrip("-*# ").strip()
        if not text or any(unicodedata.category(c) in {"Cc", "Cf"} for c in text):
            continue
        if len(text.encode()) > 500:
            continue
        lines.append(text)
        if len(lines) == 20:
            break
    return lines


def package_url(base, name):
    url = urlsplit(base)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.query or url.fragment or not base.endswith("/")
            or "\\" in base or any(char.isspace() for char in base)):
        raise ValueError("Expected an HTTPS asset directory ending in /")
    return base + name


def app_identity(app, arch, version):
    if app.name != "Solir.app" or app.is_symlink():
        raise ValueError("Expected Solir.app")
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    if info["CFBundleShortVersionString"] != version or info["CFBundleExecutable"] != "Solir":
        raise ValueError("Bundle version or executable mismatch")
    subprocess.run(["lipo", app / "Contents/MacOS/Solir", "-verify_arch", arch], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    details = subprocess.check_output(["codesign", "-dvvv", "--arch", arch, app], stderr=subprocess.STDOUT)
    match = re.search(rb"(?m)^CDHash=([a-f0-9]{40})$", details)
    if not match:
        raise ValueError("Missing bundle CDHash")
    return {"version": version, "hash": match[1].decode()}


def key_id(text):
    encoded = base64.b64decode(text.strip(), validate=True).splitlines()[1]
    return base64.b64decode(encoded, validate=True)[2:10]


def archive(args, path, keys):
    subprocess.run(
        ["/usr/bin/tar", "-czf", path, "-C", args.app.parent, args.app.name],
        check=True, env={**os.environ, "COPYFILE_DISABLE": "1"},
    )
    size = path.stat().st_size
    if not 0 < size <= MAX_PACKAGE:
        raise ValueError("Invalid archive size")
    subprocess.run(
        ["cargo", "tauri", "signer", "sign", "-f", args.key_file, "--app-version", args.version, path],
        env={**os.environ, "TAURI_SIGNING_PRIVATE_KEY_PASSWORD": args.password},
        check=True, stdout=subprocess.DEVNULL,
    )
    signature = path.with_suffix(".gz.sig").read_text().strip()
    if keys is not None and key_id(signature) != key_id(keys["tauri"]):
        raise ValueError("Tauri signing key differs from the embedded public key")
    return {
        "packageBytes": size,
        "packageSha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "signature": signature,
    }


def sign(data, version, temp, seeds, keys):
    payload = temp / "release.json"
    payload.write_text(data, encoding="utf-8")
    with seeds.open("rb") as source:
        signed = json.loads(subprocess.check_output([
            "target/release/solir-pqc-updater", "sign-manifest", "--bundle", payload,
            "--version", version, "--seq", str(sequence(version)), "--seeds-stdin",
        ], stdin=source))
    manifest = {k: signed[k] for k in (
        "version", "manifestSeq", "expiresUnix", "expectedBytes", "sha256Hex", "snapshotSha512Hex"
    )}
    for key in ("ed25519", "mlDsa87"):
        if keys is not None and list(bytes.fromhex(signed[key + "PubHex"])) != keys["hybrid"][key + "Pk"]:
            raise ValueError("Metadata signing key differs from embedded public key")
        manifest[key + "Sig"] = list(bytes.fromhex(signed[key + "SigHex"]))
    return encode({"manifest": manifest, "data": data})


def publish_files(args, temp):
    keys = json.loads(os.environ.get("SOLIR_DESKTOP_UPDATE_KEYS", "null"))
    target = app_identity(args.app, args.arch, args.version)
    previous = sources(args.sources, target)
    name = f"Solir-{args.arch}.app.tar.gz"
    url = package_url(args.base_url, name)
    package = temp / name
    release = {
        "url": url, "version": args.version, "nextHash": target["hash"],
        "notes": highlights(args.notes), **archive(args, package, keys),
    }
    files = {f"identity-{args.arch}.json": sign(encode(target), args.version, temp, args.seeds_file, keys)}
    for source in previous:
        data = encode({**release, "from": source["version"], "previousHash": source["hash"]})
        proof = sign(data, args.version, temp, args.seeds_file, keys)
        if len(proof.encode()) > 65536:
            raise ValueError("Update proof exceeds 64 KiB")
        files[f"solir-{args.arch}-{source['hash']}.json"] = proof
    package.rename(args.out / name)
    for filename, body in files.items():
        (args.out / filename).write_text(body, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    for name in ("app", "key-file", "seeds-file", "out"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--arch", choices=ARCHES, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--sources", required=True)
    parser.add_argument("--notes", default="")
    args = parser.parse_args()
    args.password = os.environ.pop("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "")
    args.out.mkdir(parents=True, exist_ok=True)
    if any(args.out.iterdir()):
        raise ValueError("Expected an empty output directory")
    with tempfile.TemporaryDirectory(dir=args.out) as root:
        publish_files(args, Path(root))


if __name__ == "__main__":
    main()
