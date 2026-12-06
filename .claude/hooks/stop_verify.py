#!/usr/bin/env python3
"""Stop sensor: the agent may not finish a turn while scripts/verify.sh is RED.

- Skips the run if no gated file changed since the last green run (fingerprint).
- Retry cap: after MAX_BLOCKS blocked stops in one session it lets the agent stop and tells
  it to escalate to the human instead of looping forever.
- Exit 3 from verify.sh (environment not initialised) is reported once, never trapped."""

import hashlib
import json
import os
import subprocess
import sys

MAX_BLOCKS = 2
ROOT = os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
STATE = os.path.join(ROOT, ".claude", ".state")
os.makedirs(STATE, exist_ok=True)

GATED_DIRS = ["src", "tests", "e2e", "drizzle", "scripts", "docs", ".claude"]
GATED_ROOT_FILES = [
    "package.json", "pnpm-lock.yaml", "tsconfig.json", "next.config.ts", "eslint.config.mjs",
    "prettier.config.mjs", "vitest.config.ts", ".dependency-cruiser.cjs", "drizzle.config.ts",
    "AGENTS.md", "CLAUDE.md", "ARCHITECTURE.md", "README.md", "GLOSSARY.md",
]
SKIP_DIRS = {"node_modules", ".next", ".state", "coverage", "playwright-report", "test-results"}

data = json.load(sys.stdin)
session = data.get("session_id", "unknown")
counter_file = os.path.join(STATE, f"stop-blocks-{session}")
green_file = os.path.join(STATE, "last-green")


def fingerprint() -> str:
    h = hashlib.sha256()
    paths = [os.path.join(ROOT, f) for f in GATED_ROOT_FILES]
    for d in GATED_DIRS:
        for base, dirs, files in os.walk(os.path.join(ROOT, d)):
            dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS)
            paths.extend(os.path.join(base, f) for f in sorted(files))
    for p in paths:
        if os.path.isfile(p):
            st = os.stat(p)
            h.update(f"{p}:{st.st_mtime_ns}:{st.st_size}".encode())
    return h.hexdigest()


def read(path: str, default: str = "") -> str:
    try:
        with open(path) as fh:
            return fh.read().strip()
    except OSError:
        return default


VERIFY = os.path.join(ROOT, "scripts", "verify.sh")
if not os.path.isfile(VERIFY):
    sys.exit(0)

fp = fingerprint()
if read(green_file) == fp:
    sys.exit(0)

run = subprocess.run([VERIFY], cwd=ROOT, capture_output=True, text=True)
if run.returncode == 0:
    with open(green_file, "w") as fh:
        fh.write(fp)
    if os.path.exists(counter_file):
        os.remove(counter_file)
    sys.exit(0)

if run.returncode == 3:
    if not os.path.exists(counter_file):
        with open(counter_file, "w") as fh:
            fh.write(str(MAX_BLOCKS))
        print(
            "scripts/verify.sh could not run: environment not initialised. "
            "Run scripts/init.sh, then scripts/verify.sh.\n" + run.stderr[-1000:],
            file=sys.stderr,
        )
        sys.exit(2)
    sys.exit(0)

blocks = int(read(counter_file, "0") or 0) + 1
with open(counter_file, "w") as fh:
    fh.write(str(blocks))

if blocks > MAX_BLOCKS:
    print(json.dumps({
        "systemMessage": f"verify.sh still RED after {MAX_BLOCKS} fix attempts. "
                         "Escalating to the human: see the failures above."
    }))
    sys.exit(0)

print(
    f"scripts/verify.sh is RED (attempt {blocks}/{MAX_BLOCKS}). You are not done. Fix the root "
    "cause; do not weaken or skip tests.\n\n" + run.stdout[-4000:],
    file=sys.stderr,
)
sys.exit(2)
