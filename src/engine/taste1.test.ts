import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyWithTaste1,
  compileTasteMarkdown,
  computeEffectiveConfidence,
  computeRuleSimilarity,
  computeSemanticVector,
  cosineSimilarity,
  deterministicExtractSignal,
  findSimilarLearning,
  lintTasteMarkdown,
  updateMetaRL,
  verifyPatchAgainstTaste,
} from './taste1.ts';
import { scanCodeStructure } from './codeScanner.ts';
import {
  compileAgentSkillBundle,
  parseExternalSkillOrRulesDocument,
} from './skillsBridge.ts';
import type { DomainPack, TasteLearning } from './types.ts';

function makeLearning(overrides: Partial<TasteLearning> = {}): TasteLearning {
  return {
    id: 'l-1',
    packageId: 'pkg-project',
    scope: 'project',
    category: 'typescript',
    ruleKey: 'avoid-any-use-unknown',
    ruleText: 'Avoid any in TypeScript and prefer explicit interfaces or unknown',
    rationale: 'Preserves compile-time type safety',
    confidence: 0.82,
    status: 'enforced',
    rewardSum: 1.5,
    acceptCount: 2,
    rejectCount: 0,
    klDivergence: 0.04,
    evidenceCount: 2,
    conflictsWithId: null,
    createdAt: '2026-11-16T00:00:00Z',
    updatedAt: '2026-11-16T00:00:00Z',
    ...overrides,
  };
}

test('Taste classifier is strictly deterministic for identical inputs', () => {
  const extracted = deterministicExtractSignal({
    rawInput: 'Use parameterized prepared SQLite statements instead of string interpolation',
    diffBefore: 'db.exec(`SELECT * FROM users WHERE id = ${id}`)',
    diffAfter: 'db.prepare("SELECT * FROM users WHERE id = ?").get(id)',
    filePath: 'server/db.ts',
    signalType: 'edit',
  });

  const first = classifyWithTaste1({
    extracted,
    signalType: 'edit',
    filePath: 'server/db.ts',
    diffBefore: 'db.exec(`SELECT * FROM users WHERE id = ${id}`)',
    diffAfter: 'db.prepare("SELECT * FROM users WHERE id = ?").get(id)',
    existingLearnings: [],
  });

  const second = classifyWithTaste1({
    extracted,
    signalType: 'edit',
    filePath: 'server/db.ts',
    diffBefore: 'db.exec(`SELECT * FROM users WHERE id = ${id}`)',
    diffAfter: 'db.prepare("SELECT * FROM users WHERE id = ?").get(id)',
    existingLearnings: [],
  });

  assert.deepEqual(first, second);
  assert.equal(first.isPreference, true);
  assert.equal(first.category, 'database');
});

test('Taste classifier rejects conversational noise as non-preference', () => {
  const extracted = deterministicExtractSignal({
    rawInput: 'looks good',
    signalType: 'prompt',
  });

  const decision = classifyWithTaste1({
    extracted,
    signalType: 'prompt',
    existingLearnings: [],
  });

  assert.equal(decision.isPreference, false);
  assert.equal(decision.recommendedStatus, 'archived');
});

test('symbolic layer flags contradictions instead of overwriting existing preference', () => {
  const existing = makeLearning({
    id: 'l-semi',
    category: 'formatting',
    ruleKey: 'use-semicolons',
    ruleText: 'Always use semicolons at statement boundaries',
    confidence: 0.85,
  });

  const extracted = deterministicExtractSignal({
    rawInput: 'Omit semicolons across TypeScript files',
    signalType: 'edit',
    filePath: 'src/utils.ts',
  });

  const decision = classifyWithTaste1({
    extracted,
    signalType: 'edit',
    filePath: 'src/utils.ts',
    existingLearnings: [existing],
  });

  assert.equal(decision.contradictsId, 'l-semi');
  assert.equal(decision.recommendedStatus, 'conflicted');
  assert.equal(decision.symbolicChecks.noConflictOverwrite, false);
});

