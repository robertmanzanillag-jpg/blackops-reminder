"""Runs a fixed list of commands inside the cloud sandbox and reports only numbers (server/kong-api-checks.ts reads them).

  python3 -I RUNNER start PLAN   starts everything in the background, once
  python3 -I RUNNER wait PLAN    waits up to four minutes and prints one fixed line

The commands belong to code nobody has reviewed yet. Every job gets a new user, a new home and a new copy of the exact
commit, without access to this file, to the plan or to the result, and nothing of it is left for the next job. Nothing they
print is shown: not to the model, not in any log. If that separation cannot be made (it needs root), nothing is run and the
answer is "unsafe"; if the sandbox stops us between two commands, it is "lost".
"""
import hashlib, json, os, pwd, re, shutil, signal, subprocess, sys, time

USERS, WAIT_S, TOTAL_S = "kongcheck", 100, 95 * 60
COUNT = re.compile(rb"^(?:# |\xe2\x84\xb9 )(pass|fail|cancelled|skipped) (\d+)\s*$")
# Not a verdict on the code: the network, the machine or the time ran out.
MACHINE = re.compile(rb"npm error code (?:E(?:CONN\w+|TIMEDOUT|AI_AGAIN|NOTFOUND|NETUNREACH|HOSTUNREACH|PROTO|5\d\d|403|429)|ERR_SOCKET_TIMEOUT|SELF_SIGNED\w*|UNABLE_TO\w*|CERT_\w+)|ENOSPC|No space left on device|JavaScript heap out of memory|Cannot allocate memory")
KEEP = re.compile(r"^(?:https?_proxy|no_proxy|node_extra_ca_certs|ssl_cert_file|ssl_cert_dir|npm_config_\w*(?:proxy|cafile)|node_use_env_proxy)$", re.I)
# Where the platform may leave the files (server/kong-api-checks.ts looks in the same order).
PLACES = ["/mnt/session/uploads/kong-check", "/kong-check"]
SHARED = ["/tmp", "/var/tmp", "/dev/shm"]

def as_user(user, command, **options):
    who = pwd.getpwnam(user)
    return subprocess.Popen(["setpriv", f"--reuid={who.pw_uid}", f"--regid={who.pw_gid}", "--clear-groups", "--no-new-privs", *command], stdin=subprocess.DEVNULL, start_new_session=True, **options)

def sweep(user):
    subprocess.run(["pkill", "-KILL", "-U", str(pwd.getpwnam(user).pw_uid)], check=False)

def git(repo, *args):
    return subprocess.run(["git", "-c", f"safe.directory={repo}", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "--no-replace-objects", "-C", repo, *args], check=True, capture_output=True, text=True).stdout.strip()

def new_user(user, number):
    # A number of its own as well: a freed one would be given to the next user.
    subprocess.run(["useradd", "--uid", str(47001 + number), "--create-home", "--shell", "/usr/sbin/nologin", user], check=True, capture_output=True)
    os.chmod(pwd.getpwnam(user).pw_dir, 0o700)

def forget(user):
    """Nothing a job leaves behind reaches the next one: processes, home and shared folders."""
    sweep(user); uid = str(pwd.getpwnam(user).pw_uid)
    subprocess.run(["find", *[path for path in SHARED if os.path.isdir(path)], "-xdev", "-uid", uid, "-delete"], check=False, capture_output=True)
    shutil.rmtree(pwd.getpwnam(user).pw_dir, ignore_errors=True); subprocess.run(["userdel", "-f", user], check=False, capture_output=True)

def separate(user, paths):
    """True only when the other user can change none of `paths`, nor replace them through a folder above."""
    if os.geteuid() != 0: return False
    for path in paths:
        while True:
            mode = os.stat(path).st_mode
            if mode & 0o022 and not (os.path.isdir(path) and mode & 0o1000): os.chmod(path, mode & ~0o022)
            if as_user(user, ["test", "-w", path]).wait() == 0 and not (os.path.isdir(path) and mode & 0o1000): return False
            if path == "/": break
            path = os.path.dirname(path)
    return True

