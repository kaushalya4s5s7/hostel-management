# Docs map

One kind of document per folder. Read order for a newcomer (human or agent): `AGENTS.md` →
this file → `PIPELINE.md` → the doc you need.

| Folder / file | What it holds | Changes when |
|---|---|---|
| [`product/PRD.md`](product/PRD.md) | The PRD as given by the company | Never |
| [`design/`](design/) | 01 requirements · 02 estimation · 03 API contract · 04 high-level design · 05 deep dives · 06 failure modes and scaling · `codemap-features.md` (what each feature module owns) | A spec changes the design |
| [`research/07-research-landscape.md`](research/07-research-landscape.md) | Verified references behind the decisions | New research |
| [`decisions/08-decisions.md`](decisions/08-decisions.md) | All ADRs (ADR-001…029), each traced to its requirement or estimate | A decision is added or superseded |
| [`roadmap/09-implementation-plan.md`](roadmap/09-implementation-plan.md) | Feature order, source layout, test matrix, configuration | Scope or order changes |
| [`architecture/10-production-architecture.md`](architecture/10-production-architecture.md) | Latency budgets, scale stages, **deployment & DevOps decisions** (§10.8) | Infrastructure changes |
| [`specs/`](specs/) | One spec per feature, numbered ACs, frozen once approved | A new feature |
| [`plans/`](plans/) | Tickets per feature (YAML frontmatter) + a progress.md handoff log | Every ticket |
| [`harness/`](harness/) | METHODOLOGY, SYSTEM-DESIGN, spec/ticket templates, retro log | A process fix |
| [`agents/`](agents/) | How skills use this repo (tracker, labels, domain docs) | Rarely |
| [`PIPELINE.md`](PIPELINE.md) | Phase status and progress log | Every phase change |
| [`tech-debt.md`](tech-debt.md) | "Pick up here" list and deferred work with triggers | Every feature |
