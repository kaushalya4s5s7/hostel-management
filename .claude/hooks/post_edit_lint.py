#!/usr/bin/env python3
"""PostToolUse sensor: after every Edit/Write of a source file, auto-fix with ESLint, format
with Prettier, then report any remaining lint errors back to the agent (exit 2).

Type checking (tsc) is too slow per edit; scripts/verify.sh runs it."""

import json
import os
import subprocess
import sys

ROOT = os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd()
LINTED = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
FORMATTED = LINTED + (".json", ".css", ".yml", ".yaml")  # Markdown is prose (.prettierignore)
SKIP_DIRS = ("node_modules", ".next", "coverage", "drizzle/meta", "playwright-report")

data = json.load(sys.stdin)
path = os.path.abspath((data.get("tool_input") or {}).get("file_path", "") or "")
if not path.startswith(ROOT + os.sep) or not path.endswith(FORMATTED):
    sys.exit(0)
rel = os.path.relpath(path, ROOT)
if any(part in rel for part in SKIP_DIRS) or rel.startswith("docs/product/"):
    sys.exit(0)

bin_dir = os.path.join(ROOT, "node_modules", ".bin")
eslint, prettier = os.path.join(bin_dir, "eslint"), os.path.join(bin_dir, "prettier")
if not os.path.exists(eslint) or not os.path.exists(prettier):
    sys.exit(0)  # not initialised; verify.sh exits 3 and says so

if path.endswith(LINTED):
    subprocess.run([eslint, "--fix", "--quiet", path], cwd=ROOT, capture_output=True)
subprocess.run([prettier, "--write", "--log-level", "silent", path], cwd=ROOT, capture_output=True)

if path.endswith(LINTED):
    left = subprocess.run(
        [eslint, "--max-warnings", "0", path], cwd=ROOT, capture_output=True, text=True
    )
    if left.returncode != 0:
        print(
            f"Lint errors remain in {rel} (auto-fix already applied):\n{left.stdout[-3000:]}",
            file=sys.stderr,
        )
        sys.exit(2)