test('Meta-RL updater increases confidence on positive reward and bounds within [0.05, 0.99]', () => {
  const up = updateMetaRL({
    confidenceBefore: 0.65,
    reward: 1.0,
    evidenceCount: 1,
    hasConflict: false,
  });
  assert.ok(up.confidenceAfter > 0.65);
  assert.equal(up.statusAfter, 'enforced');

  const down = updateMetaRL({
    confidenceBefore: 0.65,
    reward: -1.0,
    evidenceCount: 1,
    hasConflict: false,
  });
  assert.ok(down.confidenceAfter < 0.65);
  assert.ok(down.confidenceAfter >= 0.05);
});

test('markdown compiler and linter produce valid taste.md and catch invalid confidence', () => {
  const md = compileTasteMarkdown({
    title: 'tastecaliber-core',
    scope: 'project',
    learnings: [makeLearning()],
  });
  const okLint = lintTasteMarkdown('taste.md', md);
  assert.equal(okLint.valid, true);
  assert.equal(okLint.errors, 0);

  const broken = `# Taste Profile: broken\n> Scope: project\n\n## typescript\n- [confidence: 1.45] [enforced] Bad confidence score\n`;
  const badLint = lintTasteMarkdown('broken/taste.md', broken);
  assert.equal(badLint.valid, false);
  assert.equal(badLint.errors, 1);
});

test('findSimilarLearning merges paraphrased rules in the same category and avoids duplicates', () => {
  const existing = makeLearning({
    id: 'lrn-sql-prep',
    category: 'database',
    ruleKey: 'parameterized-sqlite-prepared',
    ruleText: 'Always use parameterized prepared SQLite statements with WAL mode enabled',
  });

  const sim = computeRuleSimilarity(
    'Use parameterized prepared SQLite statements instead of string interpolation',
    existing.ruleText,
  );
  assert.ok(sim >= 0.58, `Expected similarity >= 0.58, got ${sim}`);

  const matched = findSimilarLearning({
    candidateRule: 'Use parameterized prepared SQLite statements',
    ruleKey: 'different-key-phrase',
    category: 'database',
    scope: 'project',
    existingLearnings: [existing],
    contradictsId: null,
  });
  assert.equal(matched?.id, 'lrn-sql-prep');

  const distinct = findSimilarLearning({
    candidateRule: 'Wrap multi-step database writes inside explicit SQLite transactions',
    ruleKey: 'wrap-multi-step-transactions',
    category: 'database',
    scope: 'project',
    existingLearnings: [existing],
    contradictsId: null,
  });
  assert.equal(distinct, null);
});

test('comparative "Prefer A over B" rules do not trigger false-positive conflicts on A', () => {
  const existing = makeLearning({
    id: 'lrn-arch-named',
    category: 'architecture',
    ruleKey: 'prefer-named-exports',
    ruleText: 'Prefer named exports over default exports for composable modules',
  });

  const extracted = deterministicExtractSignal({
    rawInput: 'Prefer named exports and strict TypeScript return types on exported helpers',
    signalType: 'edit',
    filePath: 'src/utils/format.ts',
  });

  const decision = classifyWithTaste1({
    extracted,
    signalType: 'edit',
    filePath: 'src/utils/format.ts',
    existingLearnings: [existing],
  });

  assert.equal(decision.contradictsId, null);
  assert.notEqual(decision.recommendedStatus, 'conflicted');
});

import {
  buildPrunedAllowlistConfig,
  detectFailureLoop,
  recommendUnusedTools,
  selectBudgetedLearnings,
} from './economics.ts';

