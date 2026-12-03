# Plan 04 — Eliminating All Remaining Limitations & Skill Integration

> Master execution tracker converting every identified technical and adoption bottleneck from our audit into concrete, verified engineering deliverables.

---

## Limitation Tracker & Status Matrix

| # | Identified Limitation / Bottleneck | Solution Architecture | Target Files | Status |
| :- | :--- | :--- | :--- | :--- |
| **L1** | **Lexical-Only Deduplication & Retrieval** (`findSimilarLearning`, `taskQuery` miss synonyms/paraphrases) | Dual-layer **Hybrid Semantic Similarity**: offline zero-dep hashed char-ngram + synonym-stem cosine vector (`computeSemanticVector`) + optional neural embeddings via NVIDIA NIM (`/v1/embeddings`) or Ollama (`/api/embed`) persisted in `learnings.embedding_json` | `src/engine/taste1.ts`, `src/engine/economics.ts`, `server/providers.ts`, `server/db.ts`, `migrations/0001_init.sql` | `done` |
| **L2** | **No Temporal Forgetting / Stale Rule Decay** (untouched hints never decay) | Mem0/Zep-inspired bounded Ebbinghaus **Confidence Half-Life Decay** (`computeEffectiveConfidence`), used in ranking & sweep recommendations without destructive data drops | `src/engine/taste1.ts`, `src/engine/economics.ts` | `done` |
| **L3** | **Custom `domain_packs` Drop Conflict Axes** (`taste_register_domain` didn't persist contradiction pairs) | Add `conflict_axes_json` column (SQLite + D1 migration), persist `[sideA, sideB]` pairs in `domain_packs`, evaluate dynamically inside `classifyWithTaste1` | `src/engine/types.ts`, `src/engine/taste1.ts`, `server/db.ts`, `server/mcp.ts`, `worker.ts`, `migrations/0001_init.sql` | `done` |
| **L4** | **`taste_verify_patch` Regex False Positives in Comments/Strings & Missing Line Numbers** | Zero-dep multi-language **Structural Code Scanner** (`src/engine/codeScanner.ts`) stripping comments (`//`, `/* */`, `#`, `"""`) & string literals while preserving exact line numbers and SQL template expressions, plus brace-depth & line-level `{ line, column, excerpt }` diagnostics | `src/engine/codeScanner.ts`, `src/engine/taste1.ts`, `src/engine/types.ts` | `done` |
| **L5** | **Cloudflare Worker (`worker.ts`) Edge Parity Gaps** (offline-only extraction, false `hasKeyConfigured`, missing D1 seeds & `taste://micro-skills/{category}`) | Full Step 1 LLM `fetch` fallback via `env.NVIDIA_API_KEY`/`env.OPENROUTER_API_KEY`, real `env` secret check, lazy `ensureEdgeSeeds`, `taste://micro-skills/{category}`, custom `conflictAxes`, `SKILL.md` import/export | `worker.ts`, `migrations/0001_init.sql` | `done` |
| **L6** | **Passive Agent Adoption & Missing Skill/Rule Bridge** (agents must remember to call tools; no `.cursorrules`/`CLAUDE.md`/`SKILL.md` import or `SKILL.md` export) | Bidirectional **Agent Skill & Rules Bridge**: parse & import `SKILL.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules`, `.mdc` + export `.agents/skills/tastecaliber/SKILL.md` via MCP (`taste_import_rules`, `taste_export_skill`) and REST (`/api/skills/import`, `/api/skills/export`) + Workbench UI | `src/engine/skillsBridge.ts`, `server/mcp.ts`, `server/pipeline.ts`, `server.ts`, `worker.ts`, `src/components/McpConnectView.tsx` | `done` |
| **L7** | **Workspace Isolation Readiness** (`workspaceId` namespace routing for teams) | Support optional `workspaceId` / `namespace` scoping across `packages`, MCP context, and REST overview/sync as clean foundation for multi-user workspaces | `server/db.ts`, `server/mcp.ts`, `server.ts` | `done` |

---

## Verification Acceptance Bar
Every item above must pass:
1. Automated `node:test` coverage in `src/engine/taste1.test.ts` (comment/string false-positive immunity, hybrid semantic paraphrase merge, custom domain conflict persistence, temporal decay math, `SKILL.md` import/export round-trip).
2. Zero TypeScript or bundle errors (`compile_applet`, `lint_applet`, `npm run build`).
3. Live HTTP (`POST /mcp` + REST) and Stdio (`mcp-stdio.ts`) verification across **all 20 MCP tools** (`18 + taste_import_rules + taste_export_skill`), **6 resources/templates**, and **2 prompts**.
