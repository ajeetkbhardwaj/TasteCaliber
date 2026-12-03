import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import {
  buildPrunedAllowlistConfig,
  detectFailureLoop,
  estimateTokens,
  recommendUnusedTools,
  selectBudgetedLearnings,
} from './src/engine/economics.ts';
import { compileAgentSkillBundle, parseExternalSkillOrRulesDocument } from './src/engine/skillsBridge.ts';
import {
  classifyWithTaste1,
  compileTasteMarkdown,
  computeEffectiveConfidence,
  computeSemanticVector,
  deterministicExtractSignal,
  extractTagsFromRule,
  findSimilarLearning,
  lintTasteMarkdown,
  normalizeCategorySlug,
  normalizeRuleKey,
  updateMetaRL,
  verifyPatchAgainstTaste,
} from './src/engine/taste1.ts';
import { validateProviderBaseUrl } from './src/engine/urlSafety.ts';
import {
  NVIDIA_FAST_MODELS,
  OPENROUTER_FREE_MODELS,
  TASTE_CATEGORIES,
} from './src/engine/types.ts';
import type {
  DomainConflictAxis,
  DomainPack,
  EconomicsEvent,
  EconomicsEventType,
  ExtractedSignal,
  LintFileResult,
  MicroSkill,
  MicroSkillStatus,
  ProviderConfig,
  ProviderRole,
  RlEpisode,
  SignalType,
  TasteLearning,
  TasteScope,
  TasteSignalRecord,
  ToolUsageStat,
} from './src/engine/types.ts';

interface D1Prepared {
  bind(...values: unknown[]): D1Prepared;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

interface D1DatabaseLike {
  prepare(query: string): D1Prepared;
}

export interface WorkerEnv {
  DB: D1DatabaseLike;
  TASTE_API_TOKEN?: string;
  NVIDIA_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  [key: string]: unknown;
}

const EDGE_TOOL_NAMES = [
  'taste_get_context',
  'taste_record_signal',
  'taste_query_learnings',
  'taste_reinforce',
  'taste_resolve_conflict',
  'taste_lint',
  'taste_push_pull',
  'taste_list_providers',
  'taste_set_provider',
  'taste_configure_settings',
  'taste_bootstrap',
  'taste_record_micro_skill',
  'taste_list_micro_skills',
  'taste_get_economics',
  'taste_manage_learning',
  'taste_manage_micro_skill',
  'taste_verify_patch',
  'taste_register_domain',
  'taste_import_rules',
  'taste_export_skill',
];

function getEnvSecret(env: WorkerEnv, envVarName: string | null | undefined): string | null {
  if (!envVarName || !envVarName.trim()) return null;
  const val = env[envVarName.trim()];
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function mcpError(message: string, recoveryHint?: string) {
  return {
    isError: true as const,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({ error: message, ...(recoveryHint ? { recoveryHint } : {}) }, null, 2),
      },
    ],
  };
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

function parseJsonNumberArray(raw: unknown): number[] | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.map((x) => Number(x)).filter((n) => Number.isFinite(n));
  } catch {
    return null;
  }
}

function parseConflictAxes(raw: unknown): DomainConflictAxis[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (Array.isArray(item) && item.length >= 2) {
          return { axis: `${item[0]} vs ${item[1]}`, sideA: String(item[0]), sideB: String(item[1]) };
        }
        if (item && typeof item === 'object' && 'sideA' in item && 'sideB' in item) {
          const obj = item as { axis?: string; sideA: string; sideB: string };
          return {
            axis: String(obj.axis || `${obj.sideA} vs ${obj.sideB}`),
            sideA: String(obj.sideA),
            sideB: String(obj.sideB),
          };
        }
        return null;
      })
      .filter((x): x is DomainConflictAxis => Boolean(x && x.sideA && x.sideB));
  } catch {
    return [];
  }
}

function mapLearning(r: Record<string, unknown>): TasteLearning {
  const confidence = Number(r.confidence);
  const status = r.status as TasteLearning['status'];
  const evidenceCount = Number(r.evidence_count ?? 1);
  const updatedAt = String(r.updated_at);
  const { effectiveConfidence } = computeEffectiveConfidence({
    confidence,
    status,
    evidenceCount,
    updatedAt,
  });

  return {
    id: String(r.id),
    packageId: String(r.package_id),
    scope: r.scope as TasteScope,
    category: String(r.category),
    ruleKey: String(r.rule_key),
    ruleText: String(r.rule_text),
    rationale: String(r.rationale),
    confidence,
    status,
    rewardSum: Number(r.reward_sum ?? 0),
    acceptCount: Number(r.accept_count ?? 0),
    rejectCount: Number(r.reject_count ?? 0),
    klDivergence: Number(r.kl_divergence ?? 0),
    evidenceCount,
    conflictsWithId: r.conflicts_with_id ? String(r.conflicts_with_id) : null,
    tags: parseJsonStringArray(r.tags),
    embedding: parseJsonNumberArray(r.embedding_json),
    effectiveConfidence,
    createdAt: String(r.created_at),
    updatedAt,
  };
}

