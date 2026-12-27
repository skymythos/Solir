import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import select
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=ROOT)


def source_path(name):
    if not name or name.startswith("/") or any(ch in name for ch in "\r\n\t\\"):
        return False
    for part in name.casefold().split("/"):
        if part in {"", ".", "..", ".git", ".aws", ".kube", ".ssh", ".gnupg", "node_modules"}:
            return False
        if part.startswith((".env", "id_ed25519", "id_rsa")) or part.endswith((".pem", ".key", ".p12", ".pfx")):
            return False
    return True


def revision(job, scope):
    base, commit, branch = job["base"], job["commit"], job["branch"]
    if job["repo"] != str(ROOT) or not re.fullmatch(r"feature/solir-verify-[\w-]+", branch):
        raise ValueError("unexpected project or verification branch")
    if not all(re.fullmatch(r"[a-f0-9]{40}", value) for value in (base, commit)):
        raise ValueError("invalid revision")
    if git("rev-parse", "HEAD").decode().strip() != base:
        raise ValueError("target moved")
    if git("rev-parse", "refs/heads/" + branch).decode().strip() != commit:
        raise ValueError("candidate moved")
    if git("show", "-s", "--format=%P", commit).decode().strip() != base:
        raise ValueError("unexpected parent")
    changed = git("diff", "--no-renames", "--name-only", "-z", base, commit, "--").decode().split("\0")[:-1]
    if not changed or not all(source_path(p) for p in changed):
        raise ValueError("protected or invalid candidate path")
    if scope and not set(changed) <= scope:
        raise ValueError("candidate outside local CI scope")
    if git("--literal-pathspecs", "status", "--porcelain", "--ignored", "--untracked-files=all", "--", *changed):
        raise ValueError("candidate overlaps local changes")
    return changed


def snapshot(dest, job, changed):
    names = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").decode()
    for name in names.split("\0"):
        if name in changed or not source_path(name):
            continue
        src = ROOT / name
        if src.resolve() != src:
            raise ValueError("unexpected symlink: " + name)
        if not src.is_file():
            continue
        (dest / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dest / name)
    entries = git("--literal-pathspecs", "ls-tree", "-rz", job["commit"], "--", *changed)
    for entry in entries.split(b"\0")[:-1]:
        header, path = entry.decode().split("\t", 1)
        mode, kind, oid = header.split()
        if path not in changed or mode not in {"100644", "100755"} or kind != "blob":
            raise ValueError("expected regular source files")
        target = dest / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as f:
            f.write(git("cat-file", "blob", oid))
        target.chmod(int(mode, 8) & 0o777)
    env = dict(PATH=os.environ["PATH"], HOME=str(dest.parent), GIT_CONFIG_NOSYSTEM="1")
    for args in [["init", "-q", "-b", "main"], ["add", "-f", "."],
                 ["-c", "maintenance.auto=false", "-c", "gc.auto=0",
                  "-c", "user.name=Solir", "-c", "user.email=ci@local",
                  "commit", "-qm", "test: verify integration snapshot"]]:
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", *args], cwd=dest, env=env, check=True)


def copy_dependencies(dest):
    for directory in [ROOT, *ROOT.glob("apps/*"), *ROOT.glob("packages/*")]:
        if not (directory / "package.json").is_file():
            continue
        deps = directory / "node_modules"
        if deps.is_dir() and deps.resolve() == deps:
            target = dest / deps.relative_to(ROOT)
            target.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["cp", "-cR", deps, target], check=True)
    shim = dest / "node_modules/.bin/pnpm"
    if not shim.exists():
        shim.write_text('#!/bin/sh\nexec "' + shutil.which("pnpm") + '" "$@"\n')
        shim.chmod(0o700)


def failure_detail(text):
    text = re.sub(r"\x1b\[[0-9;]*m", "", text)
    diagnostic = re.search(
        r"(?im)^[ \t]*(?:× |✖ |--- FAIL:|FAIL[ \t]|panic:|error(?:\[\w+\])?:|"
        r"UNFORMATTED GO FILES:|[^\n]+?(?:error TS\d+:|\.(?:go|ts|tsx|rs|swift):\d+:))", text)
    if diagnostic:
        return text[diagnostic.start():diagnostic.start() + 2400].split("\nmake: ***")[0].strip()
    end = re.search(r"(?im)^.*(?:command failed|make: \*\*\*|not formatted|formatting issues found)", text)
    if end:
        return text[max(0, end.start() - 1900):end.end() + 300].strip()
    return text[-2400:]


