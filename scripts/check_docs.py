#!/usr/bin/env python3
"""Keep the agent-facing docs true (run by scripts/verify.sh).

Agents trust AGENTS.md / CLAUDE.md / ARCHITECTURE.md literally, so a stale line is worse than
none. This fails when:

1. a current-state doc references a repo path (in `backticks` or a markdown link) that does
   not exist;
2. a guide claims a Next.js / React version that differs from package.json;
3. a guide outgrows its budget (long instruction files are followed less reliably);
4. a doc's structure is broken (not exactly one H1, a skipped heading level), or a
   .claude/ agent or command lacks the frontmatter Claude Code reads.

Design records (docs 01–10, specs, plans) describe files that do not exist yet on purpose, so
they get the structure check only. The PRD in docs/product/ is kept exactly as given.
Spec and ticket frontmatter is validated separately by scripts/plan.py.

    python3 scripts/check_docs.py      # exit 0 = docs match the repo
"""

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GUIDES = [
    "AGENTS.md", "CLAUDE.md", "ARCHITECTURE.md", "README.md", "GLOSSARY.md",
    "docs/README.md", "docs/PIPELINE.md", "docs/tech-debt.md", "docs/design/codemap-features.md",
    "docs/agents/issue-tracker.md", "docs/agents/domain.md", "docs/agents/triage-labels.md",
]
GLOBS = [".claude/commands/*.md", ".claude/agents/*.md", "docs/**/*.md", "src/**/AGENTS.md",
         "tests/**/AGENTS.md", "e2e/**/AGENTS.md"]
# Structure check only: these describe the planned system, or keep history on purpose.
DESIGN_RECORDS = ("docs/design/", "docs/research/", "docs/decisions/", "docs/roadmap/",
                  "docs/architecture/", "docs/specs/", "docs/plans/", "docs/harness/")
EXCLUDED = ("docs/product/",)  # given by the company, never edited or checked
REQUIRED_FRONTMATTER = {
    ".claude/agents/": {"name", "description", "tools"},
    ".claude/commands/": {"description"},
}
BUDGETS = {"AGENTS.md": 120, "CLAUDE.md": 60, "ARCHITECTURE.md": 160}
NESTED_BUDGET = 60
EXTENSIONS = {".md", ".py", ".sh", ".txt", ".yml", ".yaml", ".toml", ".json", ".ts", ".tsx",
              ".mjs", ".cjs", ".js", ".css", ".sql"}
TOKEN = re.compile(r"`([^`\s]+)`|\]\(([^)\s#]+)")
SKIP = re.compile(
    r"^(https?:|mailto:|[A-Z_]+=|-|\.|\$|@|~|/api/|/portal|/\[|node:)"
    r"|^([a-z]/)+[a-z]$"  # unit notation such as s/m/h/d
    r"|^(text|application|image|message|audio|video|multipart)/"  # MIME types
)
SLASH_COMMAND = re.compile(r"^/[a-z][a-z-]*$")
PACKAGE_SCOPE = re.compile(r"^@?[a-z0-9-]+/[a-z0-9-]+$")  # `@aws-sdk/client-s3`, `date-fns/tz`


def tracked_names() -> set[str]:
    skip = {".git", "node_modules", ".next", "coverage"}
    return {p.name for p in ROOT.rglob("*") if not skip.intersection(p.parts)}


def exists(token: str, doc: Path) -> bool:
    token = re.sub(r":\d+(-\d+)?$", "", token.rstrip("/,.:;"))
    for base in (ROOT, doc.parent):
        if (base / token.lstrip("/")).exists():
            return True
    return False


def looks_like_path(token: str) -> bool:
    if SKIP.match(token) or SLASH_COMMAND.match(token):
        return False
    if any(ch in token for ch in "<>*{}|()[]=,'\""):
        return False
    if "/" in token:
        first = token.split("/", 1)[0]
        known_roots = {"src", "docs", "scripts", "tests", "e2e", "drizzle", "public",
                       ".claude", "infra", ".github"}
        return first in known_roots or bool(Path(token).suffix in EXTENSIONS)
    return Path(token).suffix in EXTENSIONS