def run_job(user, repo, job, env, log, deadline):
    out = {"steps": len(job["steps"]), "failed": None, "exit": 0, "machine": False, "pass": 0, "fail": 0, "cancelled": 0, "skipped": 0}
    started, limit = time.time(), min(deadline, time.time() + 60 * job["minutes"])
    for index, step in enumerate(job["steps"]):
        child = as_user(user, ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", step["run"]], cwd=repo, env={**env, **job["env"], **step["env"]}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        os.set_blocking(child.stdout.fileno(), False); rest, tail, code = b"", b"", None
        while True:
            chunk = child.stdout.read(65536)
            if chunk:
                log.write(chunk); tail = (tail + chunk)[-65536:]; *lines, rest = (rest + chunk).split(b"\n"); rest = rest[-4096:]
                for line in lines:
                    hit = COUNT.match(re.sub(rb"\x1b\[[0-9;]*m", b"", line))
                    if hit: out[hit.group(1).decode()] += min(int(hit.group(2)), 1_000_000)
                continue
            code = child.poll()
            if code is not None: break
            if time.time() > limit: code = 124; break
            time.sleep(0.2)
        sweep(user); child.wait()
        if code != 0:
            out["failed"], out["exit"] = index, code
            out["machine"] = not out["fail"] and (code in (124, 126, 127, 137, 143) or code < 0 or bool(MACHINE.search(tail)))
            break
    out["seconds"] = round(time.time() - started); return out

def work(plan, state, archive):
    result = {"v": 1, "sha": plan["sha"], "state": "stopped", "jobs": []}
    try:
        source = f"{state}/source"; os.mkdir(source)
        subprocess.run(["tar", "-xf", archive, "--no-same-owner", "-C", source], check=True, capture_output=True)
        # Bound to the exact commit: git names every file by its content.
        if not genuine(source, plan["sha"]): result["state"] = "other_commit"
        else:
            keep = {key: value for key, value in os.environ.items() if KEEP.match(key)}
            # Certificates of the sandbox's own network may be readable by root only; they are not a secret.
            for key, value in list(keep.items()):
                if os.path.isabs(value) and os.path.isfile(value): copy = f"/usr/local/share/kong-check-{key.lower()}"; shutil.copyfile(value, copy); os.chmod(copy, 0o644); keep[key] = copy
            deadline = time.time() + TOTAL_S
            # Folders in root's own home are closed to the other user.
            path = ":".join([part for part in os.environ.get("PATH", "").split(":") if part.startswith("/") and not f"{part}/".startswith(f"{pwd.getpwuid(0).pw_dir}/")] or ["/usr/local/bin", "/usr/bin", "/bin"])
            with open(f"{state}/log", "wb") as log:
                for number, job in enumerate(plan["jobs"]):
                    # Every job is a machine of its own: new user, new home, new copy.
                    user = f"{USERS}{number}"
                    if number: new_user(user, number)
                    home = pwd.getpwnam(user).pw_dir; repo, temp = f"{home}/code", f"{home}/temp"; os.mkdir(repo); os.mkdir(temp)
                    shutil.copytree(source, f"{repo}/.git")
                    with open(f"{repo}/.git/config", "w") as config: config.write("[core]\n\trepositoryformatversion = 0\n\tbare = false\n")
                    subprocess.run(["chown", "-R", f"{user}:", home], check=True)
                    env = {**keep, "HOME": home, "USER": user, "LANG": "C.UTF-8", "CI": "true", "RUNNER_TEMP": temp, "PATH": path}
                    if as_user(user, ["git", "-C", repo, "checkout", "-q", "-f", plan["sha"]], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).wait() != 0: raise RuntimeError("copy")
                    try: result["jobs"].append(run_job(user, repo, job, env, log, deadline))
                    finally: forget(user)
            result["state"] = "done"
            if any(job["failed"] is not None for job in result["jobs"]):
                # Private: only who holds the API key can download it.
                os.makedirs("/mnt/session/outputs", exist_ok=True)
                with open(f"{state}/log", "rb") as log, open("/mnt/session/outputs/kong-check.log", "wb") as out: log.seek(max(0, os.path.getsize(f"{state}/log") - 300_000)); out.write(log.read())
    except Exception: result["state"] = "stopped"
    save(state, result)

def source_of(plan, path):
    return os.path.join(os.path.dirname(os.path.abspath(path)), plan["source"])

def nearest(path):
    while not os.path.exists(path): path = os.path.dirname(path)
    return path

def genuine(source, sha):
    """The archive holds that commit and nothing that could stand in for it: every object is checked against its own name."""
    if any(os.path.exists(f"{source}/{name}") for name in ("objects/info/alternates", "objects/info/http-alternates", "info/grafts", "info/attributes", "refs/replace")): return False
    if git(source, "rev-parse", "HEAD") != sha or git(source, "for-each-ref"): return False
    return subprocess.run(["git", "--no-replace-objects", "-c", f"safe.directory={source}", "-C", source, "fsck", "--full", "--no-dangling", "--no-progress"], capture_output=True).returncode == 0

def save(state, result):
    with open(f"{state}/result.new", "w") as out: json.dump(result, out, separators=(",", ":"))
    os.rename(f"{state}/result.new", f"{state}/result")

def born(pid):
    """When a process started, or None. A number alone could belong to another one by now."""
    try:
        with open(f"/proc/{pid}/stat") as stat: rest = stat.read().rsplit(")", 1)[1].split(); return None if rest[0] == "Z" else rest[19]
    except OSError: return None

def main():
    mode, path = sys.argv[1], sys.argv[2]
    with open(path, "rb") as source: raw = source.read()
    plan, state = json.loads(raw), f"/var/lib/kong-check-{hashlib.sha256(raw).hexdigest()[:16]}"
    if mode in ("start", "wait") and os.geteuid() != 0:
        print("KONG-CHECK result " + json.dumps({"v": 1, "sha": plan["sha"], "state": "unsafe", "jobs": []}, separators=(",", ":"))); return
    if mode == "start":
        try: os.mkdir(state, 0o700)
        except OSError: print("KONG-CHECK already started or not allowed"); return
        try: new_user(f"{USERS}0", 0); safe = separate(f"{USERS}0", [os.path.abspath(__file__), os.path.abspath(path), source_of(plan, path), state, sys.executable, *[nearest(place) for place in PLACES]])
        except Exception: safe = False
        if not safe: save(state, {"v": 1, "sha": plan["sha"], "state": "unsafe", "jobs": []}); print("KONG-CHECK started"); return
        child = os.fork()
        if child == 0:
            os.setsid(); signal.signal(signal.SIGHUP, signal.SIG_IGN); null = os.open(os.devnull, os.O_RDWR)
            for stream in (0, 1, 2): os.dup2(null, stream)
            with open(f"{state}/worker.new", "w") as out: out.write(f"{os.getpid()} {born(os.getpid())}")
            os.rename(f"{state}/worker.new", f"{state}/worker")
            work(plan, state, source_of(plan, path)); os._exit(0)
        while not os.path.exists(f"{state}/worker") and born(child): time.sleep(0.05)
        print("KONG-CHECK started")
    elif mode == "wait":
        until = time.time() + (float(sys.argv[3]) if len(sys.argv) > 3 else WAIT_S)
        def alive():
            try:
                with open(f"{state}/worker") as worker: pid, since = worker.read().split()
            except (OSError, ValueError): return False
            return born(pid) == since
        while time.time() < until and not os.path.exists(f"{state}/result") and alive(): time.sleep(1)
        gone = not alive()
        try:
            with open(f"{state}/result") as out: print("KONG-CHECK result " + out.read())
        except OSError:
            # The sandbox stopped our process between two commands.
            print("KONG-CHECK result " + json.dumps({"v": 1, "sha": plan["sha"], "state": "lost", "jobs": []}, separators=(",", ":")) if gone else "KONG-CHECK running")

main()
