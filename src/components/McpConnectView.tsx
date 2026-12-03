import { useState } from 'react';
import { Copy, Check, Terminal, Play, Bot, FileCode2, Upload, Download } from 'lucide-react';

type AgentClientId = 'opencode' | 'claude-code' | 'cursor' | 'windsurf' | 'cline' | 'zed';

const MCP_TOOLS = [
  {
    name: 'taste_get_context',
    description: 'Fetch token-budgeted, file-relevant rules & verified micro-skills',
    sampleArgs: {
      scope: 'all',
      filePath: 'server/db.ts',
      taskQuery: 'SQLite prepared query optimization',
      maxTokens: 800,
      compact: true,
      includeHints: true,
      includeMicroSkills: true,
      responseFormat: 'compact',
      agentName: 'Workbench Inspector',
    },
  },
  {
    name: 'taste_query_learnings',
    description: 'Search SQLite taste learnings by category or status',
    sampleArgs: { scope: 'project', status: 'enforced' },
  },
  {
    name: 'taste_record_signal',
    description: 'Ingest a coding preference or diff through the 4-step pipeline',
    sampleArgs: {
      signalType: 'edit',
      rawInput: 'Prefer explicit zod validation on all API request bodies',
      filePath: 'server.ts',
      scope: 'project',
      agentName: 'MCP Inspector',
    },
  },
  {
    name: 'taste_reinforce',
    description: 'Apply +1/-1 Meta-RL reward calibration to a rule',
    sampleArgs: { learningId: 'learn-1', feedback: 'accept' },
  },
  {
    name: 'taste_resolve_conflict',
    description: 'Resolve a flagged symbolic contradiction',
    sampleArgs: { conflictedLearningId: 'learn-conflict', resolution: 'keep_both' },
  },
  {
    name: 'taste_lint',
    description: 'Validate all compiled taste.md files',
    sampleArgs: {},
  },
  {
    name: 'taste_push_pull',
    description: 'Sync taste packages between project, global, and remote scopes',
    sampleArgs: { action: 'push', fromScope: 'project', toScope: 'global', overwrite: false },
  },
  {
    name: 'taste_list_providers',
    description: 'List local, NVIDIA NIM fast models, and OpenRouter providers',
    sampleArgs: {},
  },
  {
    name: 'taste_set_provider',
    description: 'Assign active Step 1 / Step 3 model provider or NVIDIA fast model',
    sampleArgs: {
      providerId: 'prov-nvidia-fast',
      role: 'input_extractor',
      modelId: 'meta/llama-3.1-8b-instruct',
    },
  },
  {
    name: 'taste_configure_settings',
    description: 'Pause or resume TasteCaliber project/user learning',
    sampleArgs: { tasteLearningProject: true },
  },
  {
    name: 'taste_bootstrap',
    description: 'Batch extract coding preferences from guidelines (/learn-taste)',
    sampleArgs: {
      text: '- Always validate Express inputs with zod\n- Prefer parameterized SQLite queries',
      scope: 'project',
      agentName: 'MCP Bootstrap',
    },
  },
  {
    name: 'taste_record_micro_skill',
    description: 'Store or corroborate an operational repository micro-skill',
    sampleArgs: {
      category: 'test',
      triggerPattern: 'running unit tests',
      factText: 'Run npx tsx --test src/engine/taste1.test.ts',
      scope: 'project',
      agentName: 'MCP Inspector',
    },
  },
  {
    name: 'taste_list_micro_skills',
    description: 'List verified and candidate repository micro-skills',
    sampleArgs: { scope: 'all', status: 'all' },
  },
  {
    name: 'taste_get_economics',
    description: 'Inspect tokens saved, compression ratio, loops prevented, and tool pruning tips',
    sampleArgs: {},
  },
  {
    name: 'taste_manage_learning',
    description: 'Edit, archive, or restore an existing taste learning by ID',
    sampleArgs: { learningId: 'lrn-ts-unknown', action: 'edit', rationale: 'Enforce strict MCP boundary typing' },
  },
  {
    name: 'taste_manage_micro_skill',
    description: 'Corroborate or retire a repository micro-skill by ID',
    sampleArgs: { microSkillId: 'ms-vite-hmr', action: 'corroborate' },
  },
  {
    name: 'taste_verify_patch',
    description: 'Pre-flight check code/diff against active enforced rules & micro-skills',
    sampleArgs: {
      code: 'export default function load(id: any) { return db.exec(`SELECT * FROM users WHERE id = ${id}`); }',
      filePath: 'server/db.ts',
      taskQuery: 'review database helper',
      agentName: 'Workbench Inspector',
    },
  },
  {
    name: 'taste_register_domain',
    description: 'Register or extend a custom category/domain pack for any workflow',
    sampleArgs: {
      slug: 'rust',
      label: 'Rust Systems',
      description: 'Rust ownership, clippy, cargo, and async tokio guidelines',
      keywords: ['cargo', 'clippy', 'tokio', 'unwrap', 'borrow'],
      fileExtensions: ['.rs', '.toml'],
      conflictAxes: [['unwrap', 'result propagation']],
    },
  },
  {
    name: 'taste_import_rules',
    description: 'Import preferences and commands from SKILL.md, AGENTS.md, CLAUDE.md, or .cursorrules',
    sampleArgs: {
      fileName: '.cursorrules',
      scope: 'project',
      content: '- Always validate Express API payloads with zod schemas\n- Run `npx tsx --test src/engine/taste1.test.ts` before committing',
    },
  },
  {
    name: 'taste_export_skill',
    description: 'Compile active preferences & micro-skills into agentskills.io SKILL.md + AGENTS.md',
    sampleArgs: {
      skillName: 'tastecaliber-rules',
      scope: 'all',
      maxTokens: 1200,
      writeToDisk: false,
    },
  },
];