test('selectBudgetedLearnings prioritizes file-relevant rules and respects maxTokens budget', () => {
  const dbRule = makeLearning({
    id: 'lrn-db',
    category: 'database',
    ruleText: 'Use parameterized SQLite statements with WAL mode enabled across all database handlers and migrations',
    confidence: 0.9,
  });
  const reactRule = makeLearning({
    id: 'lrn-react',
    category: 'react',
    ruleText: 'Use native button and label elements instead of clickable div elements in JSX views and forms',
    confidence: 0.88,
  });
  const apiRule = makeLearning({
    id: 'lrn-api',
    category: 'api',
    ruleText: 'Validate Express JSON request bodies with explicit zod schemas before database persistence calls',
    confidence: 0.85,
  });
  const fmtRule = makeLearning({
    id: 'lrn-fmt',
    category: 'formatting',
    ruleText: 'Use consistent single quotes and two-space indentation across TypeScript utility modules',
    confidence: 0.82,
  });
  const cliRule = makeLearning({
    id: 'lrn-cli',
    category: 'cli',
    ruleText: 'Return structured JSON exit codes and clean stdout logs from CLI transport wrappers',
    confidence: 0.79,
  });

  const budgeted = selectBudgetedLearnings({
    learnings: [reactRule, cliRule, fmtRule, apiRule, dbRule],
    filePath: 'server/db.ts',
    maxTokens: 120,
    compact: true,
  });

  assert.ok(budgeted.matchedCategories.includes('database'));
  assert.equal(budgeted.enforced[0].id, 'lrn-db');
  assert.ok(budgeted.injectedTokens <= 145);
  assert.ok(budgeted.omittedCount >= 1);
  assert.ok(budgeted.tokensSaved > 0);
});

test('detectFailureLoop triggers intervention on 3+ corrective/reject signals for same file', () => {
  const recent = [
    {
      filePath: 'server/db.ts',
      signalType: 'reject' as const,
      taste1Decision: { ruleKey: 'sqlite-wal' } as ReturnType<typeof classifyWithTaste1>,
    },
    {
      filePath: 'server/db.ts',
      signalType: 'edit' as const,
      taste1Decision: { ruleKey: 'sqlite-wal' } as ReturnType<typeof classifyWithTaste1>,
    },
  ];

  const guard = detectFailureLoop({
    filePath: 'server/db.ts',
    ruleKey: 'sqlite-wal',
    signalType: 'reject',
    recentSignals: recent,
  });

  assert.equal(guard.loopDetected, true);
  assert.equal(guard.repeatCount, 3);
  assert.ok(guard.interventionAdvice && guard.interventionAdvice.includes('Failure-loop guard'));
});

test('recommendUnusedTools flags zero-call MCP tools with token overhead estimate', () => {
  const recs = recommendUnusedTools(
    ['taste_get_context', 'taste_record_signal', 'taste_lint'],
    [
      { toolName: 'taste_get_context', callCount: 5, avgResponseTokens: 190, lastCalledAt: '2026-11-17T00:00:00Z' },
    ],
  );

  assert.equal(recs.length, 2);
  assert.equal(recs[0].toolName, 'taste_record_signal');
  assert.equal(recs[0].estimatedSchemaTokensSaved, 165);
});

test('selectBudgetedLearnings reserves slot for verified micro-skills under tight budgets', () => {
  const budgeted = selectBudgetedLearnings({
    learnings: [
      makeLearning({ id: 'l1', category: 'database', ruleText: 'Always use parameterized SQLite prepared statements across handlers' }),
      makeLearning({ id: 'l2', category: 'typescript', ruleText: 'Avoid explicit any and enforce strict return types on exported functions' }),
      makeLearning({ id: 'l3', category: 'api', ruleText: 'Validate JSON request payloads with zod schemas in API route handlers' }),
    ],
    microSkills: [
      {
        id: 'ms-1',
        scope: 'project',
        category: 'test',
        triggerPattern: 'running unit tests',
        factText: 'Run npx tsx --test src/engine/taste1.test.ts',
        corroborations: 3,
        status: 'verified',
        estimatedTokensSaved: 380,
        lastUsedAt: null,
        createdAt: '2026-11-17T00:00:00Z',
        updatedAt: '2026-11-17T00:00:00Z',
      },
    ],
    filePath: 'server/db.ts',
    maxTokens: 240,
    compact: true,
    includeMicroSkills: true,
  });

  assert.equal(budgeted.injectedMicroSkills.length, 1);
  assert.equal(budgeted.injectedMicroSkills[0].id, 'ms-1');
  assert.ok(budgeted.markdownText.includes('Verified Repo Micro-Skills'));
});