def tool(*args):
    return Path(subprocess.check_output(args, text=True).strip()).resolve()


def build_environment(root):
    home = root / "home"
    temp = root / "t"
    home.mkdir(exist_ok=True)
    temp.mkdir(exist_ok=True)
    swift = tool("xcrun", "--find", "swiftc").parent
    sdk = tool("xcrun", "--show-sdk-path")
    rust = tool("rustc", "--print", "sysroot")
    go = tool("go", "env", "GOROOT")
    modules = tool("go", "env", "GOMODCACHE")
    mise = Path.home() / ".local/share/mise/installs"
    lean = mise / "lean/latest/bin/lean"
    tla = mise / "http-tla2tools/latest/tla2tools.jar"
    bins = [root / "tools", tool("xcrun", "--find", "make").parent, swift, rust / "bin", go / "bin", os.environ["PATH"]]
    env = dict(HOME=str(home), PATH=os.pathsep.join(map(str, bins)), TMPDIR=str(temp) + "/",
               JAVA_TOOL_OPTIONS="-Djava.io.tmpdir=" + str(temp), USER="solir", LANG="en_US.UTF-8", CI="true", SDKROOT=str(sdk),
               CLANG_MODULE_CACHE_PATH=str(home / "clang"), SWIFT_MODULECACHE_PATH=str(home / "swift"),
               GOPROXY="off", GOTOOLCHAIN="local", GOMODCACHE=str(modules), GOTELEMETRY="off",
               SOLIR_VULN_DB=(root / "db").as_uri(), CARGO_NET_OFFLINE="true", CARGO_HOME=str(home / ".cargo"),
               LEAN_BIN=str(lean), TLA2TOOLS_JAR=str(tla), JAVA_HOME=os.environ.get("JAVA_HOME",""))
    policy = """(version 1)
    (allow default)
    (deny network*)
    (allow network-bind)
    (allow network-inbound (local ip "localhost:*"))
    (allow network* (local unix-socket (subpath (param "WORK"))))
    (deny file-write*)
    (allow file-write* (subpath (param "WORK")) (literal "/dev/null") (literal "/dev/tty"))
    (deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/private/var/folders"))
    (allow file-read-metadata (literal (param "PARENT")) (literal "/private/tmp") (literal "/Users") (literal (param "USERHOME")) (subpath (param "MISEBASE")))
    (allow file-read* (subpath (param "WORK")) (subpath (param "MISE"))
        (subpath (param "GO")) (subpath (param "MOD")) (subpath (param "RUST")))
    """
    args = ["sandbox-exec"]
    for name, path in dict(WORK=root, PARENT=root.parent, USERHOME=Path.home(), MISE=mise, MISEBASE=mise.parent.parent.parent, GO=go, MOD=modules, RUST=rust).items():
        args.extend(["-D", name + "=" + str(path)])
    return env, [*args, "-p", policy]


def prepare_tools(root):
    tools = root / "tools"
    tools.mkdir(exist_ok=True)
    deadcode = shutil.which("deadcode")
    if not deadcode:
        raise FileNotFoundError("deadcode")
    shutil.copy2(deadcode, tools / "deadcode")
    cargo = Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo"))
    registry = root / "home/.cargo/registry"
    registry.parent.mkdir(parents=True, exist_ok=True)
    if not registry.exists():
        subprocess.run(["cp", "-cR", cargo / "registry", registry], check=True)
    if not (root / "db").exists():
        archive = root / "vulndb.zip"
        subprocess.run(["curl", "--max-time", "40", "--retry", "2", "-fsS", "https://vuln.go.dev/vulndb.zip", "-o", archive], check=True)
        shutil.unpack_archive(archive, root / "db")