function mapMicroSkill(r: Record<string, unknown>): MicroSkill {
  return {
    id: String(r.id),
    scope: r.scope as TasteScope,
    category: String(r.category),
    triggerPattern: String(r.trigger_pattern),
    factText: String(r.fact_text),
    corroborations: Number(r.corroborations),
    status: r.status as MicroSkill['status'],
    estimatedTokensSaved: Number(r.estimated_tokens_saved ?? 220),
    lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function mapDomainPack(r: Record<string, unknown>): DomainPack {
  return {
    id: String(r.id),
    slug: String(r.slug),
    label: String(r.label),
    description: String(r.description),
    keywords: parseJsonStringArray(r.keywords_json),
    fileExtensions: parseJsonStringArray(r.file_extensions_json),
    conflictAxes: parseConflictAxes(r.conflict_axes_json),
    isBuiltin: Boolean(r.is_builtin),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export async function ensureEdgeSeeds(db: D1DatabaseLike): Promise<void> {
  const now = new Date().toISOString();
  const [pkgRows, domCount, provCount, settingsCount] = await Promise.all([
    db.prepare(`SELECT id FROM packages WHERE id IN ('pkg-project-main', 'pkg-global-ts', 'pkg-remote-team')`).all<{ id: string }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM domain_packs').first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM providers').first<{ cnt: number }>(),
    db.prepare('SELECT COUNT(*) as cnt FROM settings').first<{ cnt: number }>(),
  ]);

  const existingPkgIds = new Set(pkgRows.results.map((r) => String(r.id)));
  const starterPackages: Array<[string, string, string, string, string, number, number, number]> = [
    ['pkg-project-main', 'project-main', 'project', 'main', 'local-studio', 0, 1, 1],
    ['pkg-global-ts', 'global-core', 'global', 'general', 'local-studio', 0, 0, 0],
    ['pkg-remote-team', 'team-shared', 'remote', 'team', 'tastecaliber', 1, 12, 48],
  ];
  for (const [id, name, scope, category, namespace, isPublic, stars, downloads] of starterPackages) {
    if (!existingPkgIds.has(id)) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO packages (id, name, scope, category, namespace, is_public, stars, downloads, markdown_content, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
        )
        .bind(id, name, scope, category, namespace, isPublic, stars, downloads, now)
        .run();
    }
  }

  if (!settingsCount || Number(settingsCount.cnt) === 0) {
    await Promise.all([
      db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('tasteLearningProject', 'true')`).run(),
      db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('tasteLearningUser', 'true')`).run(),
    ]);
  }

  if (!domCount || Number(domCount.cnt) === 0) {
    const starters: Array<[string, string, string, string, string[], string[], string[][]]> = [
      ['dom-python', 'python', 'Python & ML', 'Python conventions, pytest, Pydantic, ruff, mypy, and uv/venv tooling', ['python', 'pytest', 'pydantic', 'fastapi', 'ruff', 'uv'], ['.py', '.pyi'], [['unittest', 'pytest'], ['pip', 'uv']]],
      ['dom-devops', 'devops', 'DevOps & Cloud', 'Docker, Kubernetes, Terraform, Wrangler, CI/CD, and deployment hygiene', ['docker', 'kubernetes', 'terraform', 'wrangler', 'ci/cd', 'deploy'], ['.tf', '.yml', '.yaml', 'dockerfile'], []],
      ['dom-writing', 'writing', 'Docs & Communication', 'Markdown structure, READMEs, changelogs, emails, and concise executive summaries', ['markdown', 'readme', 'summary', 'bullet', 'concise', 'email', 'tone'], ['.md', '.mdx', '.txt'], [['bullet points', 'narrative prose']]],
      ['dom-workflow', 'workflow', 'Agent & Git Workflow', 'Commit formatting, PR reviews, confirmation gates, and daily task habits', ['git', 'commit', 'pull request', 'confirm', 'autonomous', 'checklist'], [], []],
      ['dom-data', 'data', 'Data & Analytics', 'Dataframes, dbt, warehouses, notebooks, and ETL pipeline conventions', ['pandas', 'dataframe', 'dbt', 'warehouse', 'bigquery', 'etl'], ['.ipynb', '.csv', '.parquet'], []],
    ];
    for (const [id, slug, label, desc, kws, exts, axes] of starters) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO domain_packs (id, slug, label, description, keywords_json, file_extensions_json, conflict_axes_json, is_builtin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .bind(id, slug, label, desc, JSON.stringify(kws), JSON.stringify(exts), JSON.stringify(axes), now, now)
        .run();
    }
  }

  if (!provCount || Number(provCount.cnt) === 0) {
    const providers: Array<[string, string, string, string, string, string, string, number]> = [
      ['prov-nvidia-fast', 'NVIDIA NIM Fast', 'nvidia', 'https://integrate.api.nvidia.com/v1', 'NVIDIA_API_KEY', 'meta/llama-3.1-8b-instruct', 'input_extractor', 1],
      ['prov-nvidia-nim', 'NVIDIA NIM Reasoning', 'nvidia', 'https://integrate.api.nvidia.com/v1', 'NVIDIA_API_KEY', 'meta/llama-3.3-70b-instruct', 'standby', 0],
      ['prov-openrouter-free', 'OpenRouter Free Edge', 'openrouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY', 'meta-llama/llama-3.3-70b-instruct:free', 'standby', 0],
    ];
    for (const [id, name, kind, baseUrl, envVar, modelId, role, active] of providers) {
      await db
        .prepare(
          `INSERT OR IGNORE INTO providers (id, name, kind, base_url, env_var_name, model_id, role, is_active, last_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown')`,
        )
        .bind(id, name, kind, baseUrl, envVar, modelId, role, active)
        .run();
    }
  }
}

function mapProvider(env: WorkerEnv, r: Record<string, unknown>): ProviderConfig {
  const envVarName = String(r.env_var_name || '');
  const kind = r.kind as ProviderConfig['kind'];
  const hasKeyConfigured = kind === 'local' ? r.last_status === 'ready' : Boolean(getEnvSecret(env, envVarName));
  return {
    id: String(r.id),
    name: String(r.name),
    kind,
    baseUrl: String(r.base_url),
    envVarName,
    modelId: String(r.model_id),
    role: r.role as ProviderRole,
    isActive: Boolean(r.is_active),
    hasKeyConfigured,
    lastStatus: (r.last_status as ProviderConfig['lastStatus']) || 'unknown',
    lastLatencyMs: r.last_latency_ms ? Number(r.last_latency_ms) : null,
    lastError: r.last_error ? String(r.last_error) : null,
  };
}

function mapRlEpisode(r: Record<string, unknown>): RlEpisode {
  return {
    id: String(r.id),
    learningId: String(r.learning_id),
    reward: Number(r.reward),
    baselineProb: Number(r.baseline_prob),
    policyProb: Number(r.policy_prob),
    klPenalty: Number(r.kl_penalty),
    objectiveScore: Number(r.objective_score),
    confidenceBefore: Number(r.confidence_before),
    confidenceAfter: Number(r.confidence_after),
    createdAt: String(r.created_at),
  };
}

async function d1RecordAgentTouch(
  db: D1DatabaseLike,
  agentName?: string | null,
  transport: 'http' | 'stdio' = 'http',
): Promise<void> {
  const cleanName = agentName?.trim();
  if (!cleanName) return;
  const now = new Date().toISOString();
  const existing = await db
    .prepare('SELECT id, call_count FROM agent_connections WHERE agent_name = ? AND transport = ? LIMIT 1')
    .bind(cleanName, transport)
    .first<{ id: string; call_count: number }>();
  if (existing) {
    await db
      .prepare('UPDATE agent_connections SET last_seen_at = ?, call_count = ? WHERE id = ?')
      .bind(now, Number(existing.call_count) + 1, String(existing.id))
      .run();
  } else {
    const id = `agent-${normalizeCategorySlug(cleanName) || 'mcp'}-${transport}-${Date.now()}`;
    await db
      .prepare('INSERT INTO agent_connections (id, agent_name, transport, last_seen_at, call_count) VALUES (?, ?, ?, ?, 1)')
      .bind(id, cleanName, transport, now)
      .run();
  }
}

async function d1TouchMicroSkills(db: D1DatabaseLike, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  for (const id of ids) {
    await db.prepare('UPDATE micro_skills SET last_used_at = ? WHERE id = ?').bind(now, id).run();
  }
}

async function d1IsLearningEnabled(db: D1DatabaseLike, scope: TasteScope): Promise<boolean> {
  const rows = await db
    .prepare(`SELECT key, value FROM settings WHERE key IN ('tasteLearningProject', 'tasteLearningUser')`)
    .all<{ key: string; value: string }>();
  const settings: Record<string, string> = {};
  for (const r of rows.results) {
    settings[String(r.key)] = String(r.value);
  }
  if (scope === 'project' && settings.tasteLearningProject !== undefined) {
    return settings.tasteLearningProject !== 'false';
  }
  if (settings.tasteLearningUser !== undefined) {
    return settings.tasteLearningUser !== 'false';
  }
  return true;
}

async function d1SyncPackageMarkdown(db: D1DatabaseLike, packageId: string): Promise<string> {
  const pkg = await db.prepare('SELECT * FROM packages WHERE id = ?').bind(packageId).first<{
    id: string;
    name: string;
    scope: TasteScope;
  }>();
  if (!pkg) return '';
  const lrnRows = await db
    .prepare('SELECT * FROM learnings WHERE package_id = ? ORDER BY confidence DESC, updated_at DESC')
    .bind(packageId)
    .all();
  const md = compileTasteMarkdown({
    title: String(pkg.name),
    scope: pkg.scope as TasteScope,
    learnings: lrnRows.results.map(mapLearning),
  });
  await db
    .prepare('UPDATE packages SET markdown_content = ?, updated_at = ? WHERE id = ?')
    .bind(md, new Date().toISOString(), packageId)
    .run();
  return md;
}

async function ensureEdgeWorkspacePackage(
  db: D1DatabaseLike,
  workspaceId: string | undefined,
  scope: TasteScope,
): Promise<string> {
  if (!workspaceId || !workspaceId.trim()) {
    return scope === 'global' ? 'pkg-global-ts' : scope === 'remote' ? 'pkg-remote-team' : 'pkg-project-main';
  }
  const cleanNs = normalizeCategorySlug(workspaceId) || 'local-studio';
  const existing = await db
    .prepare('SELECT id FROM packages WHERE LOWER(namespace) = LOWER(?) AND scope = ? LIMIT 1')
    .bind(cleanNs, scope)
    .first<{ id: string }>();
  if (existing?.id) return String(existing.id);

  const id = `pkg-${cleanNs}-${scope}-${Date.now()}`;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO packages (id, name, scope, category, namespace, is_public, stars, downloads, markdown_content, updated_at)
       VALUES (?, ?, ?, 'main', ?, 0, 0, 0, '', ?)`,
    )
    .bind(id, `${cleanNs}-${scope}`, scope, cleanNs, now)
    .run();
  return id;
}

async function edgeStep1Extract(
  env: WorkerEnv,
  db: D1DatabaseLike,
  input: {
    rawInput: string;
    diffBefore?: string;
    diffAfter?: string;
    filePath?: string;
    signalType: SignalType;
  },
): Promise<ExtractedSignal> {
  const provRows = await db.prepare('SELECT * FROM providers ORDER BY is_active DESC').all();
  const candidates = provRows.results.filter((p) => {
    const kind = String(p.kind) as ProviderConfig['kind'];
    if (kind === 'local') return false;
    return Boolean(getEnvSecret(env, String(p.env_var_name || '')));
  });

  const tried: string[] = [];
  for (const prov of candidates) {
    const apiKey = getEnvSecret(env, String(prov.env_var_name || ''));
    if (!apiKey) continue;
    const name = String(prov.name);
    const kind = String(prov.kind) as ProviderConfig['kind'];
    const modelId = String(prov.model_id);
    let base: string;
    try {
      base = validateProviderBaseUrl(String(prov.base_url), kind);
    } catch {
      continue;
    }
    tried.push(`${name}:${modelId}`);

    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const prompt = [
        'Extract a concise coding/workflow preference JSON from this feedback.',
        'Return strict JSON only: {"candidateRule":"...","rationale":"...","diffSummary":"..."}',
        `SignalType: ${input.signalType}`,
        `FilePath: ${input.filePath || 'unspecified'}`,
        `RawInput: ${input.rawInput}`,
        input.diffBefore ? `DiffBefore:\n${input.diffBefore}` : '',
        input.diffAfter ? `DiffAfter:\n${input.diffAfter}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      };
      if (kind === 'openrouter') {
        headers['X-Title'] = 'TasteCaliber MCP Edge Server';
      }

      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: modelId,
          temperature: 0,
          max_tokens: 220,
          messages: [
            { role: 'system', content: 'Return strict JSON: {"candidateRule":"...","rationale":"...","diffSummary":"..."}' },
            { role: 'user', content: prompt },
          ],
        }),
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const rawContent = data.choices?.[0]?.message?.content?.trim() ?? '';
      const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
      if (!jsonMatch) continue;
      const parsed = JSON.parse(jsonMatch[0]) as { candidateRule?: string; rationale?: string; diffSummary?: string };
      if (!parsed.candidateRule || parsed.candidateRule.trim().length < 6) continue;
      const latencyMs = Math.max(1, Date.now() - started);
      return {
        candidateRule: parsed.candidateRule.trim().slice(0, 220),
        rationale: (parsed.rationale || `Extracted by ${modelId}`).trim().slice(0, 320),
        ruleKey: normalizeRuleKey(parsed.candidateRule),
        diffSummary: (parsed.diffSummary || 'Extracted via Edge LLM diff analysis').trim().slice(0, 140),
        extractorMode: 'llm',
        modelUsed: `${name} (${modelId})`,
        latencyMs,
        fallbackChainUsed: tried,
      };
    } catch {
      clearTimeout(timer);
    }
  }

  const fallback = deterministicExtractSignal(input);
  return {
    ...fallback,
    fallbackChainUsed: [...tried, 'taste-structural-parser-v1'],
  };
}

async function d1RecordToolUsage(db: D1DatabaseLike, toolName: string, responseTokens: number): Promise<void> {
  const now = new Date().toISOString();
  const existing = await db
    .prepare('SELECT call_count, avg_response_tokens FROM tool_usage WHERE tool_name = ?')
    .bind(toolName)
    .first<{ call_count: number; avg_response_tokens: number }>();

  if (existing) {
    const nextCount = Number(existing.call_count) + 1;
    const nextAvg = Math.round(
      (Number(existing.avg_response_tokens) * Number(existing.call_count) + responseTokens) / nextCount,
    );
    await db
      .prepare('UPDATE tool_usage SET call_count = ?, avg_response_tokens = ?, last_called_at = ? WHERE tool_name = ?')
      .bind(nextCount, nextAvg, now, toolName)
      .run();
  } else {
    await db
      .prepare('INSERT INTO tool_usage (tool_name, call_count, avg_response_tokens, last_called_at) VALUES (?, 1, ?, ?)')
      .bind(toolName, Math.max(1, Math.round(responseTokens)), now)
      .run();
  }
}