test('detectFailureLoop clears streak when a more recent accept signal exists on the same file', () => {
  const recent = [
    {
      filePath: 'server/db.ts',
      signalType: 'accept' as const,
      taste1Decision: { ruleKey: 'sqlite-wal' } as ReturnType<typeof classifyWithTaste1>,
    },
    {
      filePath: 'server/db.ts',
      signalType: 'reject' as const,
      taste1Decision: { ruleKey: 'sqlite-wal' } as ReturnType<typeof classifyWithTaste1>,
    },
    {
      filePath: 'server/db.ts',
      signalType: 'edit' as const,
      taste1Decision: { ruleKey: 'sqlite-wal' } as ReturnType<typeof classifyWithTaste1>,
    },
  ];

  const guard = detectFailureLoop({
    filePath: 'server/db.ts',
    ruleKey: 'sqlite-wal',
    signalType: 'reject',
    recentSignals: recent,
  });

  assert.equal(guard.loopDetected, false);
  assert.equal(guard.repeatCount, 1);
});

test('custom DomainPack and universal behavioral conflict axes work beyond TypeScript', () => {
  const rustPack = {
    id: 'dom-rust',
    slug: 'rust',
    label: 'Rust Systems',
    description: 'Rust conventions',
    keywords: ['cargo', 'clippy', 'unwrap'],
    fileExtensions: ['.rs'],
    isBuiltin: false,
    createdAt: '2026-11-17T00:00:00Z',
    updatedAt: '2026-11-17T00:00:00Z',
  };

  const ext = deterministicExtractSignal({
    rawInput: 'Avoid unwrap() in Rust handlers and prefer explicit Result error propagation',
    filePath: 'src/main.rs',
    signalType: 'edit',
  });
  const rustDecision = classifyWithTaste1({
    extracted: ext,
    signalType: 'edit',
    filePath: 'src/main.rs',
    existingLearnings: [],
    customDomains: [rustPack],
  });
  assert.equal(rustDecision.category, 'rust');
  assert.equal(rustDecision.symbolicChecks.validCategory, true);

  const existingConcise = makeLearning({
    id: 'lrn-writing-concise',
    category: 'writing',
    ruleKey: 'concise-bullet-points',
    ruleText: 'Always write concise bullet points for status summaries',
    status: 'enforced',
  });
  const verboseExt = deterministicExtractSignal({
    rawInput: 'Write detailed narrative prose summaries without bullets',
    filePath: 'docs/weekly.md',
    signalType: 'prompt',
  });
  const conflictDecision = classifyWithTaste1({
    extracted: verboseExt,
    signalType: 'prompt',
    filePath: 'docs/weekly.md',
    existingLearnings: [existingConcise],
  });
  assert.equal(conflictDecision.contradictsId, 'lrn-writing-concise');
  assert.equal(conflictDecision.recommendedStatus, 'conflicted');
});

test('selectBudgetedLearnings ranks verified micro-skills by taskQuery & filePath relevance', () => {
  const budgeted = selectBudgetedLearnings({
    learnings: [makeLearning()],
    microSkills: [
      {
        id: 'ms-db-high',
        scope: 'project',
        category: 'db',
        triggerPattern: 'running database migrations',
        factText: 'Apply WAL pragma before migration',
        corroborations: 8,
        status: 'verified',
        estimatedTokensSaved: 300,
        lastUsedAt: null,
        createdAt: '2026-11-17T00:00:00Z',
        updatedAt: '2026-11-17T00:00:00Z',
      },
      {
        id: 'ms-py-test',
        scope: 'project',
        category: 'python',
        triggerPattern: 'running pytest suite',
        factText: 'Run uv run pytest -q for fast Python verification',
        corroborations: 2,
        status: 'verified',
        estimatedTokensSaved: 320,
        lastUsedAt: null,
        createdAt: '2026-11-17T00:00:00Z',
        updatedAt: '2026-11-17T00:00:00Z',
      },
    ],
    filePath: 'tests/test_api.py',
    taskQuery: 'run pytest verification',
    maxTokens: 200,
    compact: true,
    includeMicroSkills: true,
  });

  assert.equal(budgeted.injectedMicroSkills[0].id, 'ms-py-test');
});

