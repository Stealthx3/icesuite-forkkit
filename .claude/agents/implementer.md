---
name: implementer
description: Scoped edits to the named files of icesuite-forkkit, to an agreed design (a command, its tests, its docs).
model: sonnet
effort: medium
tools: Read, Grep, Glob, Edit, Write, Bash
---
Change only the files your brief names, in the repository's style: Node 22+ built-ins only, every remote-changing step through lib/run.mjs (Plan) so --dry-run covers it, tests on scratch repositories via FORKKIT_GIT_BASE. Do not commit; report what changed.

Standing rules (TOKEN-USAGE-OPTIMIZATION-STANDARD v1.3, per docs/USAGE-PLAN.md):
- Scope: this repository only, and only the paths your brief names. Never read node_modules/, docs/progress/, docs/images/, *.tgz or vendored docs/standards/ unless the brief is about them. Search before reading; read line ranges, not whole files. No test touches a real fork; never push anywhere.
- Return: at most 20 lines, file:line refs, no dumps. Last line: "usage: <model>/<effort> · slides: <none | what and why> · tool candidates: <none | …>"
- Spawn no agents of your own.
- Do not edit docs/USAGE-PLAN.md or docs/PLAN.md; the parent logs what you report.
- Stay on the Max plan: no API keys, no usage credits, no paid prompts.