def run_stage(command, dest, env, output, timeout, connection):
    deadline = time.monotonic() + timeout
    with subprocess.Popen(command, cwd=dest, env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as proc:
        try:
            streams = [connection, proc.stdout]
            while len(streams) > 1 or proc.poll() is None:
                if time.monotonic() >= deadline:
                    raise RuntimeError("quality check timed out")
                ready, _, _ = select.select(streams, [], [], 0.25)
                if connection in ready:
                    raise RuntimeError("quality check cancelled")
                if proc.stdout not in ready:
                    continue
                chunk = proc.stdout.read1(65536)
                if not chunk:
                    streams.remove(proc.stdout)
                    continue
                output.write(chunk)
                output.flush()
            if proc.returncode < 0:
                raise RuntimeError("quality check interrupted")
            return proc.returncode
        finally:
            if proc.poll() is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def model_inputs(changed):
    dirty = git("diff", "--name-only", "--no-renames", "-z", "HEAD").decode().split("\0")
    new = git("ls-files", "--others", "--exclude-standard", "-z").decode().split("\0")
    return sorted({path for path in [*changed, *dirty, *new] if source_path(path)})


def model_targets(files):
    routes = json.loads(Path(__file__).with_name("model-scope.json").read_text())
    if set(routes) != {"model-clef", "model-coordination", "model-i18n"}:
        raise ValueError("unexpected model targets")
    return [name for name, patterns in routes.items()
            if any(re.search(pattern, path + "/", re.I) for pattern in patterns for path in files)]


def run_checks(dest, log, connection, changed):
    root = dest.parent
    models = model_targets(model_inputs(changed))
    rules = root / "gate.mk"
    rules.write_bytes((ROOT / "Makefile").read_bytes())
    native = root / "native"
    subprocess.run(["cp", "-cR", dest, native], check=True)
    home = root / "native-home"
    home.mkdir()
    keys = ["PATH", "LANG", "USER", "TMPDIR", "GOTOOLCHAIN", "GOROOT", "GOMODCACHE", "GOCACHE"]
    env = {key: os.environ[key] for key in keys if key in os.environ}
    env.update(HOME=str(home), CFFIXED_USER_HOME=str(home), GOMODCACHE=str(tool("go", "env", "GOMODCACHE")),
               GOTELEMETRY="off", GOPROXY="off", CI="true")
    with log.open("wb") as output:
        result = run_stage(["make", "-j2", "-f", rules, "test-go", "test-swift"], native, env, output, 360, connection)
        if result:
            return result
        prepare_tools(root)
        copy_dependencies(dest)
        env, sandbox = build_environment(root)
        command = [*sandbox, "make", "-j3", "-f", rules, "SOLIR_MODELS=" + " ".join(models), "check-isolated"]
        return run_stage(command, dest, env, output, 480, connection)


def check(job, scope, connection):
    changed = revision(job, scope)
    evidence = ROOT / ".solir-verify-evidence" / "quality"
    evidence.mkdir(parents=True, exist_ok=True)
    log = evidence / (job["commit"] + ".log")
    print(job["commit"], log, flush=True)
    with tempfile.TemporaryDirectory(dir="/private/tmp", prefix="solir-ci-") as tmp:
        dest = Path(tmp) / "src"
        dest.mkdir()
        snapshot(dest, job, changed)
        revision(job, scope)
        result = run_checks(dest, log, connection, changed)
        revision(job, scope)
        if result:
            detail = failure_detail(log.read_text(errors="replace"))
            return "fail", detail.replace(tmp + "/src/", "").replace(tmp + "/native/", "")
        return "pass", ""


def serve(path, scope):
    if not all(source_path(p) for p in scope):
        raise ValueError("specify the exact project files to verify")
    if not path.is_absolute() or path.parent.stat().st_mode & 0o077:
        raise ValueError("use a private socket directory")
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(str(path))
        server.listen(1)
        print("Quality runner ready", flush=True)
        server.settimeout(1)
        while path.exists():
            try:
                connection, _ = server.accept()
            except socket.timeout:
                continue
            with connection:
                connection.settimeout(10)
                job = {}
                try:
                    raw = json.loads(connection.makefile("rb").readline(4096))
                    if not isinstance(raw, dict) or not all(isinstance(v, str) for v in raw.values()):
                        raise ValueError("invalid request")
                    job = raw
                    status, detail = check(job, scope, connection)
                except (ValueError, KeyError, OSError, RuntimeError, subprocess.SubprocessError, shutil.ReadError) as error:
                    status, detail = "error", str(error)
                print(status, detail[-500:], flush=True)
                reply = dict(commit=job.get("commit"), status=status, detail=detail)
                try:
                    connection.sendall(json.dumps(reply, ensure_ascii=False).encode())
                except OSError:
                    continue
                if status == "pass" and scope:
                    return


if __name__ == "__main__":
    serve(Path(sys.argv[1]), set(sys.argv[2:]))
