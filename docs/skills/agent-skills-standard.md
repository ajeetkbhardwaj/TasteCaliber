# Skill: Agent Skills Standard (`SKILL.md`), `AGENTS.md`, & Rule Bridge

> Collected from [`agentskills.io`](https://agentskills.io), `github.com/agentskills/agentskills`, `agents.md`, and discovery conventions across OpenCode, Claude Code, Cursor, and Codex.

## 1. Why This Matters for TasteCaliber
Relying solely on an agent remembering to invoke 18 MCP tools leaves a passive adoption gap and adds static schema overhead. Combining TasteCaliber's MCP server with portable **Agent Skills (`SKILL.md`)** and **`AGENTS.md`** closes that gap across every major harness.

## 2. Canonical `SKILL.md` Format
A valid skill lives at `<skills-root>/<skill-name>/SKILL.md`:

```yaml
---
name: tastecaliber-workflow
description: Apply calibrated developer preferences, verified micro-skills, and pre-flight patch checks before editing files. Use at task start and after user feedback.
license: Apache-2.0
metadata:
  generator: tastecaliber-mcp
  scope: project
---

# TasteCaliber Operational Instructions
1. Call `taste_get_context` with `filePath` and `taskQuery` before modifying code or documents.
2. Call `taste_verify_patch` before finalizing non-trivial edits.
3. Call `taste_record_signal` whenever the user corrects, rejects, or reinforces a pattern.
```

### Constraints
- `name`: lowercase alphanumeric + hyphens (`^[a-z0-9-]+$`), max 64 chars, matches parent directory.
- `description`: non-empty, max 1024 chars, written as a clear trigger rule ("Use when...") because harnesses load `name` + `description` at startup (~100 tokens) and progressively disclose the body on match.

## 3. Cross-Harness Discovery Matrix

| Agent Harness | Always-On Instructions | Scoped Rule Paths | Skills Directory |
| :--- | :--- | :--- | :--- |
| **Universal / Codex** | `AGENTS.md` | Nested `AGENTS.md` | `.agents/skills/<name>/SKILL.md` |
| **Claude Code** | `CLAUDE.md` | `.claude/rules/*.md` | `.claude/skills/<name>/SKILL.md` |
| **OpenCode** | `AGENTS.md`, `CLAUDE.md` | Parent traversal | `.opencode/skills/<name>/SKILL.md` |
| **Cursor** | `AGENTS.md`, `.cursorrules` | `.cursor/rules/*.mdc` | `.cursor/skills/<name>/SKILL.md` |

## 4. Bidirectional Implementation Pattern in TasteCaliber
1. **Importer (`parseRuleDocument` / `taste_import_rules`)**:
   - Accepts raw markdown or files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.mdc` frontmatter+globs, or `SKILL.md` YAML frontmatter).
   - Strips YAML frontmatter safely, extracts `globs` / `category` hints, extracts actionable imperative bullets/rules and micro-skills, and runs them through Taste deduplication & conflict detection.
2. **Exporter (`compileAgentSkillBundle` / `taste_export_skill`)**:
   - Generates `.agents/skills/tastecaliber/SKILL.md` (and optional `.claude/skills/tastecaliber/SKILL.md` or `AGENTS.md` section) containing:
     - Top `enforced` rules grouped by domain,
     - Top `verified` micro-skills,
     - Explicit MCP workflow triggers (`taste_get_context` -> `taste_verify_patch` -> `taste_record_signal`),
     - Strict line/token compactness so startup context stays tiny.