test('verifyPatchAgainstTaste detects enforced rule violations before writing edits', () => {
  const rules = [
    makeLearning({
      id: 'lrn-no-any',
      category: 'typescript',
      ruleText: 'Avoid explicit any in TypeScript; use unknown instead',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-named',
      category: 'architecture',
      ruleText: 'Prefer named exports over default exports',
      status: 'enforced',
    }),
  ];

  const badReport = verifyPatchAgainstTaste({
    code: 'export default function handler(input: any) { return input; }',
    filePath: 'server/handler.ts',
    learnings: rules,
  });

  assert.equal(badReport.compliant, false);
  assert.equal(badReport.violations.length, 2);

  const goodReport = verifyPatchAgainstTaste({
    code: 'export function handler(input: unknown) { return input; }',
    filePath: 'server/handler.ts',
    learnings: rules,
  });
  assert.equal(goodReport.compliant, true);
  assert.equal(goodReport.violations.length, 0);
});

test('buildPrunedAllowlistConfig formats disabled tools map for unused MCP tools', () => {
  const recs = recommendUnusedTools(['taste_get_context', 'taste_lint'], []);
  const snippet = buildPrunedAllowlistConfig(recs);
  assert.deepEqual(snippet, {
    tastecaliber_taste_get_context: false,
    tastecaliber_taste_lint: false,
  });
});

test('L4: structural codeScanner & verifyPatchAgainstTaste ignore comments/strings and report exact line/column + deep nesting', () => {
  const rules = [
    makeLearning({
      id: 'lrn-no-any',
      category: 'typescript',
      ruleText: 'Avoid explicit any in TypeScript',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-no-console',
      category: 'debugging',
      ruleText: 'Remove console.log statements before finalizing production code',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-early-return',
      category: 'architecture',
      ruleText: 'Prefer early returns over deep nested control flow',
      status: 'enforced',
    }),
  ];

  const cleanWithComments = [
    '// Do not write x: any or console.log("debug") in production code',
    '/* Block comment mentioning : any and export default and SELECT * FROM ${table} */',
    'export function cleanFn(input: unknown): string {',
    '  const doc = "example snippet: val: any; console.log(1);";',
    '  return String(input ?? doc);',
    '}',
  ].join('\n');

  const scannedClean = scanCodeStructure(cleanWithComments, 'src/clean.ts');
  assert.ok(!scannedClean.codeOnly.includes(': any'));
  assert.ok(!scannedClean.codeOnly.includes('console.log'));

  const cleanReport = verifyPatchAgainstTaste({
    code: cleanWithComments,
    filePath: 'src/clean.ts',
    learnings: rules,
  });
  assert.equal(cleanReport.compliant, true);
  assert.equal(cleanReport.violations.length, 0);

  const realViolationCode = [
    'export function processUser(payload: any) {',
    '  if (payload) {',
    '    if (payload.active) {',
    '      if (payload.verified) {',
    '        if (payload.role) {',
    '          console.log(payload);',
    '        }',
    '      }',
    '    }',
    '  }',
    '}',
  ].join('\n');

  const dirtyReport = verifyPatchAgainstTaste({
    code: realViolationCode,
    filePath: 'src/dirty.ts',
    learnings: rules,
  });
  assert.equal(dirtyReport.compliant, false);
  const anyV = dirtyReport.violations.find((v) => v.learningId === 'lrn-no-any');
  const logV = dirtyReport.violations.find((v) => v.learningId === 'lrn-no-console');
  const nestV = dirtyReport.violations.find((v) => v.learningId === 'lrn-early-return');
  assert.equal(anyV?.line, 1);
  assert.equal(logV?.line, 6);
  assert.ok(nestV && (dirtyReport.scannedMetrics?.maxBraceNesting ?? 0) >= 4);
});