async function d1RecordSignal(
  env: WorkerEnv,
  db: D1DatabaseLike,
  params: {
    signalType: SignalType;
    rawInput: string;
    diffBefore?: string;
    diffAfter?: string;
    filePath?: string;
    category?: string;
    tags?: string[];
    scope: TasteScope;
    workspaceId?: string;
    agentName: string;
  },
) {
  const extracted = await edgeStep1Extract(env, db, {
    rawInput: params.rawInput,
    diffBefore: params.diffBefore,
    diffAfter: params.diffAfter,
    filePath: params.filePath,
    signalType: params.signalType,
  });

  const existingLearningsPromise = params.workspaceId?.trim()
    ? db
        .prepare(
          `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?)`,
        )
        .bind(params.workspaceId.trim())
        .all()
    : db.prepare('SELECT * FROM learnings').all();

  const [existingRows, domainRows, recentSigRows, packageId] = await Promise.all([
    existingLearningsPromise,
    db.prepare('SELECT * FROM domain_packs').all(),
    db.prepare('SELECT file_path, signal_type, taste1_decision_json FROM signals ORDER BY created_at DESC LIMIT 12').all(),
    ensureEdgeWorkspacePackage(db, params.workspaceId, params.scope),
  ]);

  const existingLearnings = existingRows.results.map(mapLearning);
  const customDomains = domainRows.results.map(mapDomainPack);
  const recentSignals = recentSigRows.results.map((r) => ({
    filePath: r.file_path ? String(r.file_path) : null,
    signalType: r.signal_type as SignalType,
    taste1Decision: JSON.parse(String(r.taste1_decision_json)) as TasteSignalRecord['taste1Decision'],
  }));

  const decision = classifyWithTaste1({
    extracted,
    signalType: params.signalType,
    filePath: params.filePath,
    diffBefore: params.diffBefore,
    diffAfter: params.diffAfter,
    existingLearnings,
    customDomains,
    preferredCategory: params.category,
  });

  const candidateEmbedding = computeSemanticVector(`${decision.category} ${extracted.candidateRule}`);

  const loopGuard = detectFailureLoop({
    filePath: params.filePath,
    ruleKey: decision.ruleKey,
    signalType: params.signalType,
    recentSignals,
  });

  const reward =
    params.signalType === 'accept'
      ? 1.0
      : params.signalType === 'edit' || params.signalType === 'diff'
        ? 0.75
        : params.signalType === 'reject'
          ? -0.8
          : 0.4;

  const similar = findSimilarLearning({
    candidateRule: extracted.candidateRule,
    ruleKey: decision.ruleKey,
    category: decision.category,
    scope: params.scope,
    existingLearnings,
    contradictsId: decision.contradictsId,
    candidateEmbedding,
  });

  const now = new Date().toISOString();
  const learningEnabled = await d1IsLearningEnabled(db, params.scope);
  if (!learningEnabled) {
    return {
      dryRun: true,
      learningId: 'dry-run-session-only',
      category: decision.category,
      confidence: decision.initialConfidence,
      status: decision.recommendedStatus,
      contradictsId: decision.contradictsId,
      contradictionReason: decision.contradictionReason,
      loopGuard,
      decision,
      extracted,
    };
  }

  let learningId: string;
  let finalConfidence = decision.initialConfidence;
  let finalStatus = decision.isPreference ? decision.recommendedStatus : 'archived';

  if (similar) {
    learningId = similar.id;
    const rl = updateMetaRL({
      confidenceBefore: similar.confidence,
      reward,
      evidenceCount: similar.evidenceCount + 1,
      hasConflict: Boolean(similar.conflictsWithId),
    });
    finalConfidence = rl.confidenceAfter;
    finalStatus = rl.statusAfter;
    await db
      .prepare(
        `UPDATE learnings SET confidence = ?, status = ?, reward_sum = reward_sum + ?, accept_count = accept_count + ?, reject_count = reject_count + ?, kl_divergence = ?, evidence_count = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(
        rl.confidenceAfter,
        rl.statusAfter,
        reward,
        reward > 0 ? 1 : 0,
        reward < 0 ? 1 : 0,
        rl.klPenalty,
        similar.evidenceCount + 1,
        now,
        similar.id,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO rl_episodes (id, learning_id, reward, baseline_prob, policy_prob, kl_penalty, objective_score, confidence_before, confidence_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `ep-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        similar.id,
        reward,
        rl.baselineProb,
        rl.policyProb,
        rl.klPenalty,
        rl.objectiveScore,
        similar.confidence,
        rl.confidenceAfter,
        now,
      )
      .run();
  } else {
    learningId = `lrn-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const rl = updateMetaRL({
      confidenceBefore: decision.initialConfidence,
      reward: decision.isPreference ? reward : -0.5,
      evidenceCount: 1,
      hasConflict: Boolean(decision.contradictsId),
    });
    finalConfidence = decision.isPreference ? decision.initialConfidence : rl.confidenceAfter;
    const derivedTags = Array.from(
      new Set([
        ...(params.tags ?? []).map((t) => normalizeCategorySlug(t)),
        ...extractTagsFromRule(extracted.candidateRule, params.filePath, decision.category),
      ]),
    );
    await db
      .prepare(
        `INSERT INTO learnings (id, package_id, scope, category, rule_key, rule_text, rationale, confidence, status, reward_sum, accept_count, reject_count, kl_divergence, evidence_count, conflicts_with_id, tags, embedding_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      )
      .bind(
        learningId,
        packageId,
        params.scope,
        decision.category,
        decision.ruleKey,
        extracted.candidateRule,
        extracted.rationale,
        finalConfidence,
        finalStatus,
        reward,
        reward > 0 ? 1 : 0,
        reward < 0 ? 1 : 0,
        rl.klPenalty,
        decision.contradictsId,
        JSON.stringify(derivedTags),
        JSON.stringify(candidateEmbedding),
        now,
        now,
      )
      .run();

    await db
      .prepare(
        `INSERT INTO rl_episodes (id, learning_id, reward, baseline_prob, policy_prob, kl_penalty, objective_score, confidence_before, confidence_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        `ep-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        learningId,
        reward,
        rl.baselineProb,
        rl.policyProb,
        rl.klPenalty,
        rl.objectiveScore,
        decision.initialConfidence,
        finalConfidence,
        now,
      )
      .run();
  }

  await db
    .prepare(
      `INSERT INTO signals (id, source_agent, signal_type, file_path, raw_input, diff_before, diff_after, extracted_signal_json, taste1_decision_json, reward_delta, learning_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      `sig-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      params.agentName,
      params.signalType,
      params.filePath ?? null,
      params.rawInput,
      params.diffBefore ?? null,
      params.diffAfter ?? null,
      JSON.stringify(extracted),
      JSON.stringify(decision),
      reward,
      learningId,
      now,
    )
    .run();

  if (loopGuard.loopDetected) {
    await db
      .prepare(
        `INSERT INTO economics_events (id, event_type, agent_name, file_path, baseline_tokens, injected_tokens, tokens_saved, details, created_at)
         VALUES (?, 'loop_prevented', ?, ?, 1450, 250, 1200, ?, ?)`,
      )
      .bind(
        `econ-loop-${Date.now()}`,
        params.agentName,
        params.filePath ?? null,
        loopGuard.interventionAdvice ?? 'Failure-loop detected',
        now,
      )
      .run();
  }

  await d1SyncPackageMarkdown(db, packageId);

  return {
    dryRun: false,
    learningId,
    category: decision.category,
    confidence: finalConfidence,
    status: finalStatus,
    contradictsId: decision.contradictsId,
    contradictionReason: decision.contradictionReason,
    loopGuard,
    decision,
    extracted,
  };
}

