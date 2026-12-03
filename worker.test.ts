import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import worker, { type WorkerEnv } from './worker.ts';
import { validateProviderBaseUrl } from './src/engine/urlSafety.ts';

function createMockD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  const migrationSql = fs.readFileSync(path.resolve(process.cwd(), 'migrations', '0001_init.sql'), 'utf8');
  sqlite.exec(migrationSql);

  const db = {
    prepare(query: string) {
      let bound: SQLInputValue[] = [];
      const stmtApi = {
        bind(...values: unknown[]) {
          bound = values.map((v) => (v === undefined ? null : (v as SQLInputValue)));
          return stmtApi;
        },
        async all<T = Record<string, unknown>>() {
          const rows = sqlite.prepare(query).all(...bound) as T[];
          return { results: rows };
        },
        async first<T = Record<string, unknown>>() {
          const row = sqlite.prepare(query).get(...bound) as T | undefined;
          return row ?? null;
        },
        async run() {
          const res = sqlite.prepare(query).run(...bound);
          return { success: true, meta: res };
        },
      };
      return stmtApi;
    },
  };

  return { sqlite, db };
}

async function callWorkerMcp(env: WorkerEnv, body: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const req = new Request('https://tastecaliber.example.workers.dev/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return worker.fetch(req, env);
}

async function callWorkerTool(
  env: WorkerEnv,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, any>> {
  const res = await callWorkerMcp(env, {
    jsonrpc: '2.0',
    id: Math.floor(Math.random() * 100000),
    method: 'tools/call',
    params: { name, arguments: args },
  });
  assert.equal(res.status, 200);
  const payload = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: { message?: string };
  };
  assert.ok(!payload.error, `Unexpected JSON-RPC error: ${payload.error?.message}`);
  const text = payload.result?.content?.[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, any>;
}

test('validateProviderBaseUrl blocks metadata/private hosts and restricts localhost to local engines', () => {
  assert.equal(validateProviderBaseUrl('https://integrate.api.nvidia.com/v1/', 'nvidia'), 'https://integrate.api.nvidia.com/v1');
  assert.equal(validateProviderBaseUrl('http://localhost:11434/v1/', 'local'), 'http://localhost:11434/v1');
  assert.throws(() => validateProviderBaseUrl('http://169.254.169.254/latest/meta-data', 'custom'));
  assert.throws(() => validateProviderBaseUrl('http://10.0.0.5:8080/v1', 'local'));
  assert.throws(() => validateProviderBaseUrl('http://localhost:8000/v1', 'custom'));
  assert.throws(() => validateProviderBaseUrl('ftp://example.com/v1', 'custom'));
});

test('Worker health, auth guard, and D1 seed completeness after 0001_init.sql migration', async () => {
  const { sqlite, db } = createMockD1();
  const env: WorkerEnv = { DB: db, TASTE_API_TOKEN: 'secret-edge-token' };

  const healthRes = await worker.fetch(new Request('https://example.workers.dev/api/health'), env);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { ok: boolean; runtime: string; authProtected: boolean };
  assert.equal(health.ok, true);
  assert.equal(health.runtime, 'cloudflare-workers');
  assert.equal(health.authProtected, true);

  const unauthRes = await callWorkerMcp(env, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
  assert.equal(unauthRes.status, 401);

  const authRes = await callWorkerMcp(
    env,
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    'secret-edge-token',
  );
  assert.equal(authRes.status, 200);

  // Even though 0001_init.sql seeded pkg-project-main, ensureEdgeSeeds must also create global + remote packages
  const pkgRows = sqlite.prepare('SELECT id FROM packages').all() as Array<{ id: string }>;
  const ids = new Set(pkgRows.map((p) => p.id));
  assert.ok(ids.has('pkg-project-main'));
  assert.ok(ids.has('pkg-global-ts'));
  assert.ok(ids.has('pkg-remote-team'));
});

test('Worker D1 parity: workspace isolation, conflict boost, pause dry-run, domain merge, push/pull average, and micro-skill economics', async () => {
  const { sqlite, db } = createMockD1();
  const env: WorkerEnv = { DB: db };

  // 1. Workspace-scoped conflict detection + keep_existing rival confidence boost
  const sigA1 = await callWorkerTool(env, 'taste_record_signal', {
    signalType: 'prompt',
    rawInput: 'Always use semicolons across TypeScript modules',
    filePath: 'src/index.ts',
    scope: 'project',
    workspaceId: 'repo-alpha',
    agentName: 'Parity Agent',
  });
  assert.equal(sigA1.dryRun, false);
  assert.equal(sigA1.contradictsId, null);

  // Different workspace should NOT conflict with repo-alpha rule
  const sigB1 = await callWorkerTool(env, 'taste_record_signal', {
    signalType: 'prompt',
    rawInput: 'Omit semicolons across TypeScript modules',
    filePath: 'src/index.ts',
    scope: 'project',
    workspaceId: 'repo-beta',
    agentName: 'Parity Agent',
  });
  assert.equal(sigB1.contradictsId, null);

  // Same workspace SHOULD flag symbolic conflict
  const sigA2 = await callWorkerTool(env, 'taste_record_signal', {
    signalType: 'prompt',
    rawInput: 'Omit semicolons across TypeScript modules',
    filePath: 'src/index.ts',
    scope: 'project',
    workspaceId: 'repo-alpha',
    agentName: 'Parity Agent',
  });
  assert.equal(sigA2.contradictsId, sigA1.learningId);
  assert.equal(sigA2.status, 'conflicted');

  const resolved = await callWorkerTool(env, 'taste_resolve_conflict', {
    conflictedLearningId: sigA2.learningId,
    resolution: 'keep_existing',
    agentName: 'Parity Agent',
  });
  assert.equal(resolved.resolved.status, 'archived');
  const rivalAfter = sqlite.prepare('SELECT confidence FROM learnings WHERE id = ?').get(sigA1.learningId) as {
    confidence: number;
  };
  assert.ok(rivalAfter.confidence > sigA1.confidence, 'keep_existing should boost rival confidence');

  // 2. Learning pause dry-run mode
  const pausedSettings = await callWorkerTool(env, 'taste_configure_settings', { tasteLearningProject: false });
  assert.equal(pausedSettings.settings.tasteLearningProject, 'false');

  const beforePauseCount = (sqlite.prepare('SELECT COUNT(*) as cnt FROM learnings').get() as { cnt: number }).cnt;
  const drySignal = await callWorkerTool(env, 'taste_record_signal', {
    signalType: 'prompt',
    rawInput: 'Prefer early guard returns over nested conditional blocks',
    scope: 'project',
    workspaceId: 'repo-alpha',
    agentName: 'Parity Agent',
  });
  assert.equal(drySignal.dryRun, true);
  assert.equal(drySignal.learningId, 'dry-run-session-only');
  const afterPauseCount = (sqlite.prepare('SELECT COUNT(*) as cnt FROM learnings').get() as { cnt: number }).cnt;
  assert.equal(afterPauseCount, beforePauseCount);

  await callWorkerTool(env, 'taste_configure_settings', { tasteLearningProject: true });

  // 3. Domain pack non-destructive merge preserves built-in flag and existing keywords
  const mergedDom = await callWorkerTool(env, 'taste_register_domain', {
    slug: 'python',
    label: 'Python & ML',
    keywords: ['polars'],
    fileExtensions: ['.pyx'],
    conflictAxes: [['unittest', 'pytest']],
  });
  assert.equal(mergedDom.created, false);
  assert.equal(mergedDom.domainPack.isBuiltin, true);
  assert.ok(mergedDom.domainPack.keywords.includes('pytest'));
  assert.ok(mergedDom.domainPack.keywords.includes('polars'));

  // 4. Micro-skill corroboration + taste_get_context touches last_used_at & logs economics + agent_connections
  await callWorkerTool(env, 'taste_record_micro_skill', {
    category: 'test',
    triggerPattern: 'running unit tests',
    factText: 'Run npx tsx --test src/engine/taste1.test.ts',
    scope: 'project',
    agentName: 'Parity Agent',
  });
  const ms2 = await callWorkerTool(env, 'taste_record_micro_skill', {
    category: 'test',
    triggerPattern: 'running unit tests',
    factText: 'Run npx tsx --test src/engine/taste1.test.ts',
    scope: 'project',
    agentName: 'Parity Agent',
  });
  assert.equal(ms2.microSkill.status, 'verified');

  const ctx = await callWorkerTool(env, 'taste_get_context', {
    scope: 'all',
    filePath: 'src/index.ts',
    taskQuery: 'running unit tests',
    workspaceId: 'repo-alpha',
    responseFormat: 'json',
    agentName: 'Parity Agent',
  });
  assert.ok(Array.isArray(ctx.injectedMicroSkills) && ctx.injectedMicroSkills.length >= 1);
  const msRow = sqlite.prepare('SELECT last_used_at FROM micro_skills WHERE id = ?').get(ms2.microSkill.id) as {
    last_used_at: string | null;
  };
  assert.ok(msRow.last_used_at, 'taste_get_context should update micro_skills.last_used_at');

  const econ = await callWorkerTool(env, 'taste_get_economics', {});
  assert.equal(econ.verifiedMicroSkills, 1);
  assert.ok(econ.totalTokensSaved > 0);
  const agentRow = sqlite
    .prepare(`SELECT call_count FROM agent_connections WHERE agent_name = 'Parity Agent'`)
    .get() as { call_count: number } | undefined;
  assert.ok((agentRow?.call_count ?? 0) >= 4);

  // 5. Push/pull merges confidence & taste_lint reports per-package lint results
  await callWorkerTool(env, 'taste_push_pull', {
    action: 'push',
    fromScope: 'project',
    toScope: 'global',
    workspaceId: 'repo-alpha',
  });
  sqlite
    .prepare(`UPDATE learnings SET confidence = 0.60 WHERE scope = 'global'`)
    .run();
  const pullRes = await callWorkerTool(env, 'taste_push_pull', {
    action: 'push',
    fromScope: 'project',
    toScope: 'global',
    workspaceId: 'repo-alpha',
  });
  assert.ok(pullRes.updated >= 1);

  const lintRes = await callWorkerTool(env, 'taste_lint', {});
  assert.ok(Array.isArray(lintRes.results) && lintRes.results.length >= 3);
  assert.ok(lintRes.results.every((r: { valid: boolean }) => r.valid));
});