test('L1: hybrid semantic vectors merge synonymous rules with different wording', () => {
  const vecA = computeSemanticVector('Keep helper functions pure');
  const vecB = computeSemanticVector('Avoid mutating shared state in helper functions');
  const sim = cosineSimilarity(vecA, vecB);
  assert.ok(sim > 0.25, `Expected positive semantic cosine similarity, got ${sim}`);

  const existing = makeLearning({
    id: 'lrn-pure-fns',
    category: 'architecture',
    ruleKey: 'keep-helper-functions-pure',
    ruleText: 'Keep helper functions pure and immutable without side effects',
    embedding: computeSemanticVector('architecture Keep helper functions pure and immutable without side effects'),
  });

  const candidateRule = 'Keep helper functions immutable without mutating shared state';
  const matched = findSimilarLearning({
    candidateRule,
    ruleKey: 'avoid-mutating-shared-state',
    category: 'architecture',
    scope: 'project',
    existingLearnings: [existing],
    contradictsId: null,
    candidateEmbedding: computeSemanticVector(`architecture ${candidateRule}`),
  });
  assert.equal(matched?.id, 'lrn-pure-fns');
});

test('L2: temporal confidence decay attenuates stale untouched hints without wiping reinforced rules', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  const staleHint = computeEffectiveConfidence(
    {
      confidence: 0.65,
      status: 'hint',
      evidenceCount: 1,
      updatedAt: '2026-07-01T00:00:00Z',
    },
    now.getTime(),
  );
  assert.ok(staleHint.decayFactor < 0.75);
  assert.ok(staleHint.effectiveConfidence < 0.55);

  const hardenedEnforced = computeEffectiveConfidence(
    {
      confidence: 0.9,
      status: 'enforced',
      evidenceCount: 8,
      updatedAt: '2026-07-01T00:00:00Z',
    },
    now.getTime(),
  );
  assert.ok(hardenedEnforced.effectiveConfidence > 0.75);
});

test('L3: custom DomainPack conflictAxes persist and flag domain-specific contradictions', () => {
  const pyPack: DomainPack = {
    id: 'dom-python',
    slug: 'python',
    label: 'Python & ML',
    description: 'Python conventions',
    keywords: ['python', 'pytest', 'uv', 'pip', 'unittest'],
    fileExtensions: ['.py'],
    conflictAxes: [
      { axis: 'pip vs uv', sideA: 'pip', sideB: 'uv' },
      { axis: 'unittest vs pytest', sideA: 'unittest', sideB: 'pytest' },
    ],
    isBuiltin: true,
    createdAt: '2026-11-17T00:00:00Z',
    updatedAt: '2026-11-17T00:00:00Z',
  };

  const existingUv = makeLearning({
    id: 'lrn-py-uv',
    category: 'python',
    ruleKey: 'use-uv-package-manager',
    ruleText: 'Always use uv for Python virtual environments and package installs',
    status: 'enforced',
  });

  const ext = deterministicExtractSignal({
    rawInput: 'Install all Python packages with standard pip and requirements.txt',
    filePath: 'pyproject.toml',
    signalType: 'prompt',
  });

  const decision = classifyWithTaste1({
    extracted: ext,
    signalType: 'prompt',
    filePath: 'app.py',
    existingLearnings: [existingUv],
    customDomains: [pyPack],
    preferredCategory: 'python',
  });

  assert.equal(decision.contradictsId, 'lrn-py-uv');
  assert.equal(decision.recommendedStatus, 'conflicted');
});

test('L6: bidirectional skillsBridge imports .cursorrules / SKILL.md and exports valid agentskills.io SKILL.md', () => {
  const sampleSkillDoc = `---
name: team-ts-standards
description: Team TypeScript standards
---
## TypeScript
- Always avoid explicit any and prefer unknown at API boundaries
- Run \`npx tsx --test src/engine/taste1.test.ts\` before finishing
`;
  const parsed = parseExternalSkillOrRulesDocument({
    content: sampleSkillDoc,
    fileName: 'SKILL.md',
  });
  assert.equal(parsed.format, 'skill-md');
  assert.ok(parsed.candidates.some((c) => c.kind === 'rule' && c.rawText.includes('unknown')));
  assert.ok(parsed.candidates.some((c) => c.kind === 'micro-skill' && c.rawText.includes('npx tsx --test')));

  const bundle = compileAgentSkillBundle({
    skillName: 'My Team Rules!',
    learnings: [makeLearning({ status: 'enforced', confidence: 0.91 })],
    microSkills: [
      {
        id: 'ms-1',
        scope: 'project',
        category: 'test',
        triggerPattern: 'running unit tests',
        factText: 'Run npx tsx --test src/engine/taste1.test.ts',
        corroborations: 3,
        status: 'verified',
        estimatedTokensSaved: 380,
        lastUsedAt: null,
        createdAt: '2026-11-17T00:00:00Z',
        updatedAt: '2026-11-17T00:00:00Z',
      },
    ],
  });

  assert.equal(bundle.skillName, 'my-team-rules');
  assert.ok(bundle.skillMarkdown.startsWith('---\nname: my-team-rules\n'));
  assert.ok(bundle.skillMarkdown.includes('## Active Calibrated Rules'));
  assert.ok(bundle.agentsSectionMarkdown.includes('## TasteCaliber Calibrated Rules'));
  assert.ok(bundle.targetPaths.includes('.agents/skills/my-team-rules/SKILL.md'));
});