function buildEdgeMcpServer(env: WorkerEnv): McpServer {
  const server = new McpServer({
    name: 'tastecaliber-mcp-edge',
    version: '1.2.0',
  });

  // 1. taste_get_context
  server.registerTool(
    'taste_get_context',
    {
      title: 'Get Budgeted Taste Context',
      description:
        'Retrieve token-budgeted, file- and task-relevant rules and verified micro-skills from Cloudflare D1.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        scope: z.enum(['all', 'project', 'global', 'remote']).optional().default('all'),
        categories: z.array(z.string()).optional(),
        filePath: z.string().optional(),
        taskQuery: z.string().optional(),
        maxTokens: z.number().min(120).max(4000).optional().default(800),
        compact: z.boolean().optional().default(true),
        includeHints: z.boolean().optional().default(true),
        includeMicroSkills: z.boolean().optional().default(true),
        responseFormat: z.enum(['compact', 'json', 'both']).optional().default('compact'),
        workspaceId: z.string().optional(),
        agentName: z.string().optional().default('Edge MCP Agent'),
      },
    },
    async ({
      scope,
      categories,
      filePath,
      taskQuery,
      maxTokens,
      compact,
      includeHints,
      includeMicroSkills,
      responseFormat,
      workspaceId,
      agentName,
    }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const lrnPromise = workspaceId?.trim()
        ? env.DB.prepare(
            `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?) ORDER BY l.confidence DESC`,
          )
            .bind(workspaceId.trim())
            .all()
        : env.DB.prepare('SELECT * FROM learnings ORDER BY confidence DESC').all();

      const [lrnRows, msRows, domRows] = await Promise.all([
        lrnPromise,
        env.DB.prepare('SELECT * FROM micro_skills ORDER BY corroborations DESC').all(),
        env.DB.prepare('SELECT * FROM domain_packs').all(),
      ]);

      const budgeted = selectBudgetedLearnings({
        learnings: lrnRows.results.map(mapLearning),
        microSkills: msRows.results.map(mapMicroSkill),
        customDomains: domRows.results.map(mapDomainPack),
        scope,
        categories,
        filePath,
        taskQuery,
        maxTokens,
        compact,
        includeHints,
        includeMicroSkills,
      });

      const structuredJson = JSON.stringify(
        {
          enforced: budgeted.enforced,
          hints: budgeted.hints,
          conflicted: budgeted.conflicted,
          injectedMicroSkills: budgeted.injectedMicroSkills,
          economics: {
            baselineTokens: budgeted.baselineTokens,
            injectedTokens: budgeted.injectedTokens,
            tokensSaved: budgeted.tokensSaved,
            compressionRatioPct: budgeted.compressionRatioPct,
            omittedCount: budgeted.omittedCount,
            matchedCategories: budgeted.matchedCategories,
          },
        },
        null,
        2,
      );
      const compactText = `${budgeted.markdownText}\n\n<!-- tastecaliber: injected=${budgeted.injectedTokens}t, baseline=${budgeted.baselineTokens}t, saved=${budgeted.tokensSaved}t (${budgeted.compressionRatioPct}% pruned), omitted=${budgeted.omittedCount} -->`;
      const actualInjectedTokens =
        responseFormat === 'json'
          ? estimateTokens(structuredJson)
          : responseFormat === 'both'
            ? estimateTokens(compactText) + estimateTokens(structuredJson)
            : estimateTokens(compactText);
      const actualTokensSaved = Math.max(0, budgeted.baselineTokens - actualInjectedTokens);
      const actualCompressionPct =
        budgeted.baselineTokens > 0
          ? Math.round((actualTokensSaved / budgeted.baselineTokens) * 1000) / 10
          : 0;

      if (actualTokensSaved > 0) {
        await env.DB.prepare(
          `INSERT INTO economics_events (id, event_type, agent_name, file_path, baseline_tokens, injected_tokens, tokens_saved, details, created_at)
           VALUES (?, 'context_pruned', ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            `econ-${Date.now()}`,
            agentName,
            filePath ?? null,
            budgeted.baselineTokens,
            actualInjectedTokens,
            actualTokensSaved,
            `Edge budgeted context (${actualCompressionPct}% reduction, ${budgeted.omittedCount} low-priority rules omitted, format=${responseFormat})`,
            new Date().toISOString(),
          )
          .run();
      }

      if (budgeted.injectedMicroSkills.length > 0) {
        await d1TouchMicroSkills(
          env.DB,
          budgeted.injectedMicroSkills.map((ms) => ms.id),
        );
        const msSavings = budgeted.injectedMicroSkills.reduce((acc, m) => acc + m.estimatedTokensSaved, 0);
        await env.DB.prepare(
          `INSERT INTO economics_events (id, event_type, agent_name, file_path, baseline_tokens, injected_tokens, tokens_saved, details, created_at)
           VALUES (?, 'micro_skill_hit', ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            `econ-ms-${Date.now()}`,
            agentName,
            filePath ?? null,
            msSavings + 60,
            60,
            msSavings,
            `Injected ${budgeted.injectedMicroSkills.length} verified micro-skill(s)`,
            new Date().toISOString(),
          )
          .run();
      }

      await d1RecordToolUsage(env.DB, 'taste_get_context', actualInjectedTokens);

      if (responseFormat === 'json') return { content: [{ type: 'text', text: structuredJson }] };
      if (responseFormat === 'both') {
        return {
          content: [
            { type: 'text', text: compactText },
            { type: 'text', text: structuredJson },
          ],
        };
      }
      return { content: [{ type: 'text', text: compactText }] };
    },
  );

  // 2. taste_record_signal
  server.registerTool(
    'taste_record_signal',
    {
      title: 'Record Preference Signal',
      description: 'Classify and persist a coding/workflow preference signal through Taste on Cloudflare D1.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        signalType: z.enum(['accept', 'reject', 'edit', 'diff', 'prompt']),
        rawInput: z.string().min(2),
        diffBefore: z.string().optional(),
        diffAfter: z.string().optional(),
        filePath: z.string().optional(),
        category: z.string().optional(),
        tags: z.array(z.string()).optional(),
        scope: z.enum(['project', 'global', 'remote']).optional().default('project'),
        workspaceId: z.string().optional(),
        agentName: z.string().optional().default('Edge MCP Agent'),
      },
    },
    async (args) => {
      await d1RecordAgentTouch(env.DB, args.agentName, 'http');
      const res = await d1RecordSignal(env, env.DB, args);
      const payload = JSON.stringify(res, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_record_signal', estimateTokens(payload));
      return { content: [{ type: 'text', text: payload }] };
    },
  );

  // 3. taste_query_learnings
  server.registerTool(
    'taste_query_learnings',
    {
      title: 'Query Taste Learnings',
      description: 'Search and filter learned preferences stored in Cloudflare D1.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        scope: z.enum(['all', 'project', 'global', 'remote']).optional().default('all'),
        category: z.string().optional().default('all'),
        status: z.enum(['all', 'enforced', 'hint', 'conflicted', 'archived']).optional().default('all'),
        search: z.string().optional(),
        minConfidence: z.number().min(0).max(1).optional(),
        workspaceId: z.string().optional(),
        agentName: z.string().optional(),
      },
    },
    async ({ scope, category, status, search, minConfidence, workspaceId, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const rows = workspaceId?.trim()
        ? await env.DB.prepare(
            `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?) ORDER BY l.confidence DESC, l.updated_at DESC`,
          )
            .bind(workspaceId.trim())
            .all()
        : await env.DB.prepare('SELECT * FROM learnings ORDER BY confidence DESC, updated_at DESC').all();
      const q = search?.trim().toLowerCase();
      const filtered = rows.results.map(mapLearning).filter((l) => {
        if (scope !== 'all' && l.scope !== scope) return false;
        if (category !== 'all' && l.category.toLowerCase() !== category.toLowerCase()) return false;
        if (status !== 'all' && l.status !== status) return false;
        if (typeof minConfidence === 'number' && l.confidence < minConfidence) return false;
        if (
          q &&
          !`${l.ruleText} ${l.rationale} ${l.category} ${(l.tags ?? []).join(' ')}`.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });
      const out = JSON.stringify({ count: filtered.length, learnings: filtered }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_query_learnings', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 4. taste_reinforce
  server.registerTool(
    'taste_reinforce',
    {
      title: 'Reinforce Learning (Meta-RL)',
      description: 'Apply explicit accept (+1) or reject (-1) RL reward feedback to recalibrate confidence.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        learningId: z.string(),
        feedback: z.enum(['accept', 'reject']),
        agentName: z.string().optional(),
      },
    },
    async ({ learningId, feedback, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const row = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(learningId).first();
      if (!row) return mcpError(`Learning ${learningId} not found`, 'Call taste_query_learnings to inspect valid IDs.');
      const existing = mapLearning(row);
      const reward = feedback === 'accept' ? 1.0 : -1.0;
      const rl = updateMetaRL({
        confidenceBefore: existing.confidence,
        reward,
        evidenceCount: existing.evidenceCount + 1,
        hasConflict: Boolean(existing.conflictsWithId),
      });
      const now = new Date().toISOString();
      await env.DB.prepare(
        `UPDATE learnings SET confidence = ?, status = ?, reward_sum = reward_sum + ?, accept_count = accept_count + ?, reject_count = reject_count + ?, kl_divergence = ?, evidence_count = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(
          rl.confidenceAfter,
          rl.statusAfter,
          reward,
          feedback === 'accept' ? 1 : 0,
          feedback === 'reject' ? 1 : 0,
          rl.klPenalty,
          existing.evidenceCount + 1,
          now,
          learningId,
        )
        .run();

      const epId = `ep-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      await env.DB.prepare(
        `INSERT INTO rl_episodes (id, learning_id, reward, baseline_prob, policy_prob, kl_penalty, objective_score, confidence_before, confidence_after, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          epId,
          learningId,
          reward,
          rl.baselineProb,
          rl.policyProb,
          rl.klPenalty,
          rl.objectiveScore,
          existing.confidence,
          rl.confidenceAfter,
          now,
        )
        .run();

      await d1SyncPackageMarkdown(env.DB, existing.packageId);
      const updated = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(learningId).first();
      const episode: RlEpisode = {
        id: epId,
        learningId,
        reward,
        baselineProb: rl.baselineProb,
        policyProb: rl.policyProb,
        klPenalty: rl.klPenalty,
        objectiveScore: rl.objectiveScore,
        confidenceBefore: existing.confidence,
        confidenceAfter: rl.confidenceAfter,
        createdAt: now,
      };
      const out = JSON.stringify({ learning: updated ? mapLearning(updated) : existing, episode }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_reinforce', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 5. taste_resolve_conflict
  server.registerTool(
    'taste_resolve_conflict',
    {
      title: 'Resolve Symbolic Conflict',
      description: 'Resolve a flagged contradiction between two competing taste learnings.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        conflictedLearningId: z.string(),
        resolution: z.enum(['keep_existing', 'accept_new', 'keep_both']),
        agentName: z.string().optional(),
      },
    },
    async ({ conflictedLearningId, resolution, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const row = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(conflictedLearningId).first();
      if (!row) return mcpError(`Learning ${conflictedLearningId} not found`);
      const conflicted = mapLearning(row);
      const now = new Date().toISOString();
      if (resolution === 'keep_existing') {
        await env.DB.prepare(`UPDATE learnings SET status = 'archived', conflicts_with_id = NULL, updated_at = ? WHERE id = ?`)
          .bind(now, conflicted.id)
          .run();
        if (conflicted.conflictsWithId) {
          await env.DB.prepare(`UPDATE learnings SET confidence = MIN(0.99, confidence + 0.05), updated_at = ? WHERE id = ?`)
            .bind(now, conflicted.conflictsWithId)
            .run();
        }
      } else if (resolution === 'accept_new') {
        if (conflicted.conflictsWithId) {
          await env.DB.prepare(`UPDATE learnings SET status = 'archived', updated_at = ? WHERE id = ?`)
            .bind(now, conflicted.conflictsWithId)
            .run();
        }
        await env.DB.prepare(
          `UPDATE learnings SET status = 'enforced', confidence = ?, conflicts_with_id = NULL, updated_at = ? WHERE id = ?`,
        )
          .bind(Math.max(conflicted.confidence, 0.76), now, conflicted.id)
          .run();
      } else {
        await env.DB.prepare(`UPDATE learnings SET status = 'hint', conflicts_with_id = NULL, updated_at = ? WHERE id = ?`)
          .bind(now, conflicted.id)
          .run();
      }
      await d1SyncPackageMarkdown(env.DB, conflicted.packageId);
      const updated = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(conflicted.id).first();
      const out = JSON.stringify({ resolved: updated ? mapLearning(updated) : conflicted }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_resolve_conflict', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 6. taste_lint
  server.registerTool(
    'taste_lint',
    {
      title: 'Lint Taste Packages',
      description: 'Compile and validate stored taste.md packages in Cloudflare D1.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        workspaceId: z.string().optional(),
        agentName: z.string().optional(),
      },
    },
    async ({ workspaceId, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const [pkgRows, lrnRows] = await Promise.all([
        workspaceId?.trim()
          ? env.DB.prepare('SELECT * FROM packages WHERE LOWER(namespace) = LOWER(?)').bind(workspaceId.trim()).all()
          : env.DB.prepare('SELECT * FROM packages ORDER BY scope, namespace').all(),
        env.DB.prepare('SELECT * FROM learnings ORDER BY confidence DESC').all(),
      ]);
      const allLearnings = lrnRows.results.map(mapLearning);
      const results: LintFileResult[] = [];
      for (const p of pkgRows.results) {
        const pkgId = String(p.id);
        const scope = p.scope as TasteScope;
        const ns = String(p.namespace || 'local-studio');
        const name = String(p.name || scope);
        const pkgLearnings = allLearnings.filter((l) => l.packageId === pkgId);
        const md = compileTasteMarkdown({ title: name, scope, learnings: pkgLearnings });
        const nsPrefix = ns === 'local-studio' || ns === 'local' ? '' : `${ns}/`;
        const fileName =
          scope === 'project'
            ? `.tastecaliber/taste/${nsPrefix}taste.md`
            : scope === 'global'
              ? `~/.tastecaliber/taste/${nsPrefix}${name}/taste.md`
              : `tastecaliber.dev/${ns}/${name}/taste.md`;
        results.push(lintTasteMarkdown(fileName, md));
      }
      if (results.length === 0) {
        const md = compileTasteMarkdown({ title: 'tastecaliber-edge', scope: 'project', learnings: allLearnings });
        results.push(lintTasteMarkdown('.tastecaliber/taste/taste.md', md));
      }
      const out = JSON.stringify({ results }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_lint', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 7. taste_push_pull
  server.registerTool(
    'taste_push_pull',
    {
      title: 'Push or Pull Taste Packages',
      description: 'Merge or overwrite learnings between project, global, and remote scopes.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        action: z.enum(['push', 'pull']),
        fromScope: z.enum(['project', 'global', 'remote']),
        toScope: z.enum(['project', 'global', 'remote']),
        overwrite: z.boolean().optional().default(false),
        workspaceId: z.string().optional(),
        agentName: z.string().optional(),
      },
    },
    async ({ fromScope, toScope, overwrite, workspaceId, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const targetPackageId = await ensureEdgeWorkspacePackage(env.DB, workspaceId, toScope);
      const allRows = workspaceId?.trim()
        ? await env.DB.prepare(
            `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?)`,
          )
            .bind(workspaceId.trim())
            .all()
        : await env.DB.prepare('SELECT * FROM learnings').all();
      const all = allRows.results.map(mapLearning);
      const src = all.filter((l) => l.scope === fromScope && l.status !== 'archived');
      const target = all.filter((l) => l.scope === toScope);
      const now = new Date().toISOString();
      let added = 0;
      let updated = 0;
      let unchanged = 0;
      if (overwrite) {
        if (workspaceId?.trim()) {
          await env.DB.prepare('DELETE FROM learnings WHERE package_id = ?').bind(targetPackageId).run();
        } else {
          await env.DB.prepare('DELETE FROM learnings WHERE scope = ?').bind(toScope).run();
        }
      }
      for (const s of src) {
        const match = !overwrite
          ? target.find((t) => t.ruleKey === s.ruleKey && t.category === s.category)
          : undefined;
        if (!match) {
          const vec = s.embedding ?? computeSemanticVector(`${s.category} ${s.ruleText}`);
          await env.DB.prepare(
            `INSERT INTO learnings (id, package_id, scope, category, rule_key, rule_text, rationale, confidence, status, reward_sum, accept_count, reject_count, kl_divergence, evidence_count, conflicts_with_id, tags, embedding_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
          )
            .bind(
              `lrn-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
              targetPackageId,
              toScope,
              s.category,
              s.ruleKey,
              s.ruleText,
              s.rationale,
              s.confidence,
              s.status === 'conflicted' ? 'hint' : s.status,
              s.rewardSum,
              s.acceptCount,
              s.rejectCount,
              s.klDivergence,
              s.evidenceCount,
              JSON.stringify(s.tags ?? []),
              JSON.stringify(vec),
              now,
              now,
            )
            .run();
          added++;
        } else if (Math.abs(match.confidence - s.confidence) >= 0.02) {
          const mergedConf = Math.round(((match.confidence + s.confidence) / 2) * 10000) / 10000;
          await env.DB.prepare('UPDATE learnings SET confidence = ?, updated_at = ? WHERE id = ?')
            .bind(mergedConf, now, match.id)
            .run();
          updated++;
        } else {
          unchanged++;
        }
      }
      await d1SyncPackageMarkdown(env.DB, targetPackageId);
      const out = JSON.stringify({ added, updated, unchanged, fromScope, toScope }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_push_pull', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 8. taste_list_providers
  server.registerTool(
    'taste_list_providers',
    {
      title: 'List Model Providers & Fast Presets',
      description: 'View configured providers and curated NVIDIA NIM / OpenRouter model presets.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        agentName: z.string().optional(),
      },
    },
    async ({ agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const rows = await env.DB.prepare('SELECT * FROM providers ORDER BY is_active DESC, name ASC').all();
      const providers = rows.results.map((r) => mapProvider(env, r));
      const out = JSON.stringify({ providers, nvidiaFastModels: NVIDIA_FAST_MODELS, openRouterFreeModels: OPENROUTER_FREE_MODELS }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_list_providers', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 9. taste_set_provider
  server.registerTool(
    'taste_set_provider',
    {
      title: 'Switch Active Model Provider',
      description: 'Assign a provider and optional modelId to Step 1, Step 3, or both.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        providerId: z.string(),
        role: z.enum(['input_extractor', 'output_writer', 'both', 'standby']).default('both'),
        modelId: z.string().optional(),
        agentName: z.string().optional(),
      },
    },
    async ({ providerId, role, modelId, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const existing = await env.DB.prepare('SELECT id FROM providers WHERE id = ?').bind(providerId).first();
      if (!existing) return mcpError(`Provider ${providerId} not found`, 'Call taste_list_providers first.');
      if (modelId?.trim()) {
        await env.DB.prepare('UPDATE providers SET model_id = ? WHERE id = ?').bind(modelId.trim(), providerId).run();
      }
      if (role === 'both') {
        await env.DB.prepare(`UPDATE providers SET is_active = 0, role = 'standby'`).run();
      } else if (role === 'input_extractor' || role === 'output_writer') {
        const otherRole = role === 'input_extractor' ? 'output_writer' : 'input_extractor';
        await env.DB.prepare(`UPDATE providers SET role = ? WHERE role = 'both' AND id != ?`).bind(otherRole, providerId).run();
        await env.DB.prepare(`UPDATE providers SET is_active = 0, role = 'standby' WHERE role = ? AND id != ?`).bind(role, providerId).run();
      }
      await env.DB.prepare('UPDATE providers SET role = ?, is_active = ? WHERE id = ?')
        .bind(role, role === 'standby' ? 0 : 1, providerId)
        .run();
      const rows = await env.DB.prepare('SELECT * FROM providers ORDER BY is_active DESC, name ASC').all();
      const providers = rows.results.map((r) => mapProvider(env, r));
      const out = JSON.stringify({ providers }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_set_provider', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 10. taste_configure_settings
  server.registerTool(
    'taste_configure_settings',
    {
      title: 'Configure Taste Learning Settings',
      description: 'Enable or pause TasteCaliber learning at project or user scope.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        tasteLearningProject: z.boolean().optional(),
        tasteLearningUser: z.boolean().optional(),
      },
    },
    async ({ tasteLearningProject, tasteLearningUser }) => {
      if (typeof tasteLearningProject === 'boolean') {
        await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
          .bind('tasteLearningProject', String(tasteLearningProject))
          .run();
      }
      if (typeof tasteLearningUser === 'boolean') {
        await env.DB.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
          .bind('tasteLearningUser', String(tasteLearningUser))
          .run();
      }
      const rows = await env.DB.prepare('SELECT key, value FROM settings').all();
      const settingsMap: Record<string, string> = {};
      for (const r of rows.results) {
        settingsMap[String(r.key)] = String(r.value);
      }
      const out = JSON.stringify({ settings: settingsMap }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_configure_settings', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 11. taste_bootstrap
  server.registerTool(
    'taste_bootstrap',
    {
      title: 'Bootstrap Taste From Guidelines',
      description: 'Batch extract and classify multiple preferences from pasted bullet lists or guidelines.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        text: z.string().min(10),
        filePath: z.string().optional(),
        scope: z.enum(['project', 'global', 'remote']).optional().default('project'),
        workspaceId: z.string().optional(),
        agentName: z.string().optional().default('Edge Bootstrap'),
      },
    },
    async ({ text, filePath, scope, workspaceId, agentName }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const lines = text
        .split(/\r?\n/)
        .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
        .filter((l) => l.length >= 10)
        .slice(0, 12);
      const learned: unknown[] = [];
      let skippedNoise = 0;
      for (const line of lines) {
        const res = await d1RecordSignal(env, env.DB, {
          signalType: 'prompt',
          rawInput: line,
          filePath,
          scope,
          workspaceId,
          agentName,
        });
        if (res.decision.isPreference) learned.push(res);
        else skippedNoise++;
      }
      const out = JSON.stringify({ processedCount: lines.length, learnedCount: learned.length, skippedNoise, learned }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_bootstrap', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 12. taste_record_micro_skill
  server.registerTool(
    'taste_record_micro_skill',
    {
      title: 'Record or Corroborate Operational Micro-Skill',
      description: 'Store or corroborate an operational repository/workflow fact (promotes to verified at >=2).',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        category: z.string().optional().default('pattern'),
        triggerPattern: z.string().min(3),
        factText: z.string().min(5),
        scope: z.enum(['project', 'global', 'remote']).optional().default('project'),
        estimatedTokensSaved: z.number().min(50).max(2000).optional().default(240),
        agentName: z.string().optional().default('Edge MCP Agent'),
      },
    },
    async ({ category, triggerPattern, factText, scope, estimatedTokensSaved, agentName }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const now = new Date().toISOString();
      const cat = normalizeCategorySlug(category);
      const existing = await env.DB.prepare(
        `SELECT * FROM micro_skills WHERE scope = ? AND status != 'retired' AND (LOWER(trigger_pattern) = LOWER(?) OR LOWER(fact_text) = LOWER(?))`,
      )
        .bind(scope, triggerPattern.trim(), factText.trim())
        .first();
      if (existing) {
        const nextCorr = Number(existing.corroborations) + 1;
        const nextStatus: MicroSkillStatus = nextCorr >= 2 ? 'verified' : 'candidate';
        await env.DB.prepare('UPDATE micro_skills SET corroborations = ?, status = ?, fact_text = ?, updated_at = ? WHERE id = ?')
          .bind(nextCorr, nextStatus, factText.trim(), now, String(existing.id))
          .run();
        const updated = await env.DB.prepare('SELECT * FROM micro_skills WHERE id = ?').bind(String(existing.id)).first();
        const out = JSON.stringify({ microSkill: updated ? mapMicroSkill(updated) : null, corroborated: true }, null, 2);
        await d1RecordToolUsage(env.DB, 'taste_record_micro_skill', estimateTokens(out));
        return { content: [{ type: 'text', text: out }] };
      }
      const id = `ms-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      await env.DB.prepare(
        `INSERT INTO micro_skills (id, scope, category, trigger_pattern, fact_text, corroborations, status, estimated_tokens_saved, last_used_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'candidate', ?, NULL, ?, ?)`,
      )
        .bind(id, scope, cat, triggerPattern.trim(), factText.trim(), Math.round(estimatedTokensSaved), now, now)
        .run();
      const created = await env.DB.prepare('SELECT * FROM micro_skills WHERE id = ?').bind(id).first();
      const out = JSON.stringify({ microSkill: created ? mapMicroSkill(created) : null, corroborated: false }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_record_micro_skill', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 13. taste_list_micro_skills
  server.registerTool(
    'taste_list_micro_skills',
    {
      title: 'List Repository & Workflow Micro-Skills',
      description: 'Inspect verified, candidate, or retired micro-skills in Cloudflare D1.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        scope: z.enum(['all', 'project', 'global', 'remote']).optional().default('all'),
        status: z.enum(['all', 'verified', 'candidate', 'retired']).optional().default('all'),
        category: z.string().optional().default('all'),
        agentName: z.string().optional(),
      },
    },
    async ({ scope, status, category, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const rows = await env.DB.prepare('SELECT * FROM micro_skills ORDER BY corroborations DESC').all();
      const microSkills = rows.results.map(mapMicroSkill).filter((m) => {
        if (scope !== 'all' && m.scope !== scope) return false;
        if (status !== 'all' && m.status !== status) return false;
        if (category !== 'all' && m.category.toLowerCase() !== category.toLowerCase()) return false;
        return true;
      });
      const out = JSON.stringify({ count: microSkills.length, microSkills }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_list_micro_skills', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 14. taste_get_economics
  server.registerTool(
    'taste_get_economics',
    {
      title: 'Get Token Economics & Tool Pruning Report',
      description: 'Retrieve TokenEconomizer savings, loops prevented, and tool pruning advice.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        agentName: z.string().optional(),
      },
    },
    async ({ agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const [totals, evRows, msRows, toolRows] = await Promise.all([
        env.DB.prepare(
          `SELECT
             COALESCE(SUM(tokens_saved), 0) as total_saved,
             COALESCE(SUM(baseline_tokens), 0) as total_baseline,
             COALESCE(SUM(injected_tokens), 0) as total_injected,
             SUM(CASE WHEN event_type = 'loop_prevented' THEN 1 ELSE 0 END) as loops_prevented
           FROM economics_events`,
        ).first<{
          total_saved: number;
          total_baseline: number;
          total_injected: number;
          loops_prevented: number | null;
        }>(),
        env.DB.prepare('SELECT * FROM economics_events ORDER BY created_at DESC LIMIT 25').all(),
        env.DB.prepare('SELECT status FROM micro_skills').all(),
        env.DB.prepare('SELECT * FROM tool_usage ORDER BY call_count DESC').all(),
      ]);
      const recentEvents: EconomicsEvent[] = evRows.results.map((r) => ({
        id: String(r.id),
        eventType: r.event_type as EconomicsEventType,
        agentName: String(r.agent_name),
        filePath: r.file_path ? String(r.file_path) : null,
        baselineTokens: Number(r.baseline_tokens),
        injectedTokens: Number(r.injected_tokens),
        tokensSaved: Number(r.tokens_saved),
        details: String(r.details),
        createdAt: String(r.created_at),
      }));
      const totalBaselineTokens = Number(totals?.total_baseline ?? 0);
      const totalTokensSaved = Number(totals?.total_saved ?? 0);
      const totalInjectedTokens = Number(totals?.total_injected ?? 0);
      const toolUsage: ToolUsageStat[] = toolRows.results.map((r) => ({
        toolName: String(r.tool_name),
        callCount: Number(r.call_count),
        avgResponseTokens: Number(r.avg_response_tokens),
        lastCalledAt: r.last_called_at ? String(r.last_called_at) : null,
      }));
      const unusedToolRecommendations = recommendUnusedTools(EDGE_TOOL_NAMES, toolUsage);
      const out = JSON.stringify(
        {
          totalTokensSaved,
          totalBaselineTokens,
          totalInjectedTokens,
          compressionRatioPct:
            totalBaselineTokens > 0 ? Math.round((totalTokensSaved / totalBaselineTokens) * 1000) / 10 : 0,
          loopsPrevented: Number(totals?.loops_prevented ?? 0),
          verifiedMicroSkills: msRows.results.filter((m) => m.status === 'verified').length,
          candidateMicroSkills: msRows.results.filter((m) => m.status === 'candidate').length,
          toolUsage,
          unusedToolRecommendations,
          prunedAllowlistSnippet: buildPrunedAllowlistConfig(unusedToolRecommendations),
          recentEvents,
        },
        null,
        2,
      );
      await d1RecordToolUsage(env.DB, 'taste_get_economics', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 15. taste_manage_learning
  server.registerTool(
    'taste_manage_learning',
    {
      title: 'Manage Taste Learning Lifecycle',
      description: 'Edit, archive, or restore an existing taste learning by ID.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        learningId: z.string(),
        action: z.enum(['edit', 'archive', 'restore']),
        ruleText: z.string().optional(),
        rationale: z.string().optional(),
        category: z.string().optional(),
        tags: z.array(z.string()).optional(),
        hardDelete: z.boolean().optional().default(false),
        agentName: z.string().optional(),
      },
    },
    async ({ learningId, action, ruleText, rationale, category, tags, hardDelete, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const row = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(learningId).first();
      if (!row) return mcpError(`Learning ${learningId} not found`, 'Call taste_query_learnings first.');
      const existing = mapLearning(row);
      const now = new Date().toISOString();
      if (action === 'archive') {
        if (hardDelete) await env.DB.prepare('DELETE FROM learnings WHERE id = ?').bind(learningId).run();
        else {
          await env.DB.prepare(`UPDATE learnings SET status = 'archived', conflicts_with_id = NULL, updated_at = ? WHERE id = ?`)
            .bind(now, learningId)
            .run();
        }
      } else if (action === 'restore') {
        const st = existing.confidence >= 0.72 ? 'enforced' : 'hint';
        await env.DB.prepare('UPDATE learnings SET status = ?, updated_at = ? WHERE id = ?').bind(st, now, learningId).run();
      } else {
        const nextRule = ruleText?.trim() || existing.ruleText;
        const nextRat = rationale !== undefined ? rationale.trim() : existing.rationale;
        const nextCat = category?.trim() ? normalizeCategorySlug(category) : existing.category;
        const nextTags = tags ? tags.map((t) => normalizeCategorySlug(t)).filter(Boolean) : existing.tags ?? [];
        const nextVec = computeSemanticVector(`${nextCat} ${nextRule}`);
        await env.DB.prepare(
          'UPDATE learnings SET rule_text = ?, rationale = ?, category = ?, rule_key = ?, tags = ?, embedding_json = ?, updated_at = ? WHERE id = ?',
        )
          .bind(
            nextRule,
            nextRat,
            nextCat,
            normalizeRuleKey(nextRule),
            JSON.stringify(nextTags),
            JSON.stringify(nextVec),
            now,
            learningId,
          )
          .run();
      }
      await d1SyncPackageMarkdown(env.DB, existing.packageId);
      const updated = await env.DB.prepare('SELECT * FROM learnings WHERE id = ?').bind(learningId).first();
      const out = JSON.stringify(
        action === 'archive' ? { archived: true, learning: updated ? mapLearning(updated) : null, action } : { learning: updated ? mapLearning(updated) : null, action },
        null,
        2,
      );
      await d1RecordToolUsage(env.DB, 'taste_manage_learning', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 16. taste_manage_micro_skill
  server.registerTool(
    'taste_manage_micro_skill',
    {
      title: 'Manage Repository Micro-Skill Lifecycle',
      description: 'Corroborate or retire a micro-skill by ID.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        microSkillId: z.string(),
        action: z.enum(['corroborate', 'retire']),
        agentName: z.string().optional(),
      },
    },
    async ({ microSkillId, action, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const row = await env.DB.prepare('SELECT * FROM micro_skills WHERE id = ?').bind(microSkillId).first();
      if (!row) return mcpError(`Micro-skill ${microSkillId} not found`);
      const now = new Date().toISOString();
      if (action === 'retire') {
        await env.DB.prepare(`UPDATE micro_skills SET status = 'retired', updated_at = ? WHERE id = ?`).bind(now, microSkillId).run();
      } else {
        const nextCorr = Number(row.corroborations) + 1;
        await env.DB.prepare('UPDATE micro_skills SET corroborations = ?, status = ?, updated_at = ? WHERE id = ?')
          .bind(nextCorr, nextCorr >= 2 ? 'verified' : 'candidate', now, microSkillId)
          .run();
      }
      const updated = await env.DB.prepare('SELECT * FROM micro_skills WHERE id = ?').bind(microSkillId).first();
      const out = JSON.stringify({ microSkill: updated ? mapMicroSkill(updated) : null }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_manage_micro_skill', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 17. taste_verify_patch
  server.registerTool(
    'taste_verify_patch',
    {
      title: 'Verify Code or Patch Against Taste',
      description: 'Run deterministic pre-flight validation on proposed code, diffs, or drafts against enforced rules.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        code: z.string().min(1),
        filePath: z.string().optional(),
        taskQuery: z.string().optional(),
        scope: z.enum(['all', 'project', 'global', 'remote']).optional().default('all'),
        workspaceId: z.string().optional(),
        agentName: z.string().optional().default('Edge MCP Agent'),
      },
    },
    async ({ code, filePath, taskQuery, scope, workspaceId, agentName }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const lrnPromise = workspaceId?.trim()
        ? env.DB.prepare(
            `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?)`,
          )
            .bind(workspaceId.trim())
            .all()
        : env.DB.prepare('SELECT * FROM learnings').all();

      const [lrnRows, msRows] = await Promise.all([lrnPromise, env.DB.prepare('SELECT * FROM micro_skills').all()]);
      const learnings = lrnRows.results.map(mapLearning).filter((l) => scope === 'all' || l.scope === scope);
      const microSkills = msRows.results.map(mapMicroSkill).filter((m) => scope === 'all' || m.scope === scope);
      const report = verifyPatchAgainstTaste({ code, filePath, taskQuery, learnings, microSkills });
      const out = JSON.stringify(report, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_verify_patch', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 18. taste_register_domain
  server.registerTool(
    'taste_register_domain',
    {
      title: 'Register or Extend Custom Domain Pack',
      description: 'Register or update a custom domain/category pack with keywords, extensions, and conflict axes in Cloudflare D1.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        slug: z.string().min(2),
        label: z.string().min(2),
        description: z.string().optional(),
        keywords: z.array(z.string()).optional().default([]),
        fileExtensions: z.array(z.string()).optional().default([]),
        conflictAxes: z
          .array(
            z.union([
              z.tuple([z.string(), z.string()]),
              z.object({ axis: z.string().optional(), sideA: z.string(), sideB: z.string() }),
            ]),
          )
          .optional()
          .default([]),
        replace: z.boolean().optional().default(false),
        agentName: z.string().optional(),
      },
    },
    async ({ slug, label, description, keywords, fileExtensions, conflictAxes, replace, agentName }) => {
      if (agentName) await d1RecordAgentTouch(env.DB, agentName, 'http');
      const cleanSlug = normalizeCategorySlug(slug);
      if (!cleanSlug || cleanSlug.length < 2) {
        return mcpError('Domain slug must contain at least 2 alphanumeric characters.');
      }
      const now = new Date().toISOString();
      const nextKeywords = Array.from(new Set((keywords ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean)));
      const nextExts = Array.from(new Set((fileExtensions ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean)));
      const nextAxes: DomainConflictAxis[] = (conflictAxes ?? [])
        .map((item) =>
          Array.isArray(item)
            ? { axis: `${item[0]} vs ${item[1]}`, sideA: String(item[0]).trim(), sideB: String(item[1]).trim() }
            : { axis: String(item.axis || `${item.sideA} vs ${item.sideB}`), sideA: String(item.sideA).trim(), sideB: String(item.sideB).trim() },
        )
        .filter((x) => x.sideA && x.sideB);

      const existing = await env.DB.prepare('SELECT * FROM domain_packs WHERE slug = ?').bind(cleanSlug).first();
      if (existing) {
        const mergedKw = replace
          ? nextKeywords
          : Array.from(new Set([...parseJsonStringArray(existing.keywords_json), ...nextKeywords]));
        const mergedExt = replace
          ? nextExts
          : Array.from(new Set([...parseJsonStringArray(existing.file_extensions_json), ...nextExts]));
        const existingAxes = parseConflictAxes(existing.conflict_axes_json);
        const mergedAxesMap = new Map<string, DomainConflictAxis>();
        for (const ax of replace ? nextAxes : [...existingAxes, ...nextAxes]) {
          mergedAxesMap.set(`${ax.sideA.toLowerCase()}|${ax.sideB.toLowerCase()}`, ax);
        }
        const mergedAxes = Array.from(mergedAxesMap.values());
        await env.DB.prepare(
          `UPDATE domain_packs SET label = ?, description = ?, keywords_json = ?, file_extensions_json = ?, conflict_axes_json = ?, updated_at = ? WHERE slug = ?`,
        )
          .bind(
            label.trim() || String(existing.label),
            description !== undefined ? description.trim() : String(existing.description),
            JSON.stringify(mergedKw),
            JSON.stringify(mergedExt),
            JSON.stringify(mergedAxes),
            now,
            cleanSlug,
          )
          .run();
        const updated = await env.DB.prepare('SELECT * FROM domain_packs WHERE slug = ?').bind(cleanSlug).first();
        const out = JSON.stringify({ domainPack: updated ? mapDomainPack(updated) : null, created: false }, null, 2);
        await d1RecordToolUsage(env.DB, 'taste_register_domain', estimateTokens(out));
        return { content: [{ type: 'text', text: out }] };
      }

      const id = `dom-${cleanSlug}-${Date.now()}`;
      await env.DB.prepare(
        `INSERT INTO domain_packs (id, slug, label, description, keywords_json, file_extensions_json, conflict_axes_json, is_builtin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      )
        .bind(
          id,
          cleanSlug,
          label.trim() || cleanSlug,
          description?.trim() || `Custom domain pack for ${cleanSlug}`,
          JSON.stringify(nextKeywords),
          JSON.stringify(nextExts),
          JSON.stringify(nextAxes),
          now,
          now,
        )
        .run();
      const created = await env.DB.prepare('SELECT * FROM domain_packs WHERE id = ?').bind(id).first();
      const out = JSON.stringify({ domainPack: created ? mapDomainPack(created) : null, created: true }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_register_domain', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 19. taste_import_rules
  server.registerTool(
    'taste_import_rules',
    {
      title: 'Import Rules from SKILL.md / AGENTS.md / CursorRules',
      description: 'Parse SKILL.md, AGENTS.md, CLAUDE.md, .cursorrules, or .mdc documents into D1.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        content: z.string().min(8),
        fileName: z.string().optional(),
        defaultCategory: z.string().optional(),
        scope: z.enum(['project', 'global', 'remote']).optional().default('project'),
        workspaceId: z.string().optional(),
        agentName: z.string().optional().default('Edge Skill Importer'),
      },
    },
    async ({ content, fileName, defaultCategory, scope, workspaceId, agentName }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const parsed = parseExternalSkillOrRulesDocument({ content, fileName, defaultCategory });
      const learned: unknown[] = [];
      let microSkillCount = 0;
      let skippedNoise = 0;
      const now = new Date().toISOString();

      for (const cand of parsed.candidates) {
        if (cand.kind === 'micro-skill') {
          const trigger = (cand.triggerPattern || cand.rawText.slice(0, 48)).trim();
          const fact = cand.rawText.trim();
          const existingMs = await env.DB.prepare(
            `SELECT * FROM micro_skills WHERE scope = ? AND status != 'retired' AND (LOWER(trigger_pattern) = LOWER(?) OR LOWER(fact_text) = LOWER(?))`,
          )
            .bind(scope, trigger, fact)
            .first();
          if (existingMs) {
            const nextCorr = Number(existingMs.corroborations) + 1;
            const nextStatus: MicroSkillStatus = nextCorr >= 2 ? 'verified' : 'candidate';
            await env.DB.prepare('UPDATE micro_skills SET corroborations = ?, status = ?, fact_text = ?, updated_at = ? WHERE id = ?')
              .bind(nextCorr, nextStatus, fact, now, String(existingMs.id))
              .run();
          } else {
            const id = `ms-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
            await env.DB.prepare(
              `INSERT INTO micro_skills (id, scope, category, trigger_pattern, fact_text, corroborations, status, estimated_tokens_saved, last_used_at, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 1, 'candidate', 240, NULL, ?, ?)`,
            )
              .bind(id, scope, cand.preferredCategory || 'pattern', trigger, fact, now, now)
              .run();
          }
          microSkillCount++;
          continue;
        }
        const res = await d1RecordSignal(env, env.DB, {
          signalType: 'prompt',
          rawInput: cand.rawText,
          filePath: fileName,
          category: cand.preferredCategory,
          tags: cand.tags,
          scope,
          workspaceId,
          agentName,
        });
        if (res.decision.isPreference) learned.push(res);
        else skippedNoise++;
      }

      const out = JSON.stringify(
        {
          format: parsed.format,
          processedCount: parsed.candidates.length,
          learnedCount: learned.length,
          microSkillCount,
          skippedNoise,
          learned,
        },
        null,
        2,
      );
      await d1RecordToolUsage(env.DB, 'taste_import_rules', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // 20. taste_export_skill
  server.registerTool(
    'taste_export_skill',
    {
      title: 'Export Agentskills.io SKILL.md & AGENTS.md Bundle',
      description: 'Compile D1 rules & micro-skills into a portable agentskills.io SKILL.md package and AGENTS.md block.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        skillName: z.string().optional().default('tastecaliber-rules'),
        scope: z.enum(['all', 'project', 'global', 'remote']).optional().default('all'),
        categories: z.array(z.string()).optional(),
        workspaceId: z.string().optional(),
        maxTokens: z.number().min(200).max(4000).optional().default(1200),
        agentName: z.string().optional().default('Edge Skill Exporter'),
      },
    },
    async ({ skillName, scope, categories, workspaceId, maxTokens, agentName }) => {
      await d1RecordAgentTouch(env.DB, agentName, 'http');
      const lrnPromise = workspaceId?.trim()
        ? env.DB.prepare(
            `SELECT l.* FROM learnings l INNER JOIN packages p ON p.id = l.package_id WHERE LOWER(p.namespace) = LOWER(?)`,
          )
            .bind(workspaceId.trim())
            .all()
        : env.DB.prepare('SELECT * FROM learnings').all();

      const [lrnRows, msRows, domRows] = await Promise.all([
        lrnPromise,
        env.DB.prepare('SELECT * FROM micro_skills').all(),
        env.DB.prepare('SELECT * FROM domain_packs').all(),
      ]);

      const bundle = compileAgentSkillBundle({
        skillName,
        scope,
        categories,
        maxTokens,
        learnings: lrnRows.results.map(mapLearning),
        microSkills: msRows.results.map(mapMicroSkill),
        customDomains: domRows.results.map(mapDomainPack),
      });
      const out = JSON.stringify({ bundle, writtenPaths: [] }, null, 2);
      await d1RecordToolUsage(env.DB, 'taste_export_skill', estimateTokens(out));
      return { content: [{ type: 'text', text: out }] };
    },
  );

  // Resources
  server.registerResource(
    'project-taste-markdown',
    'taste://profile/project',
    { title: 'Project Taste Profile (taste.md)', description: 'Compiled project rules', mimeType: 'text/markdown' },
    async () => {
      const rows = await env.DB.prepare(`SELECT * FROM learnings WHERE scope = 'project'`).all();
      return {
        contents: [
          {
            uri: 'taste://profile/project',
            mimeType: 'text/markdown',
            text: compileTasteMarkdown({ title: 'tastecaliber-edge', scope: 'project', learnings: rows.results.map(mapLearning) }),
          },
        ],
      };
    },
  );

  server.registerResource(
    'global-taste-markdown',
    'taste://profile/global',
    { title: 'Global Personal Taste Profile', description: 'Compiled global rules', mimeType: 'text/markdown' },
    async () => {
      const rows = await env.DB.prepare(`SELECT * FROM learnings WHERE scope = 'global'`).all();
      return {
        contents: [
          {
            uri: 'taste://profile/global',
            mimeType: 'text/markdown',
            text: compileTasteMarkdown({ title: 'global', scope: 'global', learnings: rows.results.map(mapLearning) }),
          },
        ],
      };
    },
  );

  server.registerResource(
    'meta-rl-objective',
    'taste://objective/metrics',
    { title: 'Meta-NeuroSymbolic RL Telemetry', description: 'Recent RL episodes', mimeType: 'application/json' },
    async () => {
      const rows = await env.DB.prepare('SELECT * FROM rl_episodes ORDER BY created_at DESC LIMIT 20').all();
      const episodes = rows.results.map(mapRlEpisode);
      return {
        contents: [
          {
            uri: 'taste://objective/metrics',
            mimeType: 'application/json',
            text: JSON.stringify({ episodes }, null, 2),
          },
        ],
      };
    },
  );

  server.registerResource(
    'taste-domains-index',
    'taste://domains',
    { title: 'Active Domains & Category Index', description: 'Canonical & custom domains', mimeType: 'application/json' },
    async () => {
      const [domRows, lrnRows] = await Promise.all([
        env.DB.prepare('SELECT * FROM domain_packs ORDER BY is_builtin DESC, slug ASC').all(),
        env.DB.prepare(`SELECT category FROM learnings WHERE status != 'archived'`).all(),
      ]);
      const counts: Record<string, number> = {};
      for (const l of lrnRows.results) {
        const cat = String(l.category);
        counts[cat] = (counts[cat] ?? 0) + 1;
      }
      return {
        contents: [
          {
            uri: 'taste://domains',
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                canonicalFacets: TASTE_CATEGORIES,
                domainPacks: domRows.results.map(mapDomainPack),
                activeCategoryCounts: counts,
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerResource(
    'taste-category-slice',
    new ResourceTemplate('taste://category/{category}', {
      list: async () => {
        const [domRows, lrnCats] = await Promise.all([
          env.DB.prepare('SELECT slug FROM domain_packs').all(),
          env.DB.prepare(`SELECT DISTINCT category FROM learnings WHERE status != 'archived'`).all(),
        ]);
        const cats = Array.from(
          new Set<string>([
            ...TASTE_CATEGORIES,
            ...domRows.results.map((d) => String(d.slug)),
            ...lrnCats.results.map((c) => String(c.category)),
          ]),
        ).sort();
        return {
          resources: cats.map((c) => ({
            uri: `taste://category/${c}`,
            name: `Taste Slice: ${c}`,
            mimeType: 'text/markdown',
          })),
        };
      },
    }),
    { title: 'Domain/Category Taste Slice', description: 'Compiled rules for a single category', mimeType: 'text/markdown' },
    async (uri, variables) => {
      const cat = normalizeCategorySlug(String(variables.category ?? 'general'));
      const rows = await env.DB.prepare('SELECT * FROM learnings WHERE category = ?').bind(cat).all();
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'text/markdown',
            text: compileTasteMarkdown({ title: `edge / ${cat}`, scope: 'project', learnings: rows.results.map(mapLearning) }),
          },
        ],
      };
    },
  );

  server.registerResource(
    'taste-micro-skills-slice',
    new ResourceTemplate('taste://micro-skills/{category}', {
      list: async () => {
        const rows = await env.DB.prepare('SELECT DISTINCT category FROM micro_skills').all();
        const cats = Array.from(new Set(['all', ...rows.results.map((r) => String(r.category))]));
        return {
          resources: cats.map((cat) => ({
            uri: `taste://micro-skills/${cat}`,
            name: `Micro-Skills: ${cat}`,
            mimeType: 'application/json',
          })),
        };
      },
    }),
    { title: 'Operational Micro-Skills Slice', description: 'Operational facts filtered by category', mimeType: 'application/json' },
    async (uri, variables) => {
      const cat = String(variables.category ?? 'all').toLowerCase();
      const rows =
        cat === 'all'
          ? await env.DB.prepare('SELECT * FROM micro_skills ORDER BY corroborations DESC').all()
          : await env.DB.prepare('SELECT * FROM micro_skills WHERE LOWER(category) = LOWER(?) ORDER BY corroborations DESC').bind(cat).all();
      const microSkills = rows.results.map(mapMicroSkill);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify({ category: cat, count: microSkills.length, microSkills }, null, 2),
          },
        ],
      };
    },
  );

  // Prompts
  server.registerPrompt(
    'apply_coding_taste',
    {
      title: 'Apply Coding Taste',
      description: 'Inject enforced developer preferences before generating or reviewing code',
      argsSchema: { task: z.string() },
    },
    async ({ task }) => {
      const rows = await env.DB.prepare(`SELECT * FROM learnings WHERE status = 'enforced' ORDER BY confidence DESC`).all();
      const rules = rows.results.map(mapLearning).map((l) => `- (${l.category}, ${l.confidence.toFixed(2)}) ${l.ruleText}`).join('\n');
      return {
        messages: [
          { role: 'user', content: { type: 'text', text: `Task: "${task}"\n\nFollow these enforced TasteCaliber rules:\n\n${rules}` } },
        ],
      };
    },
  );

  server.registerPrompt(
    'apply_taste_for_domain',
    {
      title: 'Apply Domain & Daily-Task Taste',
      description: 'Inject budgeted rules and verified micro-skills tailored to any domain',
      argsSchema: {
        task: z.string(),
        domain: z.string().optional(),
        filePath: z.string().optional(),
      },
    },
    async ({ task, domain, filePath }) => {
      const [lrnRows, msRows, domRows] = await Promise.all([
        env.DB.prepare('SELECT * FROM learnings').all(),
        env.DB.prepare('SELECT * FROM micro_skills').all(),
        env.DB.prepare('SELECT * FROM domain_packs').all(),
      ]);
      const budgeted = selectBudgetedLearnings({
        learnings: lrnRows.results.map(mapLearning),
        microSkills: msRows.results.map(mapMicroSkill),
        customDomains: domRows.results.map(mapDomainPack),
        categories: domain ? [normalizeCategorySlug(domain)] : undefined,
        filePath,
        taskQuery: task,
        maxTokens: 900,
        compact: true,
      });
      return {
        messages: [
          { role: 'user', content: { type: 'text', text: `Task: "${task}"\n\n${budgeted.markdownText}` } },
        ],
      };
    },
  );

  return server;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, Authorization, X-API-Key',
        },
      });
    }

    if (url.pathname === '/api/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          brand: 'TasteCaliber',
          runtime: 'cloudflare-workers',
          engine: 'Taste',
          authProtected: Boolean(env.TASTE_API_TOKEN?.trim()),
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.pathname !== '/mcp') {
      return new Response(
        JSON.stringify({ name: 'tastecaliber-mcp-edge', version: '1.2.0', endpoint: '/mcp', health: '/api/health', tools: EDGE_TOOL_NAMES }),
        { headers: { 'content-type': 'application/json' } },
      );
    }

    const expectedToken = env.TASTE_API_TOKEN?.trim();
    if (expectedToken) {
      const auth = request.headers.get('authorization') || '';
      const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      const apiKey = (request.headers.get('x-api-key') || '').trim();
      if (bearer !== expectedToken && apiKey !== expectedToken) {
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: Bearer TASTE_API_TOKEN required' }, id: null }),
          { status: 401, headers: { 'content-type': 'application/json' } },
        );
      }
    }

    await ensureEdgeSeeds(env.DB);
    const server = buildEdgeMcpServer(env);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return transport.handleRequest(request);
  },
};
