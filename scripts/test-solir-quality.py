import importlib.util
import subprocess
import socket
import sys
import tempfile
import unittest
from pathlib import Path


class QualitySnapshotTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.repo = Path(directory.name).resolve()
        spec = importlib.util.spec_from_file_location("quality", Path(__file__).with_name("solir-quality.py"))
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.module.ROOT = self.repo
        self.git("init", "-q", "-b", "main")
        self.write("internal/service.go", "before")
        self.write("docs/old.md", "rename")
        self.write("removed.txt", "removed")
        self.write("local.txt", "base")
        self.commit()
        self.branch = "feature/solir-verify-123"
        self.git("switch", "-q", "-c", self.branch)
        self.write("internal/service.go", "after")
        self.write("apps/view.tsx", "view")
        self.write("crates/tool/src/main.rs", "source")
        self.write("scripts/run.sh", "exit 0")
        (self.repo / "scripts/run.sh").chmod(0o755)
        (self.repo / "removed.txt").unlink()
        (self.repo / "docs/old.md").rename(self.repo / "docs/new.md")
        self.commit()
        self.git("switch", "-q", "main")
        self.job = dict(repo=str(self.repo), base=self.git("rev-parse", "HEAD"),
                        branch=self.branch, commit=self.git("rev-parse", self.branch))

    def git(self, *args):
        return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", *args],
                                       cwd=self.repo, text=True).strip()

    def write(self, name, data):
        path = self.repo / name
        path.parent.mkdir(exist_ok=True, parents=True)
        path.write_text(data)

    def commit(self):
        self.git("add", "-A")
        self.git("-c", "user.name=Solir", "-c", "user.email=ci@local", "-c",
                 "commit.gpgsign=false", "commit", "-qm", "test: assemble candidate")

    def test_models_use_candidate_and_local_overlay(self):
        self.write("local.txt", "dirty")
        self.write("internal/sandbox/new.go", "changed")
        self.write(".env.local", "secret")
        files = self.module.model_inputs(["formal/clef/CoordinationWave.tla"])
        self.assertEqual(files, ["formal/clef/CoordinationWave.tla", "internal/sandbox/new.go", "local.txt"])
        self.assertEqual(self.module.model_targets(files), ["model-clef", "model-coordination"])
        self.assertEqual(self.module.model_targets(["packages/i18n/locales/en-US/web.json"]), ["model-i18n"])
        self.assertEqual(self.module.model_targets(["docs/workflow.md"]), [])

    def test_only_runner_writes_the_host_log(self):
        client, server = socket.socketpair()
        command = [sys.executable, "-c", "import os,stat; print(stat.S_ISFIFO(os.fstat(1).st_mode))"]
        with client, server, tempfile.TemporaryFile() as output:
            self.assertEqual(self.module.run_stage(command, self.repo, {}, output, 10, server), 0)
            output.seek(0)
            self.assertEqual(output.read().strip(), b"True")

    def test_disconnected_client_cancels_stage(self):
        client, server = socket.socketpair()
        client.close()
        with server, tempfile.TemporaryFile() as output, self.assertRaisesRegex(RuntimeError, "cancelled"):
            self.module.run_stage([sys.executable, "-c", "import time; time.sleep(30)"],
                                  self.repo, {}, output, 60, server)

    def test_lint_error_keeps_owner_before_long_parallel_output(self):
        path = "packages/ui-react/src/components/workbench/PortsPanel.tsx"
        header = "× eslint(max-lines-per-function): 97 lines. Maximum allowed is 95."
        output = ("test result: ok. 1 passed; 0 failed;\n" + "\x1b[31m" + header + "\x1b[0m\n"
                  + "    [" + path + ":23:8]\n" + ("source\n" * 140)
                  + "Command failed with exit code 1.\nmake: *** [check-stave] Error 1\n" + "other\n" * 800)
        detail = self.module.failure_detail(output)
        self.assertTrue(detail.startswith(header))
        self.assertIn(path, detail)
        self.assertNotIn("other", detail)

    def test_snapshot_tracks_the_prospective_merge(self):
        self.write("local.txt", "local")
        self.write(".env.local", "excluded")
        changed = self.module.revision(self.job, set())
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp)
            self.module.snapshot(target, self.job, changed)
            self.assertEqual((target / "internal/service.go").read_text(), "after")
            self.assertEqual((target / "apps/view.tsx").read_text(), "view")
            self.assertEqual((target / "docs/new.md").read_text(), "rename")
            self.assertTrue((target / "scripts/run.sh").stat().st_mode & 0o100)
            self.assertEqual((target / "local.txt").read_text(), "local")
            for name in [".env.local", "docs/old.md", "removed.txt"]:
                self.assertFalse((target / name).exists())
        self.assertEqual((self.repo / "internal/service.go").read_text(), "before")

    def test_protected_paths_links_and_drift_are_blocked(self):
        for path in ["../bad", ".git/config", "x/.env", "keys/id_ed25519", "x/p.pem", "/absolute"]:
            self.assertFalse(self.module.source_path(path))
        revision = self.module.revision
        with self.assertRaisesRegex(ValueError, "scope"):
            revision(self.job, {"apps/view.tsx"})
        with self.assertRaisesRegex(ValueError, "target moved"):
            revision(dict(self.job, base="0" * 40), set())
        with self.assertRaisesRegex(ValueError, "candidate moved"):
            revision(dict(self.job, commit="0" * 40), set())
        self.write("internal/service.go", "mine")
        with self.assertRaisesRegex(ValueError, "overlap"):
            revision(self.job, set())
        self.git("restore", "internal/service.go")
        self.job["branch"] = self.branch + "-link"
        self.git("switch", "-q", "-c", self.job["branch"])
        (self.repo / "link").symlink_to("local.txt")
        self.commit()
        self.job["commit"] = self.git("rev-parse", "HEAD")
        self.git("switch", "-q", "main")
        changed = revision(self.job, set())
        with tempfile.TemporaryDirectory() as temp, self.assertRaisesRegex(ValueError, "regular"):
            self.module.snapshot(Path(temp), self.job, changed)


if __name__ == "__main__":
    unittest.main()