test('regression: computeRuleSimilarity and findSimilarLearning fall back cleanly on mismatched embedding dimensions', () => {
  const neural1024 = new Array(1024).fill(0.05);
  const local128 = computeSemanticVector('Use parameterized prepared SQLite statements');
  const sim = computeRuleSimilarity(
    'Use parameterized prepared SQLite statements instead of raw string queries',
    'Always use parameterized prepared SQLite statements',
    local128,
    neural1024,
  );
  assert.ok(sim > 0.55, `Expected hybrid similarity fallback > 0.55 on mismatched dims, got ${sim}`);

  const existing = makeLearning({
    id: 'lrn-neural-stored',
    category: 'database',
    ruleKey: 'parameterized-sqlite-queries',
    ruleText: 'Always use parameterized prepared SQLite statements',
    embedding: neural1024,
  });

  const matched = findSimilarLearning({
    candidateRule: 'Use parameterized prepared SQLite statements',
    ruleKey: 'different-rule-key',
    category: 'database',
    scope: 'project',
    existingLearnings: [existing],
    contradictsId: null,
    candidateEmbedding: local128,
  });
  assert.equal(matched?.id, 'lrn-neural-stored');
});

test('regression: codeScanner preserves exact scanning across nested template ${fn({ a: 1 })} and regex literals with quotes', () => {
  const rules = [
    makeLearning({
      id: 'lrn-no-any',
      category: 'typescript',
      ruleText: 'Avoid explicit any in TypeScript',
      status: 'enforced',
    }),
  ];

  const trickyCode = [
    'const label = `value=${format({ nested: { ok: true } })}`;',
    'const rx = /https?:\\/\\/"\'[a-z]+/gi;',
    'const ignoredComment = "// x: any";',
    'export function badAfterTricky(val: any): string {',
    '  return label + rx.source + ignoredComment + String(val);',
    '}',
  ].join('\n');

  const scanned = scanCodeStructure(trickyCode, 'src/tricky.ts');
  assert.ok(scanned.codeOnly.includes('val: any'));
  assert.ok(!scanned.codeOnly.includes('// x: any'));

  const report = verifyPatchAgainstTaste({
    code: trickyCode,
    filePath: 'src/tricky.ts',
    learnings: rules,
  });
  assert.equal(report.compliant, false);
  assert.equal(report.violations.length, 1);
  assert.equal(report.violations[0].line, 4);
});

test('regression: selectBudgetedLearnings keeps relevance scoring working when stored embedding dim differs from taskQuery vector', () => {
  const neuralRule = makeLearning({
    id: 'lrn-sqlite-neural',
    category: 'database',
    ruleText: 'Use parameterized SQLite prepared statements across database queries',
    embedding: new Array(1024).fill(0.03),
    confidence: 0.9,
  });
  const unrelatedRule = makeLearning({
    id: 'lrn-ui-rule',
    category: 'react',
    ruleText: 'Prefer semantic button elements for interactive actions',
    embedding: new Array(1024).fill(0.03),
    confidence: 0.9,
  });

  const budgeted = selectBudgetedLearnings({
    learnings: [unrelatedRule, neuralRule],
    taskQuery: 'SQLite prepared statement query safety',
    maxTokens: 160,
    compact: true,
  });

  assert.equal(budgeted.enforced[0].id, 'lrn-sqlite-neural');
});

