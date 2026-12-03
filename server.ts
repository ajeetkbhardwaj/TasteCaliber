import fs from 'node:fs';
import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  ALL_MCP_TOOL_NAMES,
  corroborateMicroSkillById,
  deleteDomainPack,
  deleteProvider,
  ensureWorkspacePackage,
  getDb,
  getEconomicsSummary,
  getSettings,
  lintAllPackages,
  listDomainPacks,
  listLearnings,
  listMicroSkills,
  listPackages,
  listProviders,
  listRlEpisodes,
  listSignals,
  listWorkspaces,
  retireMicroSkill,
  syncAllPackageMarkdown,
  upsertDomainPack,
  upsertOrCorroborateMicroSkill,
} from './server/db.ts';
import { createTasteMcpServer } from './server/mcp.ts';
import {
  applyLearningFeedback,
  archiveOrDeleteLearning,
  bootstrapTasteFromSnippets,
  editLearning,
  importRulesFromDocument,
  processTasteSignal,
  pushOrPullPackages,
  resolveLearningConflict,
  restoreLearning,
} from './server/pipeline.ts';
import {
  activateProviderRole,
  testProviderConnectivity,
  updateProviderSettings,
  validateProviderBaseUrl,
} from './server/providers.ts';
import { compileAgentSkillBundle } from './src/engine/skillsBridge.ts';
import { META_RL_CONFIG, verifyPatchAgainstTaste } from './src/engine/taste1.ts';
import { NVIDIA_FAST_MODELS, OPENROUTER_FREE_MODELS } from './src/engine/types.ts';
import type {
  MicroSkillCategory,
  ProviderKind,
  ProviderRole,
  SignalType,
  TasteCategory,
  TasteScope,
} from './src/engine/types.ts';

function parseServerArgs(): { port: number; host: string } {
  const args = process.argv.slice(2);
  let cliPort: number | undefined;
  let cliHost: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isFinite(parsed) && parsed > 0) cliPort = parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isFinite(parsed) && parsed > 0) cliPort = parsed;
    } else if (arg === '--host' && args[i + 1]) {
      cliHost = args[i + 1];
    } else if (arg.startsWith('--host=')) {
      cliHost = arg.slice('--host='.length);
    }
  }

  const defaultPort = process.env.NODE_ENV === 'production' ? Number(process.env.PORT || 3000) : 3000;
  const port = cliPort ?? defaultPort;
  const host = cliHost ?? process.env.HOST ?? '0.0.0.0';
  return { port, host };
}

const { port: PORT, host: HOST } = parseServerArgs();