def frontmatter(text: str) -> tuple[set[str] | None, str]:
    if not text.startswith("---\n") or "\n---\n" not in text[4:]:
        return None, text
    end = text.index("\n---\n", 4)
    keys = {line.split(":", 1)[0].strip() for line in text[4:end].splitlines()
            if ":" in line and not line.startswith((" ", "#"))}
    return keys, text[end + 5:]


def structure_problems(rel: str, text: str) -> list[str]:
    problems = []
    keys, body = frontmatter(text)
    for prefix, required in REQUIRED_FRONTMATTER.items():
        if rel.startswith(prefix):
            missing = required - (keys or set())
            if missing:
                problems.append(f"{rel}: frontmatter missing {sorted(missing)}")
            return problems  # prompt bodies: headings are free-form
    levels, fenced = [], False
    for line in body.splitlines():
        if line.lstrip().startswith("```"):
            fenced = not fenced
        elif not fenced and re.match(r"^#{1,6} ", line):
            levels.append(len(line) - len(line.lstrip("#")))
    if levels.count(1) != 1:
        problems.append(f"{rel}: has {levels.count(1)} H1 headings; use exactly one title")
    for before, after in zip(levels, levels[1:], strict=False):
        if after > before + 1:
            problems.append(f"{rel}: heading jumps from H{before} to H{after}")
            break
    return problems


def all_docs() -> list[str]:
    found = set(GUIDES)
    for pattern in GLOBS:
        found.update(str(p.relative_to(ROOT)) for p in ROOT.glob(pattern)
                     if "node_modules" not in p.parts)
    return sorted(d for d in found if not d.startswith(EXCLUDED))


def installed_versions() -> dict[str, str]:
    pkg = json.loads((ROOT / "package.json").read_text())
    deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
    out = {}
    for name, label in (("next", "Next.js"), ("react", "React")):
        if name in deps:
            out[label] = re.sub(r"^[^\d]*", "", deps[name])
    return out


def main() -> int:
    problems = []
    known = tracked_names()
    versions = installed_versions()

    for rel in all_docs():
        doc = ROOT / rel
        if not doc.exists():
            problems.append(f"{rel}: listed in check_docs.GUIDES but missing")
            continue
        text = doc.read_text()
        problems.extend(structure_problems(rel, text))
        if rel.startswith(DESIGN_RECORDS):
            continue
        lines = text.count("\n") + 1
        budget = BUDGETS.get(rel) or (NESTED_BUDGET if rel.endswith("/AGENTS.md") else None)
        if budget and lines > budget:
            problems.append(f"{rel}: {lines} lines > budget {budget}; move detail into docs/")
        for match in TOKEN.finditer(text):
            token = match.group(1) or match.group(2)
            bare = "/" not in token.rstrip("/")
            if bare and token.rstrip("/") in known:
                continue
            if PACKAGE_SCOPE.match(token) and not token.startswith(("src/", "docs/", "e2e/")):
                if token.split("/", 1)[0] not in {"scripts", "tests", "drizzle", "public"}:
                    continue
            if looks_like_path(token) and not exists(token, doc):
                problems.append(f"{rel}: references `{token}`, which does not exist")
        if rel in GUIDES:
            for label, installed in versions.items():
                pattern = rf"{re.escape(label)} (\d+(?:\.\d+)*)\b"
                for claimed in re.findall(pattern, text):
                    if not installed.startswith(claimed):
                        problems.append(f"{rel}: says {label} {claimed}, package.json has "
                                        f"{installed}")

    for problem in problems:
        print(f"STALE DOC  {problem}")
    print(f"check_docs: {len(all_docs())} Markdown files, {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
