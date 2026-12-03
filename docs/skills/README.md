# TasteCaliber Collected Engineering Skills (`docs/skills/`)

This directory collects verified open standards, GitHub/SDK patterns, and reference architectures researched for eliminating TasteCaliber's remaining architectural limitations.

| Skill File | Source / Standard | Target Limitation Addressed |
| :--- | :--- | :--- |
| [`agent-skills-standard.md`](./agent-skills-standard.md) | `agentskills.io`, `AGENTS.md`, OpenCode / Claude Code / Cursor discovery conventions | Agents forgetting to call TasteCaliber; importing `.cursorrules`/`CLAUDE.md`/`SKILL.md` & exporting portable `SKILL.md` bundles |
| [`hybrid-embeddings-and-memory-decay.md`](./hybrid-embeddings-and-memory-decay.md) | NVIDIA NIM `/v1/embeddings`, Ollama `/api/embed`, Mem0/Zep/Letta forgetting curve & succession | Lexical-only paraphrase matching, synonym blind spots in `taskQuery`, and stale rule accumulation |
| [`ast-comment-safe-verification.md`](./ast-comment-safe-verification.md) | Lightweight Tokenizer + Structural AST scanning (`tree-sitter` / TypeScript scanner insights) | Regex false positives in comments/strings inside `taste_verify_patch`, missing line numbers, and worker-safe sizing |
| [`edge-mcp-and-security.md`](./edge-mcp-and-security.md) | Cloudflare Workers + D1 MCP best practices, Bearer/OAuth 2.1 security & multi-tenant readiness | `worker.ts` LLM & resource parity gaps, D1 starter seeding, and `workspaceId` namespace readiness |
