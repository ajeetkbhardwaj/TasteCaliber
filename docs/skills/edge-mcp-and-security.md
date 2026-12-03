# Skill: Edge Cloudflare Workers + D1 MCP Parity & Security

> Collected from Cloudflare Workers MCP Server (`@cloudflare/workers-oauth-provider`, `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport`), D1 SQLite patterns, and MCP 2025/2026 stateless HTTP conventions.

## 1. Key Best Practices Applied to TasteCaliber Edge (`worker.ts`)

1. **Per-Request Stateless Isolation**:
   - Construct a fresh `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per HTTP request so V8 isolates never leak tenant state across invocations.
2. **Idempotent Edge Schema Bootstrapping (`ensureEdgeSeeds`)**:
   - Fresh D1 databases start with empty `providers`, `domain_packs`, and only one default package unless seeded. `worker.ts` should lazily ensure starter `packages` (`project`, `global`), built-in `domain_packs` (`python`, `devops`, `writing`, `workflow`, `data`), and starter `providers` (`nvidia-nim`, `openrouter`) exist if missing.
3. **Full Edge LLM Step 1 Extraction**:
   - `worker.ts` already runs inside `fetch`-native V8 isolates, so Step 1 extraction should read `env.NVIDIA_API_KEY` / `env.OPENROUTER_API_KEY` and call active `nvidia` / `openrouter` providers via `fetch` with deterministic `deterministicExtractSignal()` fallback—giving identical 4-step fidelity at the edge!
   - `taste_list_providers` must check actual secret presence (`env[provider.envVarName]`) instead of only checking whether `env_var_name` is non-empty text.
4. **Full MCP Surface Parity**:
   - Mirror all 18 tools AND all 6 resources/templates (including `taste://micro-skills/{category}`), plus `SKILL.md` import/export tools, custom domain conflict axes, and `taste://domains`.
5. **Workspace Scoping & Auth Hardening**:
   - Check `Authorization: Bearer <token>` or `X-API-Key` consistently across protected `/mcp` requests when `TASTE_API_TOKEN` is set, never leaking tokens in JSON responses or tool `isError` payloads.
   - Support optional `workspaceId` (`pkg-${workspaceId}-${scope}` / `namespace`) filtering so shared teams can isolate spaces cleanly when migrating toward Phase 3 OAuth 2.1 / multi-tenant SaaS.