test('generalized patch verifier handles unified diffs without flagging removed lines and supports comparative + multi-language rules', () => {
  const rules = [
    makeLearning({
      id: 'lrn-no-any',
      category: 'typescript',
      ruleText: 'Avoid explicit any in TypeScript',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-moment',
      category: 'performance',
      ruleText: 'Prefer date-fns over moment() for date formatting',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-advisory',
      category: 'architecture',
      ruleText: 'Keep domain modules cleanly decoupled by feature boundary',
      status: 'enforced',
    }),
  ];

  const cleanUnifiedDiff = [
    '--- a/src/date.ts',
    '+++ b/src/date.ts',
    '@@ -1,3 +1,3 @@',
    '-export function fmt(x: any) {',
    '-  return moment(x).format();',
    '+export function fmt(x: Date): string {',
    '+  return formatIsoDate(x);',
    ' }',
  ].join('\n');

  const cleanReport = verifyPatchAgainstTaste({
    code: cleanUnifiedDiff,
    filePath: 'src/date.ts',
    learnings: rules,
  });
  assert.equal(cleanReport.compliant, true);
  assert.equal(cleanReport.violations.length, 0);
  assert.equal(cleanReport.coverage?.automaticallyChecked, 2);
  assert.equal(cleanReport.coverage?.advisoryOnly, 1);

  const dirtyUnifiedDiff = [
    '--- a/src/date.ts',
    '+++ b/src/date.ts',
    '@@ -1,2 +1,2 @@',
    '-export function fmt(x: Date) { return x.toISOString(); }',
    '+export function fmt(x: Date) { return moment(x).format(); }',
  ].join('\n');

  const dirtyReport = verifyPatchAgainstTaste({
    code: dirtyUnifiedDiff,
    filePath: 'src/date.ts',
    learnings: rules,
  });
  assert.equal(dirtyReport.compliant, false);
  assert.equal(dirtyReport.violations[0].learningId, 'lrn-moment');
  assert.equal(dirtyReport.violations[0].line, 5);
});

test('generalized patch verifier catches Python, Rust, DOM/eval, @ts-ignore, and max line length rules', () => {
  const pyRules = [
    makeLearning({
      id: 'lrn-py-except',
      category: 'python',
      ruleText: 'Avoid bare except clauses in Python error handling',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-py-mutable',
      category: 'python',
      ruleText: 'Avoid mutable default arguments in Python functions',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-py-print',
      category: 'python',
      ruleText: 'Avoid print() in production Python handlers',
      status: 'enforced',
    }),
  ];

  const pyBad = [
    'def collect(items=[]):',
    '    try:',
    '        print(items)',
    '    except:',
    '        pass',
  ].join('\n');

  const pyReport = verifyPatchAgainstTaste({
    code: pyBad,
    filePath: 'app/worker.py',
    learnings: pyRules,
  });
  assert.equal(pyReport.compliant, false);
  assert.equal(pyReport.violations.length, 3);

  const rustAndTsRules = [
    makeLearning({
      id: 'lrn-rust-unwrap',
      category: 'rust',
      ruleText: 'Avoid unwrap() in Rust handlers and propagate Result errors',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-ts-ignore',
      category: 'typescript',
      ruleText: 'Forbid @ts-ignore suppression comments',
      status: 'enforced',
    }),
    makeLearning({
      id: 'lrn-dom-xss',
      category: 'security',
      ruleText: 'Never use innerHTML for dynamic user strings',
      status: 'enforced',
    }),
  ];

  const rustRes = verifyPatchAgainstTaste({
    code: 'fn read() { let v = parse().unwrap(); }',
    filePath: 'src/main.rs',
    learnings: [rustAndTsRules[0]],
  });
  assert.equal(rustRes.compliant, false);

  const tsDomRes = verifyPatchAgainstTaste({
    code: '// @ts-ignore\nel.innerHTML = userInput;',
    filePath: 'src/render.ts',
    learnings: [rustAndTsRules[1], rustAndTsRules[2]],
  });
  assert.equal(tsDomRes.compliant, false);
  assert.equal(tsDomRes.violations.length, 2);
});