export function McpConnectView({
  onSignalProcessed,
  activeWorkspace,
}: {
  onSignalProcessed: () => Promise<void>;
  activeWorkspace?: string;
}) {
  const [selectedAgent, setSelectedAgent] = useState<AgentClientId>('opencode');
  const [transportMode, setTransportMode] = useState<'http' | 'stdio'>('http');
  const [copied, setCopied] = useState(false);

  // Live MCP Inspector state
  const [selectedTool, setSelectedTool] = useState(MCP_TOOLS[0].name);
  const [rpcArgsJson, setRpcArgsJson] = useState(JSON.stringify(MCP_TOOLS[0].sampleArgs, null, 2));
  const [rpcResponse, setRpcResponse] = useState<string | null>(null);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [simulating, setSimulating] = useState(false);

  // Agent Skill Bridge state
  const [importFileName, setImportFileName] = useState('.cursorrules');
  const [importContent, setImportContent] = useState(
    '- Always validate Express request bodies with explicit zod schemas\n- Prefer parameterized SQLite prepared statements exclusively',
  );
  const [importingSkill, setImportingSkill] = useState(false);
  const [exportingSkill, setExportingSkill] = useState(false);
  const [writeSkillToDisk, setWriteSkillToDisk] = useState(false);
  const [bridgeResult, setBridgeResult] = useState<string | null>(null);
  const [bridgeNotice, setBridgeNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const httpUrl = `${origin}/mcp`;

  const getConfigSnippet = (): string => {
    if (selectedAgent === 'opencode') {
      if (transportMode === 'stdio') {
        return JSON.stringify(
          {
            $schema: 'https://opencode.ai/config.json',
            mcp: {
              tastecaliber: {
                type: 'local',
                command: ['npx', 'tsx', 'mcp-stdio.ts'],
                environment: { TASTE_DB_PATH: './data/taste.db' },
                enabled: true,
              },
            },
          },
          null,
          2,
        );
      }
      return JSON.stringify(
        {
          $schema: 'https://opencode.ai/config.json',
          mcp: {
            tastecaliber: {
              type: 'remote',
              url: httpUrl,
              enabled: true,
            },
          },
        },
        null,
        2,
      );
    }

    if (transportMode === 'stdio') {
      if (selectedAgent === 'zed') {
        return JSON.stringify(
          {
            context_servers: {
              tastecaliber: {
                command: { path: 'npx', args: ['tsx', 'mcp-stdio.ts'] },
              },
            },
          },
          null,
          2,
        );
      }
      return JSON.stringify(
        {
          mcpServers: {
            tastecaliber: {
              command: 'npx',
              args: ['tsx', 'mcp-stdio.ts'],
              env: { TASTE_DB_PATH: './data/taste.db' },
            },
          },
        },
        null,
        2,
      );
    }

    if (selectedAgent === 'claude-code') {
      return `claude mcp add --transport http tastecaliber ${httpUrl}`;
    }

    return JSON.stringify(
      {
        mcpServers: {
          tastecaliber: {
            type: 'http',
            url: httpUrl,
          },
        },
      },
      null,
      2,
    );
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(getConfigSnippet()).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleSelectTool = (toolName: string) => {
    setSelectedTool(toolName);
    const found = MCP_TOOLS.find((t) => t.name === toolName);
    if (found) {
      setRpcArgsJson(JSON.stringify(found.sampleArgs, null, 2));
    }
    setRpcError(null);
  };

  const executeMcpCall = async (method: 'tools/list' | 'tools/call') => {
    setRpcError(null);
    let parsedArgs: Record<string, unknown> = {};
    if (method === 'tools/call') {
      try {
        parsedArgs = JSON.parse(rpcArgsJson);
      } catch {
        setRpcError('Arguments must be valid JSON.');
        return;
      }
    }

    setRunning(true);
    try {
      const payload =
        method === 'tools/list'
          ? { jsonrpc: '2.0', id: Date.now(), method: 'tools/list', params: {} }
          : {
              jsonrpc: '2.0',
              id: Date.now(),
              method: 'tools/call',
              params: { name: selectedTool, arguments: parsedArgs },
            };

      const res = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(payload),
      });

      const text = await res.text();
      if (!res.ok) {
        setRpcError(`MCP endpoint returned HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
      }
      try {
        const parsed = JSON.parse(text) as {
          error?: { message?: string };
          result?: { isError?: boolean; content?: Array<{ text?: string }> };
        };
        setRpcResponse(JSON.stringify(parsed, null, 2));
        if (res.ok && parsed?.error?.message) {
          setRpcError(parsed.error.message);
        } else if (res.ok && parsed?.result?.isError) {
          const errText = parsed.result.content?.[0]?.text || 'MCP tool returned an error.';
          setRpcError(errText.slice(0, 220));
        }
      } catch {
        setRpcResponse(text);
      }

      if (res.ok && (selectedTool === 'taste_record_signal' || method === 'tools/call')) {
        await onSignalProcessed();
      }
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Failed to call /mcp endpoint');
    } finally {
      setRunning(false);
    }
  };

  const runOpenCodeSessionTest = async () => {
    setRpcError(null);
    setSimulating(true);
    const agentLabel =
      selectedAgent === 'opencode'
        ? 'OpenCode CLI'
        : selectedAgent === 'claude-code'
          ? 'Claude Code'
          : selectedAgent.charAt(0).toUpperCase() + selectedAgent.slice(1);
    const traceLog: Array<{ step: string; latencyMs: number; summary: unknown }> = [];

    const callRpc = async (method: string, params: Record<string, unknown>) => {
      const t0 = performance.now();
      const res = await fetch('/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
      });
      const raw = await res.text();
      let json: Record<string, any> = {};
      try {
        json = JSON.parse(raw) as Record<string, any>;
      } catch {
        throw new Error(`MCP endpoint returned non-JSON HTTP ${res.status}`);
      }
      if (!res.ok) {
        throw new Error(json?.error?.message || `MCP endpoint returned HTTP ${res.status}`);
      }
      return { json, latencyMs: Math.round(performance.now() - t0) };
    };

    try {
      const init = await callRpc('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: selectedAgent, version: '1.0.0' },
      });
      traceLog.push({
        step: `1. initialize (${agentLabel})`,
        latencyMs: init.latencyMs,
        summary: init.json?.result?.serverInfo ?? init.json,
      });

      const ctx = await callRpc('tools/call', {
        name: 'taste_get_context',
        arguments: { scope: 'all', includeHints: true, agentName: agentLabel },
      });
      traceLog.push({
        step: '2. taste_get_context',
        latencyMs: ctx.latencyMs,
        summary: ctx.json?.result?.content?.[0]?.text?.split('\n').slice(0, 6).join('\n'),
      });

      const rec = await callRpc('tools/call', {
        name: 'taste_record_signal',
        arguments: {
          signalType: 'edit',
          rawInput: 'Prefer named exports and strict TypeScript return types on exported helpers',
          filePath: 'src/utils/format.ts',
          diffBefore: 'export default function fmt(v: any) { return String(v); }',
          diffAfter: 'export function fmt(v: unknown): string { return String(v); }',
          scope: 'project',
          agentName: agentLabel,
        },
      });
      const recParsed = JSON.parse(rec.json?.result?.content?.[0]?.text || '{}');
      traceLog.push({
        step: '3. taste_record_signal',
        latencyMs: rec.latencyMs,
        summary: recParsed,
      });

      if (recParsed.learningId) {
        const reinf = await callRpc('tools/call', {
          name: 'taste_reinforce',
          arguments: { learningId: recParsed.learningId, feedback: 'accept' },
        });
        const reinfParsed = JSON.parse(reinf.json?.result?.content?.[0]?.text || '{}');
        traceLog.push({
          step: '4. taste_reinforce (+1 Meta-RL)',
          latencyMs: reinf.latencyMs,
          summary: {
            confidence: reinfParsed.learning?.confidence,
            status: reinfParsed.learning?.status,
            klPenalty: reinfParsed.episode?.klPenalty,
          },
        });
      }

      const lint = await callRpc('tools/call', { name: 'taste_lint', arguments: {} });
      traceLog.push({
        step: '5. taste_lint',
        latencyMs: lint.latencyMs,
        summary: JSON.parse(lint.json?.result?.content?.[0]?.text || '{}'),
      });

      setRpcResponse(JSON.stringify({ agent: agentLabel, steps: traceLog }, null, 2));
      await onSignalProcessed();
    } catch (err) {
      setRpcError(err instanceof Error ? err.message : 'Agent simulation failed');
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Agent Configuration Generator */}
      <section className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Connect Any Coding Agent</h2>
          <p className="mt-1 text-xs text-slate-600">
            TasteCaliber exposes both a Streamable HTTP endpoint (<span className="font-mono">/mcp</span>) and a local stdio runner (<span className="font-mono">mcp-stdio.ts</span>) backed by the same SQLite database.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Coding agent selector">
            {(
              [
                ['opencode', 'OpenCode'],
                ['claude-code', 'Claude Code'],
                ['cursor', 'Cursor'],
                ['windsurf', 'Windsurf'],
                ['cline', 'Cline'],
                ['zed', 'Zed'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSelectedAgent(id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  selectedAgent === id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Transport selector">
            <button
              type="button"
              onClick={() => setTransportMode('http')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                transportMode === 'http' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Streamable HTTP
            </button>
            <button
              type="button"
              onClick={() => setTransportMode('stdio')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                transportMode === 'stdio' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Local Stdio
            </button>
          </div>
        </div>

        <div className="relative">
          <div className="flex items-center justify-between px-4 py-2.5 bg-slate-900 text-slate-300 rounded-t-lg border-b border-slate-800 text-xs font-mono">
            <span className="inline-flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              {transportMode === 'http' ? httpUrl : 'npx tsx mcp-stdio.ts'}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="p-4 bg-slate-950 text-slate-100 rounded-b-lg text-xs font-mono overflow-x-auto leading-relaxed">
            {getConfigSnippet()}
          </pre>
        </div>

        <div className="pt-2 border-t border-slate-200 space-y-2">
          <h3 className="text-xs font-semibold text-slate-800">Exposed MCP Capabilities (20 Annotated Tools · 6 Resources · 2 Prompts)</h3>
          <ul className="space-y-1.5 text-xs text-slate-600">
            <li>
              <span className="font-mono text-slate-900">taste_get_context</span> &amp; <span className="font-mono text-slate-900">taste_verify_patch</span> · Token-true budgeted injection &amp; comment-safe line-level compliance checks
            </li>
            <li>
              <span className="font-mono text-slate-900">taste_record_signal</span> &amp; <span className="font-mono text-slate-900">taste_register_domain</span> · 4-step pipeline + loop guard + persistent custom domain conflict axes
            </li>
            <li>
              <span className="font-mono text-slate-900">taste_import_rules</span> &amp; <span className="font-mono text-slate-900">taste_export_skill</span> · Bidirectional <span className="font-mono">SKILL.md</span>, <span className="font-mono">AGENTS.md</span>, <span className="font-mono">CLAUDE.md</span> &amp; <span className="font-mono">.cursorrules</span> bridge
            </li>
            <li>
              <span className="font-mono text-slate-900">taste_list_providers</span> &amp; <span className="font-mono text-slate-900">taste://domains</span> · Switch NVIDIA NIM, OpenRouter, or local models &amp; query domain slices
            </li>
          </ul>
        </div>
      </section>

      {/* Live MCP JSON-RPC 2.0 Inspector */}
      <section className="xl:col-span-6 bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Live MCP JSON-RPC Inspector</h2>
            <p className="mt-1 text-xs text-slate-600">
              Invoke real Model Context Protocol calls directly against <span className="font-mono">POST /mcp</span>.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={running || simulating}
              onClick={runOpenCodeSessionTest}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Bot className="w-3.5 h-3.5" />
              {simulating ? 'Simulating...' : 'Run Agent E2E Session'}
            </button>
            <button
              type="button"
              disabled={running || simulating}
              onClick={() => executeMcpCall('tools/list')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 whitespace-nowrap cursor-pointer"
            >
              List Tools (tools/list)
            </button>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label htmlFor="mcp-tool-select" className="block text-xs font-medium text-slate-700 mb-1">
              MCP Tool Name
            </label>
            <select
              id="mcp-tool-select"
              value={selectedTool}
              onChange={(e) => handleSelectTool(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white"
            >
              {MCP_TOOLS.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} — {t.description}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="mcp-tool-args" className="block text-xs font-medium text-slate-700 mb-1">
              Tool Arguments (JSON)
            </label>
            <textarea
              id="mcp-tool-args"
              rows={5}
              value={rpcArgsJson}
              onChange={(e) => setRpcArgsJson(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
          </div>

          {rpcError && (
            <div role="alert" className="p-3 text-xs text-red-800 bg-red-50 border border-red-200 rounded-lg">
              {rpcError}
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="button"
              disabled={running}
              onClick={() => executeMcpCall('tools/call')}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {running ? 'Calling /mcp...' : 'Execute JSON-RPC'}
            </button>
          </div>
        </div>

        <div>
          <p className="text-xs font-semibold text-slate-700 mb-2">JSON-RPC 2.0 Response</p>
          <pre
            data-testid="mcp-rpc-response"
            className="p-4 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto max-h-72 leading-relaxed whitespace-pre-wrap"
          >
            {rpcResponse || '// Execute tools/list or tools/call to inspect live MCP server output'}
          </pre>
        </div>
      </section>

      {/* Bidirectional Agent Skill & Rule Bridge */}
      <section className="xl:col-span-12 bg-white border border-slate-200 rounded-lg p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 inline-flex items-center gap-2">
              <FileCode2 className="w-4 h-4 text-slate-700" />
              Agent Skill Bridge (SKILL.md · AGENTS.md · CLAUDE.md · .cursorrules)
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Import existing team rule files into TasteCaliber or compile your calibrated rules into an agentskills.io <span className="font-mono">SKILL.md</span> bundle.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={writeSkillToDisk}
                onChange={(e) => setWriteSkillToDisk(e.target.checked)}
                className="rounded border-slate-300"
              />
              Write <span className="font-mono">.agents/skills/</span> to disk
            </label>
            <button
              type="button"
              disabled={exportingSkill}
              onClick={async () => {
                setExportingSkill(true);
                setBridgeNotice(null);
                try {
                  const res = await fetch('/api/skills/export', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      skillName: 'tastecaliber-rules',
                      scope: 'all',
                      workspaceId: activeWorkspace && activeWorkspace !== 'all' ? activeWorkspace : undefined,
                      maxTokens: 1200,
                      writeToDisk: writeSkillToDisk,
                    }),
                  });
                  const json = (await res.json().catch(() => ({}))) as {
                    error?: string;
                    bundle?: { skillMarkdown?: string; ruleCount?: number; microSkillCount?: number; estimatedTokens?: number };
                    writtenPaths?: string[];
                  };
                  if (!res.ok) {
                    setBridgeNotice({ type: 'err', text: json.error || 'Skill export failed.' });
                  } else {
                    setBridgeResult(json.bundle?.skillMarkdown || '');
                    const diskInfo =
                      Array.isArray(json.writtenPaths) && json.writtenPaths.length > 0
                        ? ` · Written to ${json.writtenPaths.join(', ')}`
                        : '';
                    setBridgeNotice({
                      type: 'ok',
                      text: `Exported ${json.bundle?.ruleCount ?? 0} rule(s) & ${json.bundle?.microSkillCount ?? 0} micro-skill(s) (~${json.bundle?.estimatedTokens ?? 0} tokens)${diskInfo}.`,
                    });
                  }
                } catch {
                  setBridgeNotice({ type: 'err', text: 'Network error during skill export.' });
                } finally {
                  setExportingSkill(false);
                }
              }}
              className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {exportingSkill ? 'Exporting...' : 'Export SKILL.md'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="skill-import-filename" className="text-xs font-medium text-slate-700">
                Import Existing Rules Document
              </label>
              <input
                id="skill-import-filename"
                type="text"
                value={importFileName}
                onChange={(e) => setImportFileName(e.target.value)}
                placeholder=".cursorrules or AGENTS.md"
                className="px-2.5 py-1 text-xs font-mono border border-slate-200 rounded bg-white w-44"
              />
            </div>
            <textarea
              rows={6}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-slate-500">
                Extracts bullet preferences &amp; CLI command micro-skills.
              </span>
              <button
                type="button"
                disabled={importingSkill}
                onClick={async () => {
                  setImportingSkill(true);
                  setBridgeNotice(null);
                  try {
                    const res = await fetch('/api/skills/import', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        fileName: importFileName,
                        content: importContent,
                        scope: 'project',
                        workspaceId: activeWorkspace && activeWorkspace !== 'all' ? activeWorkspace : undefined,
                      }),
                    });
                    const json = (await res.json().catch(() => ({}))) as {
                      error?: string;
                      format?: string;
                      learnedCount?: number;
                      microSkillCount?: number;
                      skippedNoise?: number;
                    };
                    if (!res.ok) {
                      setBridgeNotice({ type: 'err', text: json.error || 'Import failed.' });
                    } else {
                      setBridgeNotice({
                        type: 'ok',
                        text: `Imported (${json.format}): ${json.learnedCount ?? 0} preference(s), ${json.microSkillCount ?? 0} micro-skill(s), ${json.skippedNoise ?? 0} skipped.`,
                      });
                      await onSignalProcessed();
                    }
                  } catch {
                    setBridgeNotice({ type: 'err', text: 'Network error while importing rules.' });
                  } finally {
                    setImportingSkill(false);
                  }
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-900 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {importingSkill ? 'Importing...' : 'Import Rules'}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-700">Compiled SKILL.md Preview</p>
            <pre className="p-4 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto h-44 leading-relaxed whitespace-pre-wrap">
              {bridgeResult || '// Click "Export SKILL.md" to compile an agentskills.io skill bundle'}
            </pre>
            {bridgeNotice && (
              <p
                role={bridgeNotice.type === 'err' ? 'alert' : 'status'}
                className={`text-xs border rounded px-3 py-1.5 ${
                  bridgeNotice.type === 'err'
                    ? 'text-red-800 bg-red-50 border-red-200'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}
              >
                {bridgeNotice.text}
              </p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
