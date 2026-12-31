import json
import runpy
import tempfile
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import patch


release = runpy.run_path(str(Path(__file__).with_name("desktop-release.py")))
target = {"version": "1.2.3", "hash": "f" * 40}
origin = {"version": "0.1.1", "hash": "0" * 40}


class ReleaseTests(unittest.TestCase):
    def test_only_forward_known_identities(self):
        parse = release["sources"]
        self.assertEqual(parse("[]", target), [])
        self.assertEqual(parse(json.dumps([origin]), target), [origin])
        self.assertEqual(release["sequence"]("1.2.3"), 1002003)
        invalid = [
            None, [origin] * 33, [origin] * 2, [target],
            [dict(origin, hash=target["hash"])], [dict(origin, hash="." * 40)],
            [dict(origin, hash=None)], [dict(origin, unexpected=0)],
        ]
        invalid.extend([dict(origin, version=v)] for v in [
            "1.2.3", "1.2.4", "0.1.2-beta", "0.1.1000", "00.1.0", "0.1",
        ])
        for value in invalid:
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse(json.dumps(value), target)

    def test_signed_notes_are_bounded(self):
        notes = release["highlights"]("# Highlights\n- Fixed\nhide\u202e\n" + "\u00e9" * 251 + "\n* Item" * 22)
        self.assertEqual(notes, ["Highlights", "Fixed"] + ["Item"] * 18)

    def test_reject_unpinned_asset_directory(self):
        for url in ["http://host/", "https://host", "https://u:p@host/", "https://host/?x=/", "https://host/#/"]:
            with self.subTest(url=url), self.assertRaises(ValueError):
                release["package_url"](url, "file")

    def test_signer_uses_exact_release_bytes(self):
        def result(command, stdin):
            self.assertEqual(stdin.read(), bytes(64))
            self.assertIn("--seeds-stdin", command)
            self.assertEqual(command[command.index("--seq") + 1], "1002003")
            self.assertEqual(command[command.index("--bundle") + 1].read_bytes(), b'{"ok":true}')
            return json.dumps({
                "version": 1002003, "manifestSeq": 1002003, "expectedBytes": 11,
                "expiresUnix": 123, "sha256Hex": "aa", "snapshotSha512Hex": "bb",
                "ed25519SigHex": "01ab", "mlDsa87SigHex": "02ff",
                "ed25519PubHex": "01", "mlDsa87PubHex": "02",
            })

        with tempfile.TemporaryDirectory() as directory, patch("subprocess.check_output", result):
            root = Path(directory)
            seeds = root / "fixture"
            seeds.write_bytes(bytes(64))
            keys = {"hybrid": {"ed25519Pk": [1], "mlDsa87Pk": [2]}}
            args = ('{"ok":true}', "1.2.3", root, seeds, keys)
            proof = json.loads(release["sign"](*args))
            self.assertEqual(proof["data"], args[0])
            self.assertEqual(proof["manifest"]["ed25519Sig"], [1, 171])
            self.assertEqual(proof["manifest"]["mlDsa87Sig"], [2, 255])
            keys["hybrid"]["mlDsa87Pk"] = [3]
            with self.assertRaises(ValueError):
                release["sign"](*args)

    def test_per_source_proofs_share_one_archive(self):
        def archive(args, path, keys):
            path.write_bytes(b"archive")
            return {"packageBytes": 7, "packageSha256": "digest", "signature": "signature"}

        def sign(data, *args):
            return json.dumps({"data": data, "manifest": {}})

        publish = release["publish_files"]
        second = {"version": "0.1.2", "hash": "a" * 40}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            temp = root / "private"
            temp.mkdir()
            args = Namespace(
                app=None, seeds_file=None, arch="arm64", version=target["version"],
                base_url="https://host/release/", notes="One\nTwo", out=root,
                sources=json.dumps([origin, second]),
            )
            with patch.dict(publish.__globals__, app_identity=lambda *a: target, archive=archive, sign=sign):
                publish(args, temp)
            self.assertEqual(len(list(root.glob("*.gz"))), 1)
            for source in (origin, second):
                proof = json.loads((root / f"solir-arm64-{source['hash']}.json").read_text())
                body = json.loads(proof["data"])
                self.assertEqual(body["previousHash"], source["hash"])
                self.assertEqual(body["from"], source["version"])
                self.assertEqual(body["nextHash"], target["hash"])
                self.assertEqual(body["notes"], ["One", "Two"])
                self.assertEqual(body["url"], "https://host/release/Solir-arm64.app.tar.gz")


