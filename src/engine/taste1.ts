import { TASTE_CATEGORIES } from './types.ts';
import type {
  CategoryScore,
  DomainPack,
  ExtractedSignal,
  LearningStatus,
  LintFileResult,
  LintIssue,
  MicroSkill,
  PatchVerificationResult,
  PatchViolation,
  SignalType,
  Taste1Decision,
  TasteCategory,
  TasteLearning,
  TasteScope,
} from './types.ts';
import { findFirstCodeMatch, locateOffset, scanCodeStructure } from './codeScanner.ts';

export const META_RL_CONFIG = {
  betaNS: 0.18, // KL-divergence regularization against SFT baseline
  gammaNS: 0.08, // Pretrain retention weight
  enforcedThreshold: 0.72,
  hintThreshold: 0.4,
  noiseThreshold: 0.32,
  learningRate: 0.22,
} as const;

interface CategoryLexicon {
  category: TasteCategory;
  keywords: string[];
  structuralPatterns: RegExp[];
  fileExtensions?: string[];
}

const CATEGORY_LEXICONS: CategoryLexicon[] = [
  {
    category: 'typescript',
    keywords: [
      'typescript',
      'type',
      'interface',
      'zod',
      'unknown',
      'any',
      'enum',
      'generic',
      'strict',
      'readonly',
      'const',
      'as const',
      'inference',
      'import type',
    ],
    structuralPatterns: [/\binterface\s+\w+/, /\btype\s+\w+\s*=/, /:\s*(unknown|never|readonly)\b/, /\bas\s+const\b/],
  },
  {
    category: 'error-handling',
    keywords: [
      'try',
      'catch',
      'throw',
      'error',
      'result',
      'fallback',
      'guard',
      'early return',
      'finally',
      'reject',
      'exception',
      'status',
    ],
    structuralPatterns: [/\btry\s*\{/, /\bcatch\s*\(/, /if\s*\([^)]+\)\s*return\b/, /new\s+Error\(/],
  },
  {
    category: 'architecture',
    keywords: [
      'module',
      'decouple',
      'layer',
      'service',
      'pure',
      'dependency',
      'injection',
      'barrel',
      'monorepo',
      'separation',
      'helper',
      'domain',
      'named export',
      'default export',
    ],
    structuralPatterns: [/\bexport\s+(function|const|class)\b/, /\bexport\s+default\b/],
  },
  {
    category: 'react',
    keywords: [
      'react',
      'hook',
      'useeffect',
      'usestate',
      'usememo',
      'component',
      'jsx',
      'tsx',
      'props',
      'tailwind',
      'aria',
      'accessible',
      'state',
    ],
    structuralPatterns: [/\buse[A-Z]\w+\(/, /<[A-Z]\w+/, /\bclassName=/],
  },
  {
    category: 'database',
    keywords: [
      'sqlite',
      'sql',
      'query',
      'prepared',
      'transaction',
      'wal',
      'migration',
      'index',
      'schema',
      'foreign key',
      'parameterized',
      'database',
    ],
    structuralPatterns: [/\bSELECT\b/i, /\bINSERT\b/i, /\bCREATE\s+TABLE\b/i, /\.prepare\(/],
  },
  {
    category: 'cli',
    keywords: [
      'cli',
      'command',
      'flag',
      'stdio',
      'stdin',
      'stdout',
      'stderr',
      'exit',
      'argv',
      'terminal',
      'npx',
      'bin',
    ],
    structuralPatterns: [/process\.(argv|exit|stdout|stderr)/],
  },
  {
    category: 'testing',
    keywords: [
      'test',
      'assert',
      'node:test',
      'vitest',
      'unit',
      'fixture',
      'deterministic',
      'mock',
      'coverage',
      'spec',
    ],
    structuralPatterns: [/\bassert\./, /\btest\(/, /\bdescribe\(/, /\bit\(/],
  },
  {
    category: 'security',
    keywords: [
      'auth',
      'token',
      'secret',
      'env',
      'sanitize',
      'escape',
      'cors',
      'bearer',
      'hash',
      'validate',
      'injection',
      'xss',
    ],
    structuralPatterns: [/process\.env\./, /\bBearer\b/],
  },
  {
    category: 'api',
    keywords: [
      'express',
      'route',
      'endpoint',
      'json',
      'mcp',
      'rpc',
      'http',
      'rest',
      'fetch',
      'response',
      'request',
      'status',
      'async',
      'await',
    ],
    structuralPatterns: [/\bapp\.(get|post|put|delete)\(/, /\basync\s+/, /\bawait\s+/],
  },
  {
    category: 'formatting',
    keywords: [
      'semicolon',
      'quote',
      'single quote',
      'double quote',
      'indent',
      'tab',
      'space',
      'trailing comma',
      'naming',
      'camelcase',
      'kebab',
      'snake',
    ],
    structuralPatterns: [/;\s*$/m, /['"`]/],
  },
  {
    category: 'performance',
    keywords: [
      'cache',
      'memo',
      'batch',
      'stream',
      'index',
      'pool',
      'debounce',
      'throttle',
      'latency',
      'complexity',
    ],
    structuralPatterns: [/\bnew\s+Map\(/, /\bnew\s+Set\(/],
  },
  {
    category: 'python',
    keywords: [
      'python',
      'pytest',
      'pydantic',
      'fastapi',
      'django',
      'ruff',
      'mypy',
      'pyproject',
      'uv',
      'venv',
      'pip',
      'dataclass',
      'type hint',
    ],
    structuralPatterns: [/\bdef\s+\w+\(/, /\bfrom\s+\w+\s+import\b/, /\bpytest\b/],
    fileExtensions: ['.py', '.pyi'],
  },
  {
    category: 'devops',
    keywords: [
      'docker',
      'dockerfile',
      'kubernetes',
      'k8s',
      'terraform',
      'helm',
      'deploy',
      'container',
      'ci/cd',
      'github actions',
      'wrangler',
      'nginx',
      'healthcheck',
    ],
    structuralPatterns: [/\bFROM\s+\w+/, /\bRUN\s+/, /\bresource\s+"[\w-]+"/],
    fileExtensions: ['.tf', '.yml', '.yaml', 'dockerfile'],
  },
  {
    category: 'writing',
    keywords: [
      'markdown',
      'readme',
      'documentation',
      'docs',
      'summary',
      'bullet',
      'concise',
      'prose',
      'tone',
      'email',
      'heading',
      'changelog',
      'executive',
    ],
    structuralPatterns: [/^#{1,3}\s+/m],
    fileExtensions: ['.md', '.mdx', '.txt'],
  },
  {
    category: 'workflow',
    keywords: [
      'git',
      'commit',
      'branch',
      'pull request',
      'pr',
      'jira',
      'linear',
      'confirm',
      'autonomous',
      'checklist',
      'review',
      'triage',
    ],
    structuralPatterns: [],
  },
  {
    category: 'data',
    keywords: [
      'pandas',
      'dataframe',
      'parquet',
      'dbt',
      'warehouse',
      'bigquery',
      'snowflake',
      'etl',
      'analytics',
      'csv',
      'notebook',
    ],
    structuralPatterns: [/\bpd\.DataFrame\b/, /\bGROUP\s+BY\b/i],
    fileExtensions: ['.ipynb', '.csv', '.parquet'],
  },
];

// Symbolic antonym / contradiction pairs for deterministic conflict detection
interface ConflictAxis {
  axis: string;
  sideA: RegExp;
  sideB: RegExp;
}

const CONFLICT_AXES: ConflictAxis[] = [
  {
    axis: 'semicolons',
    sideA: /\b(use|require|enforce|keep|include|add)\b.*\bsemicolon/i,
    sideB: /\b(omit|no|avoid|remove|drop|never)\b.*\bsemicolon/i,
  },
  {
    axis: 'indentation',
    sideA: /\b(use|prefer)\b.*\btabs?\b/i,
    sideB: /\b(use|prefer)\b.*\bspaces?\b/i,
  },
  {
    axis: 'exports',
    sideA: /\b(prefer|use|enforce)\b.*\bnamed\s+exports?\b/i,
    sideB: /\b(prefer|use|enforce)\b.*\bdefault\s+exports?\b/i,
  },
  {
    axis: 'async-style',
    sideA: /\b(prefer|use|enforce)\b.*\basync\s*\/?\s*await\b/i,
    sideB: /\b(prefer|use)\b.*\b(\.then\(|promise\s+chains?|callbacks?)\b/i,
  },
  {
    axis: 'error-style',
    sideA: /\b(throw|use\s+exceptions|try\/catch)\b/i,
    sideB: /\b(never\s+throw|return\s+result\s+tuples?|avoid\s+try\/catch)\b/i,
  },
  {
    axis: 'quotes',
    sideA: /\b(single\s+quotes?)\b/i,
    sideB: /\b(double\s+quotes?)\b/i,
  },
  {
    axis: 'type-strictness',
    sideA: /\b(avoid|forbid|ban|no)\b.*\bany\b/i,
    sideB: /\b(allow|use)\b.*\bany\b/i,
  },
  {
    axis: 'null-handling',
    sideA: /\b(prefer|use)\b.*\bundefined\b/i,
    sideB: /\b(prefer|use)\b.*\bnull\b/i,
  },
  {
    axis: 'verbosity',
    sideA: /\b(concise|brief|terse|short|bullet\s+points?|bullet-first)\b/i,
    sideB: /\b(detailed|verbose|comprehensive|long-form|narrative\s+prose)\b/i,
  },
  {
    axis: 'autonomy',
    sideA: /\b(ask\s+(before|confirmation)|require\s+approval|confirm\s+before)\b/i,
    sideB: /\b(autonomous|without\s+asking|auto-run|never\s+ask\s+confirmation)\b/i,
  },
  {
    axis: 'output-format',
    sideA: /\b(structured\s+json|json\s+only|markdown\s+tables?)\b/i,
    sideB: /\b(plain\s+text|prose\s+only|avoid\s+tables)\b/i,
  },
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

export function normalizeCategorySlug(raw: string): string {
  const slug = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || 'general';
}

export function extractTagsFromRule(
  ruleText: string,
  filePath?: string | null,
  category?: string,
): string[] {
  const tags = new Set<string>();
  if (category) tags.add(normalizeCategorySlug(category));

  if (filePath) {
    const extMatch = filePath.toLowerCase().match(/\.([a-z0-9]+)$/);
    if (extMatch) tags.add(extMatch[1]);
  }

  const normalized = ruleText
    .toLowerCase()
    .replace(/[^a-z0-9-\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        ![
          'the',
          'and',
          'for',
          'with',
          'that',
          'this',
          'from',
          'into',
          'over',
          'instead',
          'always',
          'never',
          'prefer',
          'avoid',
          'use',
          'using',
          'keep',
          'make',
          'files',
          'code',
        ].includes(w),
    );

  for (const w of normalized.slice(0, 5)) {
    tags.add(w);
  }
  return Array.from(tags).slice(0, 7);
}

export function normalizeRuleKey(text: string): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 1 && !['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into'].includes(w))
    .slice(0, 6)
    .join('-');
  return cleaned || 'general-preference';
}

const SIMILARITY_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'instead',
  'across', 'code', 'files', 'use', 'prefer', 'always', 'keep', 'make', 'sure',
]);

const SYNONYM_STEMS: Record<string, string> = {
  pure: 'immutable',
  side: 'mutation',
  effects: 'mutation',
  mutating: 'mutation',
  mutate: 'mutation',
  immutable: 'immutable',
  const: 'immutable',
  brief: 'concise',
  terse: 'concise',
  short: 'concise',
  concise: 'concise',
  compact: 'concise',
  detailed: 'verbose',
  verbose: 'verbose',
  comprehensive: 'verbose',
  parameterized: 'prepared',
  prepared: 'prepared',
  interpolation: 'dynamic-sql',
  interpolate: 'dynamic-sql',
  try: 'exception',
  catch: 'exception',
  exceptions: 'exception',
  throw: 'exception',
  helpers: 'function',
  helper: 'function',
  functions: 'function',
  methods: 'function',
  utilities: 'function',
  utility: 'function',
  state: 'shared-state',
  confirm: 'approval',
  confirmation: 'approval',
  approve: 'approval',
  approval: 'approval',
  explicitly: 'explicit',
  explicit: 'explicit',
  typing: 'type',
  types: 'type',
  typed: 'type',
};

function tokenizeForSimilarity(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2 && !SIMILARITY_STOP_WORDS.has(w))
    .map((w) => SYNONYM_STEMS[w] ?? w);
  return new Set(words);
}

const SEMANTIC_DIM = 128;

function fnv1aHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic 128-dimensional L2-normalized signed random-projection semantic vector
 * combining stemmed tokens and character 3-grams. Zero external dependency (Node & Edge safe).
 */
export function computeSemanticVector(text: string): number[] {
  const vec = new Array<number>(SEMANTIC_DIM).fill(0);
  const stems = Array.from(tokenizeForSimilarity(text));
  if (stems.length === 0) return vec;

  for (const token of stems) {
    const h1 = fnv1aHash(token);
    const idx = h1 % SEMANTIC_DIM;
    const sign = (h1 & 1) === 0 ? 1 : -1;
    vec[idx] += sign * 2.0;

    if (token.length >= 4) {
      for (let i = 0; i <= token.length - 3; i++) {
        const gram = token.slice(i, i + 3);
        const hg = fnv1aHash(gram);
        vec[hg % SEMANTIC_DIM] += ((hg & 1) === 0 ? 1 : -1) * 0.65;
      }
    }
  }

  let normSq = 0;
  for (let i = 0; i < SEMANTIC_DIM; i++) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq);
  if (norm === 0) return vec;
  for (let i = 0; i < SEMANTIC_DIM; i++) {
    vec[i] = Math.round((vec[i] / norm) * 10000) / 10000;
  }
  return vec;
}

export function cosineSimilarity(vecA?: number[] | null, vecB?: number[] | null): number {
  if (!vecA || !vecB || vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return round4(clamp(dot / denom, -1, 1));
}

/**
 * Temporal forgetting-curve confidence adjustment (Mem0/Zep pattern).
 * Established rules with high evidence decay slowly; untouched weak hints drift down cleanly over months.
 */
export function computeEffectiveConfidence(
  learning: Pick<TasteLearning, 'confidence' | 'evidenceCount' | 'updatedAt' | 'status'>,
  nowMs = Date.now(),
): {
  effectiveConfidence: number;
  decayFactor: number;
  staleDays: number;
  isStale: boolean;
} {
  const updatedMs = Date.parse(learning.updatedAt);
  const staleDays = Number.isFinite(updatedMs) ? Math.max(0, (nowMs - updatedMs) / 86_400_000) : 0;
  const halfLifeDays = 45 + 15 * Math.min(8, Math.max(1, learning.evidenceCount));
  const decayFactor = round4(Math.exp((-Math.LN2 * staleDays) / halfLifeDays));
  const retentionFloor = learning.status === 'enforced' ? 0.78 : 0.65;
  const multiplier = retentionFloor + (1 - retentionFloor) * decayFactor;
  const effectiveConfidence = round4(clamp(learning.confidence * multiplier, 0.05, 0.99));
  return {
    effectiveConfidence,
    decayFactor,
    staleDays: Math.round(staleDays * 10) / 10,
    isStale: staleDays >= 60 && decayFactor < 0.72,
  };
}

/**
 * Computes hybrid semantic + Sorensen-Dice similarity [0, 1] between two rule statements
 * so paraphrases and synonymous phrasing merge cleanly without false positives.
 */
export function computeRuleSimilarity(
  ruleA: string,
  ruleB: string,
  embA?: number[] | null,
  embB?: number[] | null,
): number {
  const setA = tokenizeForSimilarity(ruleA);
  const setB = tokenizeForSimilarity(ruleB);
  let lexical = 0;
  if (setA.size > 0 && setB.size > 0) {
    let intersection = 0;
    for (const w of setA) {
      if (setB.has(w)) intersection++;
    }
    const denom = setA.size + setB.size;
    lexical = denom === 0 ? 0 : (2 * intersection) / denom;
  }

  const useProvidedEmbeddings = Boolean(
    embA && embB && embA.length > 0 && embB.length > 0 && embA.length === embB.length,
  );
  const vecA = useProvidedEmbeddings ? embA! : computeSemanticVector(ruleA);
  const vecB = useProvidedEmbeddings ? embB! : computeSemanticVector(ruleB);
  const semantic = Math.max(0, cosineSimilarity(vecA, vecB));
  const weightSemantic = useProvidedEmbeddings ? 0.68 : 0.55;
  return round4(weightSemantic * semantic + (1 - weightSemantic) * lexical);
}

export function findSimilarLearning(params: {
  candidateRule: string;
  ruleKey: string;
  category: TasteCategory;
  scope: TasteScope;
  existingLearnings: TasteLearning[];
  contradictsId: string | null;
  candidateEmbedding?: number[] | null;
}): TasteLearning | null {
  if (params.contradictsId) return null;
  const candidates = params.existingLearnings.filter(
    (l) => l.scope === params.scope && l.status !== 'archived',
  );

  // 1. Exact ruleKey match
  const exact = candidates.find((l) => l.ruleKey === params.ruleKey);
  if (exact) return exact;

  // 2. Hybrid semantic + lexical overlap (>= 0.52 same category, or >= 0.76 cross-category)
  let bestMatch: TasteLearning | null = null;
  let bestScore = 0;
  for (const l of candidates) {
    const sim = computeRuleSimilarity(
      params.candidateRule,
      l.ruleText,
      params.candidateEmbedding,
      l.embedding,
    );
    const threshold = l.category === params.category ? 0.52 : 0.76;
    if (sim >= threshold && sim > bestScore) {
      bestScore = sim;
      bestMatch = l;
    }
  }
  return bestMatch;
}

/**
 * Deterministic fallback signal extractor when no external LLM is connected (or offline mode).
 * Analyzes raw text + before/after diffs to produce structured Step 1 signals.
 */
export function deterministicExtractSignal(input: {
  rawInput: string;
  diffBefore?: string | null;
  diffAfter?: string | null;
  filePath?: string | null;
  signalType: SignalType;
}): ExtractedSignal {
  const started = Date.now();
  const raw = input.rawInput.trim();
  const before = (input.diffBefore ?? '').trim();
  const after = (input.diffAfter ?? '').trim();
  const filePath = input.filePath?.trim() || '';

  let candidateRule = raw;
  let rationale = `Observed ${input.signalType} signal${filePath ? ` in ${filePath}` : ''}.`;
  let diffSummary = 'No code diff attached.';

  if (before || after) {
    const changes: string[] = [];
    if (/\bvar\b/.test(before) && /\b(const|let)\b/.test(after)) {
      changes.push('Prefer immutable const/let bindings over var');
    }
    if (/\.then\s*\(/.test(before) && /\basync\b|\bawait\b/.test(after)) {
      changes.push('Prefer async/await over chained .then() callbacks');
    }
    if (!/\btry\s*\{/.test(before) && /\btry\s*\{/.test(after)) {
      changes.push('Wrap fallible async operations in explicit try/catch error handling');
    }
    if (/:\s*any\b/.test(before) && /:\s*(unknown|[A-Z]\w+)/.test(after)) {
      changes.push('Use explicit interfaces or unknown instead of any in TypeScript');
    }
    if (/\bexport\s+default\b/.test(before) && /\bexport\s+(const|function)\b/.test(after)) {
      changes.push('Prefer named exports over default exports for module clarity');
    }
    if (/\bconsole\.log\b/.test(before) && !/\bconsole\.log\b/.test(after)) {
      changes.push('Avoid leaving console.log statements in production code');
    }
    if (/`SELECT\s+.*\$\{/.test(before) && /\.prepare\(/.test(after)) {
      changes.push('Use parameterized prepared SQLite statements instead of string interpolation');
    }
    if (!/if\s*\([^)]+\)\s*return\b/.test(before) && /if\s*\([^)]+\)\s*return\b/.test(after)) {
      changes.push('Prefer early guard returns over deeply nested conditional blocks');
    }

    diffSummary = `${before.split('\n').length} line(s) replaced by ${after.split('\n').length} line(s)`;

    if (changes.length > 0 && (!raw || raw.length < 18)) {
      candidateRule = changes[0];
      rationale = `Extracted from diff transformation (${diffSummary}): ${changes.join('; ')}.`;
    } else if (!raw) {
      candidateRule = changes[0] || `Apply structural pattern observed in ${filePath || 'code edit'}`;
      rationale = `Derived directly from before/after code diff (${diffSummary}).`;
    } else {
      rationale = `${raw} (${diffSummary})`;
    }
  }

  return {
    candidateRule: candidateRule.slice(0, 220),
    rationale: rationale.slice(0, 320),
    ruleKey: normalizeRuleKey(candidateRule),
    diffSummary,
    extractorMode: 'deterministic',
    modelUsed: 'taste-structural-parser-v1',
    latencyMs: Math.max(1, Date.now() - started),
  };
}

/**
 * Step 2: Taste Meta Neuro-Symbolic Classifier
 * Does NOT generate text. Evaluates structured signals deterministically:
 *  - Neural intuition layer: lexical + structural pattern affinity across categories
 *  - Symbolic rule layer: fixed category enforcement, noise gating, contradiction detection
 */
export function classifyWithTaste1(params: {
  extracted: ExtractedSignal;
  signalType: SignalType;
  filePath?: string | null;
  diffBefore?: string | null;
  diffAfter?: string | null;
  existingLearnings: TasteLearning[];
  customDomains?: DomainPack[];
  preferredCategory?: string | null;
}): Taste1Decision {
  const { extracted, signalType, filePath, diffBefore, diffAfter, existingLearnings, customDomains, preferredCategory } = params;
  const corpus = [
    extracted.candidateRule,
    extracted.rationale,
    filePath ?? '',
    diffBefore ?? '',
    diffAfter ?? '',
  ]
    .join(' ')
    .toLowerCase();

  // 1. Neural Salience Scoring (detect noise vs actionable preference)
  const preferenceMarkers = [
    /\b(prefer|always|never|avoid|use|enforce|keep|require|must|should|omit|split|parameterized|explicit|strict|named|early|concise|structured|confirm)\b/i,
    /\b(instead of|rather than|over|without)\b/i,
  ];
  const noiseMarkers = [
    /^(hi|hello|hey|ok|thanks|thank you|looks good|lgtm|test|ping|what time|how are you)\W*$/i,
    /\b(weather|lunch|meeting|joke|unrelated)\b/i,
  ];

  let salience = 0.28;
  for (const rx of preferenceMarkers) {
    if (rx.test(extracted.candidateRule) || rx.test(extracted.rationale)) {
      salience += 0.24;
    }
  }
  if (diffBefore && diffAfter && diffBefore.trim() !== diffAfter.trim()) {
    salience += 0.22;
  }
  if (signalType === 'reject' || signalType === 'edit' || signalType === 'diff') {
    salience += 0.14;
  }
  if (extracted.candidateRule.trim().length >= 16) {
    salience += 0.08;
  }
  for (const rx of noiseMarkers) {
    if (rx.test(extracted.candidateRule.trim())) {
      salience -= 0.45;
    }
  }
  salience = round4(clamp(salience, 0.05, 0.96));

  // 2. Category Classification over Extensible Symbolic + Custom Domain Taxonomy
  const mergedLexicons: CategoryLexicon[] = [...CATEGORY_LEXICONS];
  for (const pack of customDomains ?? []) {
    const slug = normalizeCategorySlug(pack.slug);
    const existing = mergedLexicons.find((l) => l.category === slug);
    if (existing) {
      existing.keywords = Array.from(new Set([...existing.keywords, ...pack.keywords.map((k) => k.toLowerCase())]));
      existing.fileExtensions = Array.from(
        new Set([...(existing.fileExtensions ?? []), ...pack.fileExtensions.map((e) => e.toLowerCase())]),
      );
    } else {
      mergedLexicons.push({
        category: slug,
        keywords: pack.keywords.map((k) => k.toLowerCase()),
        structuralPatterns: [],
        fileExtensions: pack.fileExtensions.map((e) => e.toLowerCase()),
      });
    }
  }

  const rawScores: CategoryScore[] = mergedLexicons.map((lex) => {
    let score = 0.05;
    for (const kw of lex.keywords) {
      if (kw && corpus.includes(kw)) {
        score += kw.includes(' ') ? 0.26 : 0.18;
      }
    }
    for (const pat of lex.structuralPatterns) {
      if (pat.test(diffAfter ?? '') || pat.test(diffBefore ?? '') || pat.test(extracted.candidateRule)) {
        score += 0.22;
      }
    }
    if (filePath) {
      const fp = filePath.toLowerCase();
      if (lex.category === 'react' && /\.(tsx|jsx)$/i.test(fp)) score += 0.25;
      if (lex.category === 'typescript' && /\.(ts|tsx)$/i.test(fp)) score += 0.18;
      if (lex.category === 'testing' && /\.(test|spec)\./i.test(fp)) score += 0.32;
      if (lex.category === 'database' && /(db|sqlite|sql|schema|migration)/i.test(fp)) score += 0.28;
      if (lex.category === 'cli' && /(cli|bin|stdio|cmd)/i.test(fp)) score += 0.28;
      if (lex.category === 'api' && /(server|api|route|mcp)/i.test(fp)) score += 0.22;
      if (lex.fileExtensions?.some((ext) => ext && (fp.endsWith(ext) || fp.includes(ext)))) {
        score += 0.28;
      }
    }
    return { category: lex.category, score };
  });

  const totalScore = rawScores.reduce((acc, item) => acc + item.score, 0) || 1;
  const topCategories = rawScores
    .map((item) => ({
      category: item.category,
      score: round4(item.score / totalScore),
    }))
    .sort((a, b) => b.score - a.score || a.category.localeCompare(b.category))
    .slice(0, 4);

  const normalizedPreferred = preferredCategory?.trim() ? normalizeCategorySlug(preferredCategory) : null;
  const chosenCategory = normalizedPreferred || topCategories[0].category;
  const isPreference = salience >= META_RL_CONFIG.noiseThreshold && extracted.candidateRule.trim().length >= 8;

  // Polarity detection
  const polarity: 'prefer' | 'avoid' =
    /\b(avoid|never|do not|don't|ban|forbid|omit|no\s+\w+)\b/i.test(extracted.candidateRule) ||
    signalType === 'reject'
      ? 'avoid'
      : 'prefer';

  // 3. Symbolic Contradiction Detection
  let contradictsId: string | null = null;
  let contradictionReason: string | null = null;

  if (isPreference) {
    const activeCandidates = existingLearnings.filter(
      (l) => l.status !== 'archived' && (l.category === chosenCategory || l.scope === 'project'),
    );

    for (const existing of activeCandidates) {
      // Exact rule key conflict with opposite polarity
      if (existing.ruleKey === extracted.ruleKey && existing.ruleText.toLowerCase() !== extracted.candidateRule.toLowerCase()) {
        const existingAvoid = /\b(avoid|never|do not|omit|no)\b/i.test(existing.ruleText);
        const newAvoid = polarity === 'avoid';
        if (existingAvoid !== newAvoid) {
          contradictsId = existing.id;
          contradictionReason = `Opposite polarity on rule key "${existing.ruleKey}" against existing learning (${existing.confidence.toFixed(2)} confidence).`;
          break;
        }
      }

      // Axis-based symbolic contradiction check (strip "over X / instead of X" comparisons so "Prefer A over B" only asserts A)
      const stripComparison = (text: string) =>
        text.replace(/\b(over|instead\s+of|rather\s+than|versus|vs\.?)\b[^.;,]*/gi, '');
      const existingPrimary = stripComparison(existing.ruleText);
      const newPrimary = stripComparison(extracted.candidateRule);

      const dynamicAxes: ConflictAxis[] = [];
      for (const pack of customDomains ?? []) {
        for (const ca of pack.conflictAxes ?? []) {
          if (ca.sideA?.trim() && ca.sideB?.trim()) {
            const escA = ca.sideA.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const escB = ca.sideB.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            dynamicAxes.push({
              axis: `${pack.slug}:${ca.axis || 'custom'}`,
              sideA: new RegExp(escA, 'i'),
              sideB: new RegExp(escB, 'i'),
            });
          }
        }
      }

      for (const axis of [...CONFLICT_AXES, ...dynamicAxes]) {
        const exA = axis.sideA.test(existingPrimary);
        const exB = axis.sideB.test(existingPrimary);
        const nwA = axis.sideA.test(newPrimary);
        const nwB = axis.sideB.test(newPrimary);

        const existingA = exA && !exB;
        const existingB = exB && !exA;
        const newA = nwA && !nwB;
        const newB = nwB && !nwA;

        if ((existingA && newB) || (existingB && newA)) {
          contradictsId = existing.id;
          contradictionReason = `Symbolic conflict on "${axis.axis}" axis with "${existing.ruleText}".`;
          break;
        }
      }
      if (contradictsId) break;
    }
  }

  // Calibrated initial confidence
  const signalBase =
    signalType === 'accept'
      ? 0.62
      : signalType === 'edit' || signalType === 'diff'
        ? 0.68
        : signalType === 'reject'
          ? 0.58
          : 0.48;

  const initialConfidence = isPreference
    ? round4(clamp(signalBase * 0.6 + salience * 0.4 - (contradictsId ? 0.14 : 0), 0.15, 0.88))
    : round4(clamp(salience * 0.5, 0.05, 0.31));

  let recommendedStatus: LearningStatus = 'hint';
  if (!isPreference) {
    recommendedStatus = 'archived';
  } else if (contradictsId) {
    recommendedStatus = 'conflicted';
  } else if (initialConfidence >= META_RL_CONFIG.enforcedThreshold) {
    recommendedStatus = 'enforced';
  } else if (initialConfidence >= META_RL_CONFIG.hintThreshold) {
    recommendedStatus = 'hint';
  } else {
    recommendedStatus = 'archived';
  }

  return {
    isPreference,
    salienceScore: salience,
    category: chosenCategory,
    topCategories,
    ruleKey: extracted.ruleKey,
    polarity,
    initialConfidence,
    recommendedStatus,
    contradictsId,
    contradictionReason,
    symbolicChecks: {
      validCategory: /^[a-z0-9][a-z0-9-]{0,40}$/.test(chosenCategory) || TASTE_CATEGORIES.includes(chosenCategory as (typeof TASTE_CATEGORIES)[number]),
      hasActionableRule: extracted.candidateRule.trim().length >= 8,
      noConflictOverwrite: contradictsId === null,
    },
  };
}

/**
 * Meta-NeuroSymbolic RL Policy Update:
 * Objective(phi) = E[ RM_NS(x,y) - beta_NS * log(pi_phi(y|x) / pi_SFT(y|x)) ] + gamma_NS * E[ log pi_phi(x) ]
 */
export function updateMetaRL(params: {
  confidenceBefore: number;
  reward: number;
  evidenceCount: number;
  hasConflict: boolean;
}): {
  baselineProb: number;
  policyProb: number;
  klPenalty: number;
  objectiveScore: number;
  confidenceAfter: number;
  statusAfter: LearningStatus;
} {
  const { confidenceBefore, reward, evidenceCount, hasConflict } = params;
  const baselineProb = clamp(0.5 + (evidenceCount > 1 ? 0.08 : 0), 0.1, 0.9);
  const currentProb = clamp(confidenceBefore, 0.05, 0.99);

  // KL term: log(pi_phi / pi_SFT) weighted by beta_NS
  const logRatio = Math.log(currentProb / baselineProb);
  const klPenalty = round4(META_RL_CONFIG.betaNS * Math.abs(logRatio));

  // Pretrain retention term: gamma_NS * log(pi_phi)
  const retentionTerm = META_RL_CONFIG.gammaNS * Math.log(currentProb);

  // Effective objective score
  const objectiveScore = round4(reward - klPenalty + retentionTerm);

  // Dampened step size as evidence accumulates so established taste stabilizes
  const adaptiveLr = META_RL_CONFIG.learningRate / Math.sqrt(Math.max(1, evidenceCount));
  const rawDelta = adaptiveLr * (reward - META_RL_CONFIG.betaNS * logRatio);
  const confidenceAfter = round4(clamp(currentProb + rawDelta, 0.05, 0.99));
  const policyProb = confidenceAfter;

  let statusAfter: LearningStatus;
  if (hasConflict) {
    statusAfter = 'conflicted';
  } else if (confidenceAfter >= META_RL_CONFIG.enforcedThreshold) {
    statusAfter = 'enforced';
  } else if (confidenceAfter >= META_RL_CONFIG.hintThreshold) {
    statusAfter = 'hint';
  } else {
    statusAfter = 'archived';
  }

  return {
    baselineProb: round4(baselineProb),
    policyProb,
    klPenalty,
    objectiveScore,
    confidenceAfter,
    statusAfter,
  };
}

/**
 * Step 3: Compile learnings into standard .tastecaliber/taste/<category>/taste.md format
 */
export function compileTasteMarkdown(params: {
  title: string;
  scope: TasteScope;
  learnings: TasteLearning[];
}): string {
  const { title, scope, learnings } = params;
  const active = learnings
    .filter((l) => l.status !== 'archived')
    .sort((a, b) => b.confidence - a.confidence || a.category.localeCompare(b.category));

  const lines: string[] = [
    `# Taste Profile: ${title}`,
    ``,
    `> Scope: ${scope}`,
    `> Engine: Taste (Meta Neuro-Symbolic)`,
    `> Learnings: ${active.length}`,
    ``,
  ];

  const grouped = new Map<TasteCategory, TasteLearning[]>();
  for (const item of active) {
    const list = grouped.get(item.category) ?? [];
    list.push(item);
    grouped.set(item.category, list);
  }

  if (grouped.size === 0) {
    lines.push('## General', '', '_No active taste learnings recorded yet._', '');
    return lines.join('\n');
  }

  for (const [category, items] of grouped.entries()) {
    lines.push(`## ${category}`, '');
    for (const item of items) {
      const tag =
        item.status === 'enforced'
          ? 'enforced'
          : item.status === 'conflicted'
            ? 'conflicted'
            : 'hint';
      lines.push(
        `- [confidence: ${item.confidence.toFixed(2)}] [${tag}] ${item.ruleText}`,
      );
      if (item.rationale) {
        lines.push(`  - Rationale: ${item.rationale}`);
      }
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * `npx taste lint` equivalent: validates markdown hierarchy, headers, UTF-8, and [0, 1] confidence bounds.
 */
export function lintTasteMarkdown(file: string, content: string): LintFileResult {
  const issues: LintIssue[] = [];
  const lines = content.split(/\r?\n/);

  if (!content.trim()) {
    issues.push({
      file,
      line: 1,
      severity: 'error',
      message: 'Taste file is empty',
    });
  }

  const hasH1 = lines.some((l) => /^#\s+.+/.test(l));
  if (!hasH1) {
    issues.push({
      file,
      line: 1,
      severity: 'error',
      message: 'Missing required top-level # Taste Profile header',
    });
  }

  const hasScopeHeader = lines.some((l) => /^>\s*Scope:\s*(project|global|remote)/i.test(l));
  if (!hasScopeHeader) {
    issues.push({
      file,
      line: 2,
      severity: 'warning',
      message: 'Missing > Scope metadata header (project | global | remote)',
    });
  }

  let hasSectionH2 = false;
  lines.forEach((line, idx) => {
    const lineNum = idx + 1;
    if (/^##\s+(.+)/.test(line)) {
      hasSectionH2 = true;
      const cat = line.replace(/^##\s+/, '').trim().toLowerCase();
      if (cat !== 'general' && !/^[a-z0-9][a-z0-9-]{0,40}$/.test(cat)) {
        issues.push({
          file,
          line: lineNum,
          severity: 'warning',
          message: `Category heading "${cat}" should use lowercase slug format (a-z, 0-9, hyphens)`,
        });
      }
    }

    const confMatch = line.match(/\[confidence:\s*([^\]]+)\]/i);
    if (confMatch) {
      const val = Number(confMatch[1]);
      if (Number.isNaN(val) || val < 0 || val > 1) {
        issues.push({
          file,
          line: lineNum,
          severity: 'error',
          message: `Invalid confidence value "${confMatch[1]}" (must be between 0 and 1)`,
        });
      }
    } else if (/^-\s+/.test(line) && !/^\s+-\s+Rationale:/i.test(line)) {
      issues.push({
        file,
        line: lineNum,
        severity: 'warning',
        message: 'Learning bullet missing [confidence: 0.xx] calibration tag',
      });
    }

    if (line.includes('\uFFFD')) {
      issues.push({
        file,
        line: lineNum,
        severity: 'error',
        message: 'Invalid UTF-8 replacement character detected',
      });
    }
  });

  if (!hasSectionH2) {
    issues.push({
      file,
      line: lines.length,
      severity: 'error',
      message: 'Missing required ## category section header',
    });
  }

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;

  return {
    file,
    valid: errors === 0,
    errors,
    warnings,
    issues,
  };
}

function normalizeDiffForVerification(raw: string): string {
  const isUnifiedDiff =
    /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m.test(raw) ||
    (/^\+\+\+\s+/m.test(raw) && /^---\s+/m.test(raw));
  if (!isUnifiedDiff) return raw;

  return raw
    .split('\n')
    .map((line) => {
      if (
        line.startsWith('diff --git ') ||
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('@@ ')
      ) {
        return ' '.repeat(line.length);
      }
      if (line.startsWith('-')) {
        return ' '.repeat(line.length);
      }
      if (line.startsWith('+')) {
        return ` ${line.slice(1)}`;
      }
      return line;
    })
    .join('\n');
}

function extractAvoidedCodeTokens(ruleText: string): string[] {
  const found = new Set<string>();
  const genericWords = new Set([
    'using',
    'calling',
    'leaving',
    'writing',
    'default',
    'explicit',
    'implicit',
    'nested',
    'global',
    'local',
    'static',
    'dynamic',
    'mutable',
    'sync',
    'async',
    'production',
    'handlers',
    'functions',
    'methods',
    'classes',
    'values',
    'variables',
    'objects',
    'arrays',
    'strings',
    'numbers',
    'imports',
    'exports',
    'code',
    'files',
    'lines',
    'comments',
    'errors',
    'blocks',
    'statements',
    'queries',
    'tables',
    'routes',
    'tests',
    'types',
    'plain',
    'raw',
    'direct',
    'manual',
    'inline',
  ]);
  const knownCodeTokens = new Set([
    'eval',
    'exec',
    'var',
    'any',
    'innerhtml',
    'dangerouslysetinnerhtml',
    'unwrap',
    'expect',
    'print',
    'alert',
    'confirm',
    'prompt',
    'moment',
    'goto',
    'document.write',
  ]);

  const patterns = [
    /\b(?:avoid|never|forbid|ban|do not use|don't use|no)\s+(?:calling\s+|using\s+)?`?([A-Za-z_][A-Za-z0-9_.:$-]{1,}(?:\(\))?)`?/gi,
    /\b(?:prefer|use)\s+[^.;,\n]{2,60}?\s+(?:over|instead of|rather than)\s+(?:calling\s+|using\s+)?`?([A-Za-z_][A-Za-z0-9_.:$-]{1,}(?:\(\))?)`?/gi,
    /\breplace\s+`?([A-Za-z_][A-Za-z0-9_.:$-]{1,}(?:\(\))?)`?\s+with\b/gi,
  ];

  for (const rx of patterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(ruleText)) !== null) {
      const token = m[1]?.trim();
      if (!token) continue;
      const lower = token.replace(/\(\)$/, '').toLowerCase();
      if (genericWords.has(lower)) continue;
      const looksCodeLike =
        ruleText.includes(`\`${token}\``) ||
        token.endsWith('()') ||
        token.includes('.') ||
        token.includes('_') ||
        token.includes('$') ||
        /[a-z][A-Z]/.test(token) ||
        knownCodeTokens.has(lower);
      if (looksCodeLike) {
        found.add(token);
      }
    }
  }
  return Array.from(found);
}

/**
 * Deterministic comment- and string-safe pre-flight patch/snippet verifier for coding and daily-task agents.
 * Strips comments & plain strings with a 1:1 line-preserving scanner, handles unified diffs, computes
 * structural metrics, validates against active enforced & hint rules, and reports exact rule coverage.
 */
export function verifyPatchAgainstTaste(params: {
  code: string;
  filePath?: string | null;
  taskQuery?: string;
  learnings: TasteLearning[];
  microSkills?: MicroSkill[];
}): PatchVerificationResult {
  const rawSnippet = params.code ?? '';
  const snippet = normalizeDiffForVerification(rawSnippet);
  const scan = scanCodeStructure(snippet, params.filePath);
  const active = params.learnings.filter((l) => l.status === 'enforced' || l.status === 'hint');
  const violations: PatchViolation[] = [];
  const warnings: PatchViolation[] = [];
  const checkedRuleIds = new Set<string>();
  const advisoryRuleIds = new Set<string>();

  const fpLower = (params.filePath ?? '').toLowerCase();
  const isTsOrJs =
    /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(fpLower) ||
    (!fpLower && /\b(export|import|const|let|function|interface)\b/.test(scan.codeOnly));
  const isPython =
    /\.(py|pyi)$/.test(fpLower) ||
    (!fpLower && (/\bdef\s+\w+\s*\(/.test(scan.codeOnly) || /^\s*from\s+\S+\s+import\b/m.test(scan.codeOnly)));

  const pushFinding = (
    learning: TasteLearning,
    reason: string,
    loc?: { line: number; column: number; excerpt: string } | null,
  ) => {
    const entry: PatchViolation = {
      severity: learning.status === 'enforced' ? 'error' : 'warning',
      learningId: learning.id,
      category: learning.category,
      ruleText: learning.ruleText,
      confidence: learning.confidence,
      reason,
      ...(loc ? { line: loc.line, column: loc.column, excerpt: loc.excerpt } : {}),
    };
    if (entry.severity === 'error') violations.push(entry);
    else warnings.push(entry);
  };

  for (const rule of active) {
    const rt = rule.ruleText.toLowerCase();
    let handledMechanically = false;

    // 1. Explicit `any` check in TS (comment/string-safe)
    if (/\b(avoid|forbid|ban|no|never)\b.*\bany\b/.test(rt) || /\binstead of\s+`?any`?\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /(:\s*any\b|\bas\s+any\b|<any>)/);
      if (loc) {
        pushFinding(rule, 'Found explicit `any` type annotation or cast in submitted code.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 2. Parameterized SQLite / SQL check (inspects JS/TS template literals & Python f-strings)
    if (/\b(parameterized|prepared)\b.*\b(sql|sqlite|quer)/.test(rt)) {
      handledMechanically = true;
      const badSql = scan.templateLiterals.find((tpl) =>
        /\b(SELECT|INSERT|UPDATE|DELETE)\b[\s\S]*\$\{/i.test(tpl.text),
      );
      if (badSql) {
        pushFinding(
          rule,
          'Detected template-literal SQL string interpolation instead of parameterized prepared statement.',
          locateOffset(snippet, badSql.startOffset),
        );
        checkedRuleIds.add(rule.id);
        continue;
      }
      if (isPython) {
        const pySqlIdx = snippet.search(/\bexecute\s*\(\s*f["'][\s\S]*?(SELECT|INSERT|UPDATE|DELETE)\b/i);
        if (pySqlIdx !== -1) {
          pushFinding(
            rule,
            'Detected f-string SQL interpolation inside execute() instead of parameterized bindings.',
            locateOffset(snippet, pySqlIdx),
          );
          checkedRuleIds.add(rule.id);
          continue;
        }
      }
    }

    // 3. Default vs named export check
    if (/\bnamed\s+exports?\b/.test(rt) || /\b(avoid|no|never)\b.*\bdefault\s+exports?\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bexport\s+default\b/);
      if (loc) {
        pushFinding(rule, 'Detected `export default` where rule prefers named exports.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 4. async/await vs .then() check
    if (/\basync\s*\/?\s*await\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\.then\s*\(/);
      if (loc) {
        pushFinding(rule, 'Detected `.then()` promise chain where rule prefers async/await.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 5. No console.log / console.* / print() check
    if (/\b(avoid|never|no|remove)\b.*\bconsole\.log\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bconsole\.log\s*\(/);
      if (loc) {
        pushFinding(rule, 'Detected `console.log(...)` call violating production logging preference.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }
    if (isPython && /\b(avoid|never|no|remove)\b.*\bprint\s*(\(\))?\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bprint\s*\(/);
      if (loc) {
        pushFinding(rule, 'Detected `print(...)` call where structured logging is preferred.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 6. Accessible native controls vs clickable div
    if (/\bnative\s+button\b/.test(rt) || /\bclickable\s+div\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /<div[^>]*onClick=/i);
      if (loc) {
        pushFinding(rule, 'Detected clickable `<div onClick=...>` instead of native `<button>`.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 7. Semicolons omission OR enforcement (JS/TS only)
    if (/\b(omit|no|avoid|never)\b.*\bsemicolon/.test(rt)) {
      handledMechanically = true;
      if (isTsOrJs) {
        const loc = findFirstCodeMatch(scan, /;\s*$/m);
        if (loc) {
          pushFinding(rule, 'Detected trailing semicolons while rule prefers omitting semicolons.', loc);
          checkedRuleIds.add(rule.id);
          continue;
        }
      }
    } else if (/\b(always\s+use|require|enforce|include)\b.*\bsemicolon/.test(rt)) {
      handledMechanically = true;
      if (isTsOrJs) {
        const codeLinesArr = scan.codeOnly.split('\n');
        let lineOffset = 0;
        let missingSemiLoc: { line: number; column: number; excerpt: string } | null = null;
        for (const cl of codeLinesArr) {
          const trimmed = cl.trimEnd();
          if (
            trimmed.length > 0 &&
            /^(?:const|let|var|return|import|export\s+(?:const|let|type))\b/.test(trimmed.trimStart()) &&
            !/[;{},:(\[]$/.test(trimmed) &&
            !/=>$/.test(trimmed)
          ) {
            missingSemiLoc = locateOffset(snippet, lineOffset + trimmed.length);
            break;
          }
          lineOffset += cl.length + 1;
        }
        if (missingSemiLoc) {
          pushFinding(rule, 'Detected statement without trailing semicolon where rule requires semicolons.', missingSemiLoc);
          checkedRuleIds.add(rule.id);
          continue;
        }
      }
    }

    // 8. Avoid `var`
    if (/\b(avoid|never|no)\b.*\bvar\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bvar\s+\w+\s*=/);
      if (loc) {
        pushFinding(rule, 'Detected `var` declaration where `const`/`let` is preferred.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 9. Structural deep-nesting / early-guard check
    if (
      /\b(early\s+(?:guard|returns?)|guard\s+returns?|(?:avoid|no|prevent)\s+deep(?:ly)?\s+nest(?:ed|ing)|deep(?:ly)?\s+nest(?:ed|ing)|shallow\s+nesting)\b/.test(
        rt,
      )
    ) {
      handledMechanically = true;
      if (scan.maxBraceNesting >= 4) {
        pushFinding(
          rule,
          `Detected deep brace nesting (depth=${scan.maxBraceNesting}) where early guard returns are preferred.`,
        );
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 10. Dangerous DOM / dynamic eval sinks
    if (/\b(innerhtml|dangerouslysetinnerhtml|xss|raw\s+html)\b/.test(rt) && /\b(avoid|never|forbid|ban|no)\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /(\.innerHTML\s*=|dangerouslySetInnerHTML)/);
      if (loc) {
        pushFinding(rule, 'Detected unsafe raw HTML assignment violating DOM safety preference.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }
    if (/\b(eval|new function)\b/.test(rt) && /\b(avoid|never|forbid|ban|no)\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /(\beval\s*\(|\bnew\s+Function\s*\()/);
      if (loc) {
        pushFinding(rule, 'Detected dynamic `eval`/`new Function` execution.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 11. @ts-ignore / @ts-nocheck ban (inspected on normalized source before comment stripping)
    if (/@ts-ignore|@ts-nocheck/.test(rt) && /\b(avoid|never|forbid|ban|no)\b/.test(rt)) {
      handledMechanically = true;
      const idx = snippet.search(/@ts-(?:ignore|nocheck)\b/);
      if (idx !== -1) {
        pushFinding(rule, 'Detected `@ts-ignore` / `@ts-nocheck` suppression directive.', locateOffset(snippet, idx));
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 12. Explicit TypeScript return types on exported functions
    if (/\bexplicit\s+(?:typescript\s+)?return\s+types?\b/.test(rt) && isTsOrJs) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bexport\s+(?:async\s+)?function\s+\w+\s*\([^)]*\)\s*\{/);
      if (loc) {
        pushFinding(rule, 'Exported function appears to omit an explicit TypeScript return type annotation.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 13. Python bare except / wildcard import / mutable default arg
    if (isPython && /\bbare\s+except\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /^\s*except\s*:/m);
      if (loc) {
        pushFinding(rule, 'Detected bare `except:` clause; catch explicit exception types instead.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }
    if (isPython && /\b(wildcard\s+import|import\s+\*)\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /^\s*(?:from\s+\S+\s+)?import\s+\*/m);
      if (loc) {
        pushFinding(rule, 'Detected wildcard `import *`; use explicit named imports.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }
    if (isPython && /\bmutable\s+default\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\bdef\s+\w+\s*\([^)]*=\s*(?:\[\]|\{\})/);
      if (loc) {
        pushFinding(rule, 'Detected mutable default list/dict argument in Python function signature.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 14. Rust unwrap / expect avoidance
    if (/\b(unwrap|expect)\b/.test(rt) && /\b(avoid|never|forbid|ban|no)\b/.test(rt)) {
      handledMechanically = true;
      const loc = findFirstCodeMatch(scan, /\.(?:unwrap|expect)\s*\(/);
      if (loc) {
        pushFinding(rule, 'Detected `.unwrap()` / `.expect()` where explicit Result propagation is preferred.', loc);
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 15. Max line length rule (e.g. "Keep line length under 100 chars")
    const lineLenMatch = rt.match(/\b(?:max(?:imum)?\s+line\s+length|lines?\s+(?:under|below|max(?:imum)?|<=))\s*(\d{2,3})\b/);
    if (lineLenMatch?.[1]) {
      const limit = Number(lineLenMatch[1]);
      if (limit >= 60 && limit <= 200) {
        handledMechanically = true;
        const lines = snippet.split('\n');
        let offset = 0;
        for (const ln of lines) {
          if (ln.length > limit && !ln.includes('http://') && !ln.includes('https://')) {
            pushFinding(
              rule,
              `Line length (${ln.length}) exceeds rule limit (${limit} characters).`,
              locateOffset(snippet, offset + limit),
            );
            break;
          }
          offset += ln.length + 1;
        }
        checkedRuleIds.add(rule.id);
        continue;
      }
    }

    // 16. Generalized forbidden/replaced code tokens from arbitrary rules ("Avoid foo()", "Prefer X over bar")
    const avoidedTokens = extractAvoidedCodeTokens(rule.ruleText);
    if (avoidedTokens.length > 0) {
      handledMechanically = true;
      let matchedToken = false;
      for (const rawToken of avoidedTokens) {
        const cleanBase = rawToken.replace(/\(\)$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = rawToken.endsWith('()')
          ? new RegExp(`\\b${cleanBase}\\s*\\(`, 'i')
          : new RegExp(`\\b${cleanBase}\\b`, 'i');
        const loc = findFirstCodeMatch(scan, re);
        if (loc) {
          pushFinding(rule, `Detected avoided pattern \`${rawToken}\` matching rule "${rule.ruleText}".`, loc);
          matchedToken = true;
          break;
        }
      }
      checkedRuleIds.add(rule.id);
      if (matchedToken) continue;
    }

    if (handledMechanically) {
      checkedRuleIds.add(rule.id);
    } else {
      advisoryRuleIds.add(rule.id);
    }
  }

  const queryTerms = `${params.taskQuery ?? ''} ${params.filePath ?? ''} ${scan.codeOnly.slice(0, 300)}`
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const relevantMicroSkills = (params.microSkills ?? [])
    .filter((m) => m.status === 'verified')
    .map((m) => {
      const hay = `${m.category} ${m.triggerPattern} ${m.factText}`.toLowerCase();
      let hits = 0;
      for (const term of queryTerms) {
        if (hay.includes(term)) hits++;
      }
      if (fpLower && (fpLower.includes(m.category) || hay.includes(fpLower))) hits += 2;
      return { ms: m, hits };
    })
    .filter((x) => x.hits > 0)
    .sort((a, b) => b.hits - a.hits || b.ms.corroborations - a.ms.corroborations)
    .slice(0, 3)
    .map((x) => ({
      id: x.ms.id,
      category: x.ms.category,
      triggerPattern: x.ms.triggerPattern,
      factText: x.ms.factText,
    }));

  const compliant = violations.length === 0;
  const coverage = {
    automaticallyChecked: checkedRuleIds.size,
    advisoryOnly: advisoryRuleIds.size,
    checkedRuleIds: Array.from(checkedRuleIds),
    advisoryRuleIds: Array.from(advisoryRuleIds),
  };
  const summary = compliant
    ? `Compliant across ${active.length} active rules (${coverage.automaticallyChecked} mechanically checked, ${coverage.advisoryOnly} advisory; ${warnings.length} warning(s), ${scan.codeLines} code line(s) scanned).`
    : `Detected ${violations.length} enforced violation(s) and ${warnings.length} hint warning(s) (${coverage.automaticallyChecked}/${active.length} rules mechanically checked).`;

  return {
    compliant,
    checkedRulesCount: active.length,
    violations,
    warnings,
    coverage,
    scannedMetrics: {
      totalLines: scan.totalLines,
      codeLines: scan.codeLines,
      commentLines: scan.commentLines,
      maxBraceNesting: scan.maxBraceNesting,
    },
    relevantMicroSkills,
    summary,
  };
}
