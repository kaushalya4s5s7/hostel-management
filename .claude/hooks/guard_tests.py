#!/usr/bin/env python3
"""PreToolUse guard: block the "make CI green by weakening the tests" move.

Deterministic, so it can't be argued with:
- adding a skip/only/fixme marker to a test file (Vitest or Playwright) → blocked;
- deleting a test file or test folder with rm / git rm → blocked.
A test that is genuinely wrong is a conversation with the human, not an edit.
"""

import json
import re
import sys

# Vitest: it.skip / test.skip / describe.skip / *.only / *.todo / xit / xdescribe / skipIf / runIf
# Playwright: test.skip / test.fixme / test.fail / test.only / test.describe.skip
SKIP = re.compile(
    r"\b(?:it|test|describe|bench|suite)(?:\.describe)?(?:\.concurrent|\.sequential)?"
    r"\.(?:skip|only|todo|fixme|fail|skipIf|runIf)\b"
    r"|\bx(?:it|test|describe)\s*\("
    r"|\bf(?:it|describe)\s*\("
)
TEST_PATH = re.compile(
    r"(^|/)(tests?/|e2e/|__tests__/)|\.(test|spec)\.(ts|tsx|js|jsx|mts|cts)$"
)

data = json.load(sys.stdin)
tool = data.get("tool_name", "")
inp = data.get("tool_input") or {}


def block(msg: str) -> None:
    print(msg, file=sys.stderr)
    sys.exit(2)


if tool == "Bash":
    cmd = inp.get("command", "")
    # rm / git rm in command position only (start, or after ; & | && || or a newline).
    rm_cmd = r"(?:^|[;&|]\s*|\n\s*)(?:sudo\s+)?(?:git\s+rm|rm)\s[^;&|\n]*"
    target = r"(?:\btests?\b|\be2e\b|__tests__|\.(?:test|spec)\.[cm]?[jt]sx?\b)"
    if re.search(rm_cmd + target, cmd):
        block(
            "Harness guard: deleting test files is blocked. Fix the code under test. "
            "If a test is genuinely obsolete, stop and ask the human to approve removing it."
        )
    sys.exit(0)

path = inp.get("file_path", "")
if not TEST_PATH.search(path):
    sys.exit(0)

old = inp.get("old_string", "") or ""
new = inp.get("new_string", "") or inp.get("content", "") or ""
for e in inp.get("edits") or []:
    old += e.get("old_string", "")
    new += e.get("new_string", "")

if len(SKIP.findall(new)) > len(SKIP.findall(old)):
    block(
        "Harness guard: adding skip/only/todo/fixme markers to tests is blocked. Make the code "
        "pass the test. If the test itself is wrong, stop and explain why to the human first."
    )