publisher = runpy.run_path(str(Path(__file__).with_name("publish-desktop.py")))


class PublishTests(unittest.TestCase):
    def test_draft_must_match_exact_uploaded_assets_and_commit(self):
        verify = publisher["check_draft"]
        asset = {"name": "offer", "digest": "sha256:abc", "state": "uploaded"}
        draft = {"tag_name": "v1.2.3", "target_commitish": "commit", "draft": True,
                 "prerelease": False, "assets": [asset]}
        args = ("v1.2.3", "commit", {"offer": "sha256:abc"})
        verify(draft, *args)
        for change in [
            {"draft": False}, {"prerelease": True}, {"tag_name": "v1.2.4"},
            {"target_commitish": "other"}, {"assets": []}, {"assets": [asset, asset]},
            {"assets": [dict(asset, state="open")]}, {"assets": [dict(asset, digest="sha256:def")]},
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify({**draft, **change}, *args)

    def test_stale_latest_or_existing_tag_aborts(self):
        check = publisher["check_remote"]
        for latest, refs in [
            ("v1.2.3", []), ("v1.2.2", [{"ref": "refs/tags/v1.2.3"}]),
        ]:
            def api(route):
                if route == "releases/latest":
                    return {"tag_name": latest}
                return refs
            with patch.dict(check.__globals__, api=api), self.assertRaises(ValueError):
                check("v1.2.3", "1.2.2")

    def test_bootstrap_and_successor_require_both_architectures(self):
        verify = publisher["verify_assets"]
        origins = {arch: [origin] for arch in release["ARCHES"]}
        keys = {"tauri": "key"}
        signed = {}
        with tempfile.TemporaryDirectory() as directory, patch.dict(
            verify.__globals__, check_build=lambda *args: target,
            verified_data=lambda path, *args: dict(signed[path.name])
        ), patch.dict(publisher["release"], key_id=lambda text: text):
            root = Path(directory)
            for arch in release["ARCHES"]:
                dmg = root / f"Solir-1.2.3-{arch}.dmg"
                dmg.write_bytes(b"dmg")
                (root / (dmg.name + ".sha256")).write_text(f"{publisher['digest'](dmg)}  {dmg.name}\n")
                archive = root / f"Solir-{arch}.app.tar.gz"
                archive.write_bytes(b"archive")
                signed[f"identity-{arch}.json"] = target
                signed[f"solir-{arch}-{origin['hash']}.json"] = {
                    "version": "1.2.3", "from": "0.1.1", "previousHash": origin["hash"],
                    "nextHash": target["hash"], "signature": "key", "packageBytes": 7,
                    "packageSha256": publisher["digest"](archive), "notes": ["Ready"],
                    "url": f"https://github.com/skymythos/Solir/releases/download/v1.2.3/{archive.name}",
                }
            for name in signed:
                (root / name).touch()
            args = (root, "1.2.3", "0.1.1", origins, keys, "Ready")
            with self.assertRaises(ValueError):
                verify(root, "1.2.3", "0.1.2", origins, keys, "Ready")
            with self.assertRaises(ValueError):
                verify(root, "1.2.3", "0.1.1", {"arm64": [origin]}, keys, "Ready")
            self.assertEqual(verify(*args), {arch: [target] for arch in release["ARCHES"]})
            (root / "SHA256SUMS.txt").unlink()
            (root / "Solir-x86_64.app.tar.gz").write_bytes(b"altered")
            with self.assertRaises(ValueError):
                verify(*args)


if __name__ == "__main__":
    unittest.main()
