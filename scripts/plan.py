#!/usr/bin/env python3
"""Specs and tickets as machine-readable files (YAML frontmatter), stdlib only.

One plan format for every consumer: humans, Claude Code (/slice, /feature), Matt Pocock's
skills (/to-tickets, /triage) and the headless loop (scripts/loop.sh).

    python3 scripts/plan.py validate            # every spec and ticket; exit 1 on problems
    python3 scripts/plan.py next docs/plans/X   # path of the next ticket an agent should take
    python3 scripts/plan.py remaining docs/plans/X
    python3 scripts/plan.py status              # one line per ticket, for orientation

Formats: docs/harness/spec-template.md, docs/harness/ticket-template.md.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPECS = ROOT / "docs" / "specs"
PLANS = ROOT / "docs" / "plans"

SPEC_KEYS = {"type", "feature", "status", "owner", "plan"}
SPEC_STATUS = {"draft", "approved"}
TICKET_KEYS = {"type", "id", "feature", "status", "spec", "depends_on", "acs"}
# /wayfinder question tickets (docs/agents/issue-tracker.md): no spec, a `kind` instead.
QUESTION_KEYS = {"type", "id", "kind", "status", "depends_on"}
# The five triage roles (docs/agents/triage-labels.md) plus the work states.
TICKET_STATUS = {
    "needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix",
    "claimed", "blocked", "resolved",
}
DONE = {"resolved", "wontfix"}
AC_LINE = re.compile(r"^- (AC\d+):", re.M)


def parse_frontmatter(path: Path) -> tuple[dict, str] | tuple[None, str]:
    """Return (fields, body). Supports the subset we write: `key: value` and `key: [a, b]`."""
    text = path.read_text()
    if not text.startswith("---\n"):
        return None, text
    end = text.find("\n---\n", 4)
    if end == -1:
        return None, text
    fields = {}
    for line in text[4:end].splitlines():
        line = line.split(" #", 1)[0].rstrip()
        if not line.strip():
            continue
        key, _, value = line.partition(":")
        value = value.strip()
        if value.startswith("[") and value.endswith("]"):
            fields[key.strip()] = [v.strip() for v in value[1:-1].split(",") if v.strip()]
        else:
            fields[key.strip()] = value
    return fields, text[end + 5:]


def load():
    specs, tickets = {}, {}
    for path in sorted(SPECS.glob("*.md")):
        if path.name == "README.md":
            continue
        fields, body = parse_frontmatter(path)
        specs[path] = (fields, body)
    for path in sorted(PLANS.glob("*/[0-9][0-9]-*.md")):
        fields, body = parse_frontmatter(path)
        tickets[path] = (fields, body)
    return specs, tickets


def validate() -> list[str]:
    problems = []
    specs, tickets = load()
    spec_acs: dict[str, set[str]] = {}
    for path, (fields, body) in specs.items():
        rel = path.relative_to(ROOT)
        if fields is None:
            problems.append(f"{rel}: missing frontmatter (see docs/harness/spec-template.md)")
            continue
        missing = SPEC_KEYS - fields.keys()
        if missing:
            problems.append(f"{rel}: frontmatter missing {sorted(missing)}")
        if fields.get("type") != "spec":
            problems.append(f"{rel}: type must be 'spec'")
        if fields.get("status") not in SPEC_STATUS:
            problems.append(f"{rel}: status {fields.get('status')!r} not in {sorted(SPEC_STATUS)}")
        if fields.get("feature") != path.stem:
            problems.append(f"{rel}: feature must equal the file name ({path.stem})")
        if fields.get("plan") and not (ROOT / fields["plan"]).exists():
            problems.append(f"{rel}: plan {fields['plan']} does not exist")
        spec_acs[str(rel)] = set(AC_LINE.findall(body))

    ids = {f.get("id"): p for p, (f, _) in tickets.items() if f}
    covered: dict[str, set[str]] = {}
    for path, (fields, _) in tickets.items():
        rel = path.relative_to(ROOT)
        if fields is None:
            problems.append(f"{rel}: missing frontmatter (see docs/harness/ticket-template.md)")
            continue
        kind = fields.get("type")
        if kind not in {"ticket", "question"}:
            problems.append(f"{rel}: type must be 'ticket' or 'question'")
            continue
        missing = (TICKET_KEYS if kind == "ticket" else QUESTION_KEYS) - fields.keys()
        if missing:
            problems.append(f"{rel}: frontmatter missing {sorted(missing)}")
            continue
        expected_id = f"{path.parent.name}-{path.name[:2]}"
        if fields["id"] != expected_id:
            problems.append(f"{rel}: id must be {expected_id} (folder + number)")
        if fields["status"] not in TICKET_STATUS:
            problems.append(f"{rel}: status {fields['status']!r} not in {sorted(TICKET_STATUS)}")
        spec = fields.get("spec")
        if kind == "question":
            pass
        elif spec not in spec_acs:
            problems.append(f"{rel}: spec {spec} not found in docs/specs/")
        else:
            unknown = set(fields["acs"]) - spec_acs[spec]
            if unknown:
                problems.append(f"{rel}: acs {sorted(unknown)} are not in {spec}")
            covered.setdefault(spec, set()).update(fields["acs"])
        for dep in fields["depends_on"]:
            if dep not in ids:
                problems.append(f"{rel}: depends_on {dep} is not a ticket id")
            elif fields["status"] == "resolved":
                dep_fields, _ = tickets[ids[dep]]
                if dep_fields.get("status") not in DONE:
                    problems.append(f"{rel}: resolved, but its dependency {dep} is not")

    # Phase 3 gate (docs/PIPELINE.md): every AC of an approved spec is covered by a ticket.
    for path, (fields, _) in specs.items():
        rel = str(path.relative_to(ROOT))
        if fields and fields.get("status") == "approved":
            gap = spec_acs.get(rel, set()) - covered.get(rel, set())
            if gap:
                problems.append(f"{rel}: approved, but no ticket covers {sorted(gap)}")
    return problems


def plan_tickets(plan_dir: str):
    _, tickets = load()
    folder = (ROOT / plan_dir).resolve()
    mine = {p: f for p, (f, _) in tickets.items() if f and p.parent == folder}
    status_by_id = {f["id"]: f["status"] for _, (f, _) in tickets.items() if f}
    return mine, status_by_id


def next_ticket(plan_dir: str) -> Path | None:
    """First ready-for-agent ticket (by number) whose dependencies are all done."""
    mine, status_by_id = plan_tickets(plan_dir)
    for path, fields in sorted(mine.items()):
        if fields["status"] != "ready-for-agent":
            continue
        if all(status_by_id.get(dep) in DONE for dep in fields["depends_on"]):
            return path
    return None


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else ""
    if command == "validate":
        problems = validate()
        for problem in problems:
            print(f"PLAN  {problem}")
        print(f"plan: {len(problems)} problem(s)")
        return 1 if problems else 0
    if command in {"next", "remaining"} and len(argv) == 3:
        if command == "next":
            path = next_ticket(argv[2])
            print(path.relative_to(ROOT) if path else "")
            return 0 if path else 1
        mine, _ = plan_tickets(argv[2])
        print(sum(1 for f in mine.values() if f["status"] not in DONE | {"blocked"}))
        return 0
    if command == "status":
        _, tickets = load()
        for path, (fields, _) in tickets.items():
            if fields:
                deps = ",".join(fields["depends_on"]) or "-"
                print(f"{fields['id']:<36}{fields['status']:<17}deps={deps}")
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