async function startServer(): Promise<void> {
  const db = getDb();
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '2mb' }));

  // CORS + optional Bearer token auth (when TASTE_API_TOKEN env var is set) for Streamable HTTP MCP clients
  app.use('/mcp', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, Authorization, X-API-Key');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    const expectedToken = process.env.TASTE_API_TOKEN?.trim();
    if (expectedToken) {
      const authHeader = req.headers.authorization || '';
      const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const apiKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
      if (bearer !== expectedToken && apiKey !== expectedToken) {
        res.status(401).json({
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Unauthorized: valid Bearer TASTE_API_TOKEN required for remote /mcp access' },
          id: null,
        });
        return;
      }
    }

    next();
  });

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      brand: 'TasteCaliber',
      engine: 'Taste',
      storage: 'sqlite',
      authProtected: Boolean(process.env.TASTE_API_TOKEN?.trim()),
    });
  });

  // Streamable HTTP MCP Endpoint (stateless JSON-RPC 2.0 + SSE compatible)
  app.post('/mcp', async (req, res) => {
    const server = createTasteMcpServer(db, 'http');
    try {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.on('close', () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'MCP transport failure';
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message },
          id: null,
        });
      }
    }
  });

  app.get('/mcp', (_req, res) => {
    res.json({
      name: 'tastecaliber-mcp',
      version: '1.2.0',
      transport: 'streamable-http',
      endpoint: '/mcp',
      stdioCommand: 'npx tsx mcp-stdio.ts',
      authRequired: Boolean(process.env.TASTE_API_TOKEN?.trim()),
      tools: ALL_MCP_TOOL_NAMES,
    });
  });

  app.delete('/mcp', (_req, res) => {
    res.status(200).json({ closed: true });
  });

  // Overview & Dashboard State
  app.get('/api/overview', (req, res) => {
    const rawWs = typeof req.query.workspaceId === 'string' ? req.query.workspaceId.trim() : '';
    const activeWorkspace = rawWs && rawWs !== 'all' ? rawWs : 'all';
    const nsFilter = activeWorkspace !== 'all' ? activeWorkspace : undefined;

    const learnings = listLearnings(db, nsFilter ? { namespace: nsFilter } : undefined);
    const packages = listPackages(db);
    const workspaces = listWorkspaces(db);
    const signals = listSignals(db, 12);
    const episodes = listRlEpisodes(db, 30);
    const providers = listProviders(db);
    const settings = getSettings(db);
    const lintResults = lintAllPackages(db, nsFilter);
    const microSkills = listMicroSkills(db);
    const economics = getEconomicsSummary(db);
    const domainPacks = listDomainPacks(db);
    const agents = db.prepare('SELECT * FROM agent_connections ORDER BY last_seen_at DESC').all();

    res.json({
      activeWorkspace,
      workspaces,
      metaRlConfig: META_RL_CONFIG,
      nvidiaFastModels: NVIDIA_FAST_MODELS,
      openRouterFreeModels: OPENROUTER_FREE_MODELS,
      learnings,
      packages,
      signals,
      episodes,
      providers,
      settings,
      lintResults,
      microSkills,
      economics,
      domainPacks,
      agents,
    });
  });

  app.get('/api/workspaces', (_req, res) => {
    res.json({ workspaces: listWorkspaces(db) });
  });

  app.post('/api/workspaces', (req, res) => {
    const rawName = String(req.body?.workspaceId ?? '').trim();
    const cleaned = rawName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    if (cleaned.length < 2) {
      res.status(400).json({ error: 'Workspace name must contain at least 2 alphanumeric characters.' });
      return;
    }
    const pkg = ensureWorkspacePackage(db, cleaned, 'project');
    syncAllPackageMarkdown(db);
    res.json({ workspaceId: pkg.namespace, workspaces: listWorkspaces(db), packages: listPackages(db) });
  });

  // Custom & Starter Domain Packs
  app.get('/api/domains', (_req, res) => {
    res.json({ domainPacks: listDomainPacks(db) });
  });

  app.post('/api/domains', (req, res) => {
    try {
      const { slug, label, description, keywords, fileExtensions, conflictAxes, replace } = req.body ?? {};
      if (!slug || !label || String(slug).trim().length < 2 || String(label).trim().length < 2) {
        res.status(400).json({ error: 'slug and label (min 2 chars) are required.' });
        return;
      }
      const result = upsertDomainPack(db, {
        slug: String(slug),
        label: String(label),
        description: description !== undefined ? String(description) : undefined,
        keywords: Array.isArray(keywords) ? keywords.map(String) : [],
        fileExtensions: Array.isArray(fileExtensions) ? fileExtensions.map(String) : [],
        conflictAxes: Array.isArray(conflictAxes) ? conflictAxes : [],
        replace: Boolean(replace),
      });
      res.json({ ...result, domainPacks: listDomainPacks(db) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid domain pack payload.' });
    }
  });

  app.delete('/api/domains/:slug', (req, res) => {
    try {
      const result = deleteDomainPack(db, req.params.slug);
      res.json({ ...result, domainPacks: listDomainPacks(db) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to delete domain pack';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  // Bidirectional Agent Skill & Rules Bridge
  app.post('/api/skills/import', async (req, res) => {
    try {
      const { content, fileName, defaultCategory, scope, workspaceId, sourceAgent } = req.body ?? {};
      if (!content || typeof content !== 'string' || content.trim().length < 8) {
        res.status(400).json({ error: 'content string (min 8 chars) is required.' });
        return;
      }
      const result = await importRulesFromDocument(db, {
        content,
        fileName: fileName ? String(fileName) : null,
        defaultCategory: defaultCategory ? String(defaultCategory) : undefined,
        scope: (scope as TasteScope) || 'project',
        workspaceId: workspaceId ? String(workspaceId) : undefined,
        sourceAgent: sourceAgent ? String(sourceAgent) : 'Workbench Skill Bridge',
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to import rules document' });
    }
  });

  app.get('/api/skills/export', (req, res) => {
    const skillName = typeof req.query.skillName === 'string' ? req.query.skillName : 'tastecaliber-rules';
    const scope = (req.query.scope as TasteScope | 'all') || 'all';
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
    const maxTokens = req.query.maxTokens ? Number(req.query.maxTokens) : 1200;
    const bundle = compileAgentSkillBundle({
      skillName,
      scope,
      maxTokens: Number.isFinite(maxTokens) ? maxTokens : 1200,
      learnings: listLearnings(db, workspaceId ? { namespace: workspaceId } : undefined),
      microSkills: listMicroSkills(db),
      customDomains: listDomainPacks(db),
    });
    res.json({ bundle });
  });

  app.post('/api/skills/export', (req, res) => {
    const { skillName, scope, categories, workspaceId, maxTokens, writeToDisk } = req.body ?? {};
    const bundle = compileAgentSkillBundle({
      skillName: skillName ? String(skillName) : 'tastecaliber-rules',
      scope: (scope as TasteScope | 'all') || 'all',
      categories: Array.isArray(categories) ? categories.map(String) : undefined,
      maxTokens: typeof maxTokens === 'number' ? maxTokens : 1200,
      learnings: listLearnings(db, workspaceId ? { namespace: String(workspaceId) } : undefined),
      microSkills: listMicroSkills(db),
      customDomains: listDomainPacks(db),
    });
    const writtenPaths: string[] = [];
    if (writeToDisk === true) {
      const skillsBaseDir = path.resolve(process.cwd(), '.agents', 'skills');
      const targetDir = path.resolve(skillsBaseDir, bundle.skillName);
      if (!targetDir.startsWith(skillsBaseDir + path.sep)) {
        res.status(400).json({ error: 'Invalid skillName target path.' });
        return;
      }
      fs.mkdirSync(targetDir, { recursive: true });
      const targetFile = path.join(targetDir, 'SKILL.md');
      fs.writeFileSync(targetFile, bundle.skillMarkdown, 'utf8');
      writtenPaths.push(path.relative(process.cwd(), targetFile));
    }
    res.json({ bundle, writtenPaths });
  });

  // Deterministic Pre-Flight Patch / Snippet Compliance Verifier
  app.post('/api/verify-patch', (req, res) => {
    const { code, filePath, taskQuery, scope, workspaceId } = req.body ?? {};
    if (!code || typeof code !== 'string') {
      res.status(400).json({ error: 'code string is required.' });
      return;
    }
    const targetScope = (scope as TasteScope | 'all') || 'all';
    const report = verifyPatchAgainstTaste({
      code,
      filePath: filePath || null,
      taskQuery: taskQuery || undefined,
      learnings: listLearnings(db, {
        scope: targetScope,
        namespace: workspaceId ? String(workspaceId) : undefined,
      }),
      microSkills: listMicroSkills(db, { scope: targetScope }),
    });
    res.json(report);
  });

  // Economics & Micro-Skills (TokenEconomizer Phase 2)
  app.get('/api/economics', (_req, res) => {
    res.json(getEconomicsSummary(db));
  });

  app.get('/api/micro-skills', (req, res) => {
    const scope = (req.query.scope as TasteScope | 'all') || 'all';
    const status = (req.query.status as 'all' | 'verified' | 'candidate' | 'retired') || 'all';
    const category = (req.query.category as string) || 'all';
    res.json({ microSkills: listMicroSkills(db, { scope, status, category }) });
  });

  app.post('/api/micro-skills', (req, res) => {
    const { scope, category, triggerPattern, factText, estimatedTokensSaved } = req.body ?? {};
    if (!triggerPattern || !factText || String(triggerPattern).trim().length < 3 || String(factText).trim().length < 5) {
      res.status(400).json({ error: 'triggerPattern (min 3 chars) and factText (min 5 chars) are required.' });
      return;
    }
    const result = upsertOrCorroborateMicroSkill(db, {
      scope: (scope as TasteScope) || 'project',
      category: (category as MicroSkillCategory) || 'pattern',
      triggerPattern: String(triggerPattern),
      factText: String(factText),
      estimatedTokensSaved: typeof estimatedTokensSaved === 'number' ? estimatedTokensSaved : undefined,
    });
    res.json({ ...result, microSkills: listMicroSkills(db), economics: getEconomicsSummary(db) });
  });

  app.post('/api/micro-skills/:id/corroborate', (req, res) => {
    try {
      const microSkill = corroborateMicroSkillById(db, req.params.id);
      res.json({ microSkill, microSkills: listMicroSkills(db), economics: getEconomicsSummary(db) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Micro-skill not found' });
    }
  });

  app.delete('/api/micro-skills/:id', (req, res) => {
    try {
      const result = retireMicroSkill(db, req.params.id);
      res.json({ ...result, microSkills: listMicroSkills(db), economics: getEconomicsSummary(db) });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Micro-skill not found' });
    }
  });

  // Learnings CRUD & Meta-RL Feedback
  app.get('/api/learnings', (req, res) => {
    const scope = (req.query.scope as TasteScope | 'all') || 'all';
    const category = (req.query.category as string) || 'all';
    const status = (req.query.status as string) || 'all';
    const search = (req.query.search as string) || '';
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
    res.json({ learnings: listLearnings(db, { scope, category, status, search, namespace: workspaceId }) });
  });

  app.patch('/api/learnings/:id', (req, res) => {
    try {
      const { ruleText, rationale, category, tags } = req.body ?? {};
      const result = editLearning(db, req.params.id, {
        ruleText,
        rationale,
        category: category as TasteCategory | undefined,
        tags: Array.isArray(tags) ? tags.map(String) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Learning not found' });
    }
  });

  app.delete('/api/learnings/:id', (req, res) => {
    try {
      const hard = req.query.hard === 'true';
      const result = archiveOrDeleteLearning(db, req.params.id, hard);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Learning not found' });
    }
  });

  app.post('/api/learnings/:id/restore', (req, res) => {
    try {
      const result = restoreLearning(db, req.params.id);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Learning not found' });
    }
  });

  app.post('/api/learnings/:id/feedback', (req, res) => {
    try {
      const feedback = req.body?.feedback === 'reject' ? 'reject' : 'accept';
      const result = applyLearningFeedback(db, req.params.id, feedback);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Failed to apply feedback' });
    }
  });

  app.post('/api/learnings/:id/resolve', (req, res) => {
    try {
      const resolution = req.body?.resolution as 'keep_existing' | 'accept_new' | 'keep_both';
      if (!['keep_existing', 'accept_new', 'keep_both'].includes(resolution)) {
        res.status(400).json({ error: 'Invalid resolution option' });
        return;
      }
      const result = resolveLearningConflict(db, req.params.id, resolution);
      res.json(result);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Failed to resolve conflict' });
    }
  });

  // Signal Ingestion & Batch Bootstrap
  app.post('/api/signals', async (req, res) => {
    try {
      const { rawInput, diffBefore, diffAfter, filePath, category, tags, signalType, scope, workspaceId, sourceAgent } = req.body ?? {};
      if (!rawInput || typeof rawInput !== 'string' || rawInput.trim().length < 2) {
        res.status(400).json({ error: 'Please provide a descriptive coding preference or edit note (min 2 chars).' });
        return;
      }
      const trace = await processTasteSignal(db, {
        sourceAgent: sourceAgent || 'TasteCaliber Lab',
        signalType: (signalType as SignalType) || 'edit',
        scope: (scope as TasteScope) || 'project',
        workspaceId: workspaceId ? String(workspaceId) : undefined,
        filePath: filePath || null,
        category: category || null,
        tags: Array.isArray(tags) ? tags.map(String) : undefined,
        rawInput: rawInput.trim(),
        diffBefore: diffBefore || null,
        diffAfter: diffAfter || null,
      });
      res.json(trace);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Pipeline execution error' });
    }
  });

  app.post('/api/bootstrap', async (req, res) => {
    try {
      const { text, filePath, scope, workspaceId, sourceAgent } = req.body ?? {};
      if (!text || typeof text !== 'string' || text.trim().length < 10) {
        res.status(400).json({ error: 'Please paste at least 10 characters of coding guidelines or notes.' });
        return;
      }
      const result = await bootstrapTasteFromSnippets(db, {
        text,
        filePath,
        scope: (scope as TasteScope) || 'project',
        workspaceId: workspaceId ? String(workspaceId) : undefined,
        sourceAgent: sourceAgent || 'TasteCaliber Bootstrap',
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Bootstrap failed' });
    }
  });

  // Export Taste Profile JSON
  app.get('/api/export', (req, res) => {
    const workspaceId = typeof req.query.workspaceId === 'string' && req.query.workspaceId !== 'all' ? req.query.workspaceId.trim() : undefined;
    res.json({
      exportedAt: new Date().toISOString(),
      brand: 'TasteCaliber',
      workspaceId: workspaceId ?? 'all',
      learnings: listLearnings(db, workspaceId ? { namespace: workspaceId } : undefined).filter((l) => l.status !== 'archived'),
      packages: listPackages(db),
      settings: getSettings(db),
    });
  });

  // Packages Push / Pull & Lint
  app.get('/api/packages', (_req, res) => {
    res.json({ packages: listPackages(db), lintResults: lintAllPackages(db) });
  });

  app.post('/api/packages/sync', (req, res) => {
    const { action, fromScope, toScope, overwrite, workspaceId } = req.body ?? {};
    if (!['push', 'pull'].includes(action) || !fromScope || !toScope) {
      res.status(400).json({ error: 'action, fromScope, and toScope are required' });
      return;
    }
    const ws = typeof workspaceId === 'string' && workspaceId.trim() && workspaceId !== 'all' ? workspaceId.trim() : undefined;
    const result = pushOrPullPackages(db, action, fromScope, toScope, Boolean(overwrite), ws);
    res.json(result);
  });

  app.get('/api/lint', (_req, res) => {
    res.json({ lintResults: lintAllPackages(db) });
  });

  // Model Providers (Local Inference, NVIDIA NIM Fast Models, OpenRouter)
  app.get('/api/providers', (_req, res) => {
    res.json({
      providers: listProviders(db),
      nvidiaFastModels: NVIDIA_FAST_MODELS,
      openRouterFreeModels: OPENROUTER_FREE_MODELS,
    });
  });

  app.post('/api/providers', (req, res) => {
    const { name, kind, baseUrl, envVarName, modelId, role } = req.body ?? {};
    if (!name || !baseUrl || !modelId) {
      res.status(400).json({ error: 'Provider name, base URL, and model ID are required.' });
      return;
    }
    const validKinds: ProviderKind[] = ['local', 'nvidia', 'openrouter', 'custom'];
    const resolvedKind: ProviderKind = validKinds.includes(kind as ProviderKind) ? (kind as ProviderKind) : 'local';
    const validRoles: ProviderRole[] = ['input_extractor', 'output_writer', 'both', 'standby'];
    const resolvedRole: ProviderRole = validRoles.includes(role as ProviderRole) ? (role as ProviderRole) : 'standby';

    let safeBaseUrl: string;
    try {
      safeBaseUrl = validateProviderBaseUrl(String(baseUrl), resolvedKind);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider Base URL.' });
      return;
    }

    const id = `prov-${Date.now()}`;
    db.prepare(
      `INSERT INTO providers (id, name, kind, base_url, env_var_name, model_id, role, is_active, last_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'unknown')`,
    ).run(
      id,
      String(name).trim(),
      resolvedKind,
      safeBaseUrl,
      String(envVarName || '').trim(),
      String(modelId).trim(),
      resolvedRole,
    );
    res.json({ providers: listProviders(db), createdId: id });
  });

  app.patch('/api/providers/:id', (req, res) => {
    try {
      const providers = updateProviderSettings(db, req.params.id, req.body ?? {});
      res.json({ providers });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Provider update failed';
      res.status(msg.includes('not found') ? 404 : 400).json({ error: msg });
    }
  });

  app.put('/api/providers/:id/activate', (req, res) => {
    try {
      const role = (req.body?.role as ProviderRole) || 'both';
      const modelId = req.body?.modelId as string | undefined;
      const providers = activateProviderRole(db, req.params.id, role, modelId);
      res.json({ providers });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Provider not found' });
    }
  });

  app.post('/api/providers/:id/test', async (req, res) => {
    const result = await testProviderConnectivity(db, req.params.id);
    res.json({ ...result, providers: listProviders(db) });
  });

  app.delete('/api/providers/:id', (req, res) => {
    try {
      const result = deleteProvider(db, req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cannot delete provider' });
    }
  });

  // Settings
  app.put('/api/settings', (req, res) => {
    const updates = req.body as Record<string, unknown>;
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(updates)) {
      stmt.run(k, String(v));
    }
    res.json({ settings: getSettings(db) });
  });

  // Vite dev middleware vs static production serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`TasteCaliber MCP Server listening on http://${HOST}:${PORT} (MCP endpoint: /mcp)`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start TasteCaliber MCP Server:', err);
  process.exit(1);
});
