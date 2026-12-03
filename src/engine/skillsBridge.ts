import type {
  DomainPack,
  MicroSkill,
  ParsedRuleCandidate,
  SkillExportBundle,
  TasteLearning,
  TasteScope,
} from './types.ts';
import { estimateTokens } from './economics.ts';
import { extractTagsFromRule, normalizeCategorySlug } from './taste1.ts';

function stripYamlFrontmatter(raw: string): {
  frontmatter: Record<string, string>;
  body: string;
} {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith('---')) {
    return { frontmatter: {}, body: raw };
  }
  const endIdx = trimmed.indexOf('\n---', 3);
  if (endIdx === -1) {
    return { frontmatter: {}, body: raw };
  }
  const fmBlock = trimmed.slice(3, endIdx).trim();
  const body = trimmed.slice(endIdx + 4).trim();
  const frontmatter: Record<string, string> = {};
  for (const line of fmBlock.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      frontmatter[k] = v;
    }
  }
  return { frontmatter, body };
}

export function detectRuleDocumentFormat(
  raw: string,
  fileName?: string | null,
): ParsedRuleCandidate['sourceFormat'] {
  const lowerName = (fileName ?? '').toLowerCase();
  if (lowerName.includes('skill.md')) return 'skill-md';
  if (lowerName.includes('claude.md')) return 'claude-md';
  if (lowerName.includes('agents.md')) return 'agents-md';
  if (lowerName.includes('cursorrules') || lowerName.endsWith('.mdc')) return 'cursorrules';

  const { frontmatter } = stripYamlFrontmatter(raw);
  if (frontmatter.name && frontmatter.description) return 'skill-md';
  if (frontmatter.globs) return 'cursorrules';
  if (/claude/i.test(raw.slice(0, 240))) return 'claude-md';
  if (/agents?\.md/i.test(raw.slice(0, 240))) return 'agents-md';
  return 'plain';
}

/**
 * Parses AGENTS.md, CLAUDE.md, .cursorrules, .cursor/rules/*.mdc, or agentskills.io SKILL.md
 * into actionable TasteCaliber rule candidates & micro-skills.
 */
export function parseExternalSkillOrRulesDocument(input: {
  content: string;
  fileName?: string | null;
  defaultCategory?: string;
}): {
  format: ParsedRuleCandidate['sourceFormat'];
  frontmatter: Record<string, string>;
  candidates: ParsedRuleCandidate[];
} {
  const format = detectRuleDocumentFormat(input.content, input.fileName);
  const { frontmatter, body } = stripYamlFrontmatter(input.content);

  let currentHeadingCategory = input.defaultCategory?.trim()
    ? normalizeCategorySlug(input.defaultCategory)
    : undefined;

  if (!currentHeadingCategory && frontmatter.globs) {
    if (/\.(tsx|jsx)/i.test(frontmatter.globs)) currentHeadingCategory = 'react';
    else if (/\.(ts)/i.test(frontmatter.globs)) currentHeadingCategory = 'typescript';
    else if (/\.(py)/i.test(frontmatter.globs)) currentHeadingCategory = 'python';
    else if (/\.(md|mdx)/i.test(frontmatter.globs)) currentHeadingCategory = 'writing';
  }

  const extraTags = [
    ...(frontmatter.name ? [normalizeCategorySlug(frontmatter.name)] : []),
    ...(format !== 'plain' ? [format] : []),
  ];

  const candidates: ParsedRuleCandidate[] = [];
  const seen = new Set<string>();
  const lines = body.split(/\r?\n/);
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;

    // Track section heading hints
    if (/^#{1,3}\s+/.test(trimmed)) {
      const heading = trimmed.replace(/^#{1,3}\s+/, '').trim().toLowerCase();
      if (/test|spec|vitest|jest/.test(heading)) currentHeadingCategory = 'testing';
      else if (/security|auth|secret/.test(heading)) currentHeadingCategory = 'security';
      else if (/react|ui|component|frontend/.test(heading)) currentHeadingCategory = 'react';
      else if (/db|sql|database|sqlite|postgres/.test(heading)) currentHeadingCategory = 'database';
      else if (/python|fastapi|pytest/.test(heading)) currentHeadingCategory = 'python';
      else if (/devops|docker|deploy|ci/.test(heading)) currentHeadingCategory = 'devops';
      else if (/writing|docs|tone|style/.test(heading)) currentHeadingCategory = 'writing';
      else if (/workflow|git|pr|process/.test(heading)) currentHeadingCategory = 'workflow';
      else if (/api|server|http|mcp/.test(heading)) currentHeadingCategory = 'api';
      else if (/typescript|types/.test(heading)) currentHeadingCategory = 'typescript';
      continue;
    }

    const cleaned = trimmed
      .replace(/^[-*•]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/^\[[ xX]\]\s+/, '')
      .replace(/\*\*/g, '')
      .trim();

    if (cleaned.length < 14 || cleaned.length > 240) continue;
    // Skip table separators or pure links/metadata lines
    if (/^[|:-]+$/.test(cleaned) || /^https?:\/\//i.test(cleaned) || /^Rationale:/i.test(cleaned)) continue;

    const dedupeKey = cleaned.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const isOperationalCommand =
      /\b(run|command|npm|npx|pnpm|yarn|pytest|uv|docker|wrangler|sqlite|port\s+\d+)\b/i.test(cleaned) &&
      /`[^`]+`/.test(rawLine);

    if (isOperationalCommand) {
      candidates.push({
        rawText: cleaned,
        sourceFormat: format,
        preferredCategory: currentHeadingCategory,
        tags: Array.from(new Set([...extractTagsFromRule(cleaned, input.fileName, currentHeadingCategory), ...extraTags])),
        kind: 'micro-skill',
        triggerPattern: frontmatter.name
          ? `${frontmatter.name}: ${cleaned.slice(0, 48)}`
          : cleaned.slice(0, 56),
      });
    } else {
      candidates.push({
        rawText: cleaned,
        sourceFormat: format,
        preferredCategory: currentHeadingCategory,
        tags: Array.from(new Set([...extractTagsFromRule(cleaned, input.fileName, currentHeadingCategory), ...extraTags])),
        kind: 'rule',
      });
    }

    if (candidates.length >= 25) break;
  }

  return { format, frontmatter, candidates };
}

/**
 * Exports calibrated TasteCaliber preferences & verified micro-skills into the open
 * Agent Skills standard (`SKILL.md` per agentskills.io) plus a compact `AGENTS.md` block.
 */
export function compileAgentSkillBundle(params: {
  skillName?: string;
  scope?: TasteScope | 'all';
  categories?: string[];
  maxTokens?: number;
  learnings: TasteLearning[];
  microSkills: MicroSkill[];
  domainPacks?: DomainPack[];
  customDomains?: DomainPack[];
}): SkillExportBundle {
  const cleanName = normalizeCategorySlug(params.skillName || 'tastecaliber-workflow') || 'tastecaliber-workflow';
  const targetScope = params.scope ?? 'all';
  const catFilter =
    params.categories && params.categories.length > 0
      ? new Set(params.categories.map((c) => normalizeCategorySlug(c)))
      : null;

  const matchesCategory = (cat: string) => !catFilter || catFilter.has(normalizeCategorySlug(cat));

  const enforced = params.learnings
    .filter((l) => l.status === 'enforced' && (targetScope === 'all' || l.scope === targetScope) && matchesCategory(l.category))
    .sort((a, b) => (b.effectiveConfidence ?? b.confidence) - (a.effectiveConfidence ?? a.confidence))
    .slice(0, 18);

  const hints = params.learnings
    .filter((l) => l.status === 'hint' && (targetScope === 'all' || l.scope === targetScope) && matchesCategory(l.category))
    .sort((a, b) => (b.effectiveConfidence ?? b.confidence) - (a.effectiveConfidence ?? a.confidence))
    .slice(0, 8);

  const verifiedSkills = params.microSkills
    .filter((m) => m.status === 'verified' && (targetScope === 'all' || m.scope === targetScope) && matchesCategory(m.category))
    .sort((a, b) => b.corroborations - a.corroborations)
    .slice(0, 10);

  const packs = params.domainPacks ?? params.customDomains ?? [];
  const domains = Array.from(
    new Set([
      ...enforced.map((l) => l.category),
      ...packs.map((d) => d.slug),
    ]),
  )
    .slice(0, 8)
    .join(', ');

  const grouped = new Map<string, TasteLearning[]>();
  for (const r of enforced) {
    const arr = grouped.get(r.category) ?? [];
    arr.push(r);
    grouped.set(r.category, arr);
  }

  const ruleSections: string[] = [];
  for (const [cat, items] of grouped.entries()) {
    ruleSections.push(`### ${cat}`, ...items.map((l) => `- [${l.confidence.toFixed(2)}] ${l.ruleText}`), '');
  }

  const maxTokensBudget = Math.max(200, params.maxTokens ?? 1600);
  const skillLines: string[] = [
    '---',
    `name: ${cleanName}`,
    `description: Apply TasteCaliber calibrated preferences (${enforced.length} enforced rules, ${verifiedSkills.length} verified micro-skills across ${domains || 'general'}) and verify edits before writing. Use before coding or drafting tasks and whenever the user gives style or workflow feedback.`,
    'license: Apache-2.0',
    'metadata:',
    '  generator: tastecaliber-mcp',
    `  scope: ${targetScope}`,
    '---',
    '',
    `# ${cleanName} — TasteCaliber Active Policy`,
    '',
    '## Mandatory Agent Loop',
    '1. Before editing code or drafting prose, call `taste_get_context` with `filePath` and `taskQuery` (`responseFormat: "compact"`).',
    '2. Before writing final patches, call `taste_verify_patch` to catch enforced violations cleanly.',
    '3. Whenever the user corrects, rejects, or approves a style or workflow choice, call `taste_record_signal` so preferences stay calibrated.',
    '',
  ];

  let includedRuleCount = 0;
  if (enforced.length > 0) {
    skillLines.push('## Active Calibrated Rules', '');
    for (const [cat, items] of grouped.entries()) {
      const nextSection = [`### ${cat}`, ...items.map((l) => `- [${l.confidence.toFixed(2)}] ${l.ruleText}`), ''];
      if (estimateTokens([...skillLines, ...nextSection].join('\n')) <= maxTokensBudget) {
        skillLines.push(...nextSection);
        includedRuleCount += items.length;
      }
    }
  }

  if (hints.length > 0 && estimateTokens(skillLines.join('\n')) < maxTokensBudget - 80) {
    const hintLines = ['## Advisory Hints', ''];
    for (const h of hints) {
      const line = `- [${h.category}|${h.confidence.toFixed(2)}] ${h.ruleText}`;
      if (estimateTokens([...skillLines, ...hintLines, line].join('\n')) <= maxTokensBudget) {
        hintLines.push(line);
        includedRuleCount++;
      }
    }
    if (hintLines.length > 2) skillLines.push(...hintLines, '');
  }

  let includedSkillCount = 0;
  if (verifiedSkills.length > 0 && estimateTokens(skillLines.join('\n')) < maxTokensBudget - 60) {
    const msLines = ['## Verified Operational Micro-Skills', ''];
    for (const ms of verifiedSkills) {
      const line = `- **[${ms.category}] ${ms.triggerPattern}**: ${ms.factText}`;
      if (estimateTokens([...skillLines, ...msLines, line].join('\n')) <= maxTokensBudget) {
        msLines.push(line);
        includedSkillCount++;
      }
    }
    if (msLines.length > 2) skillLines.push(...msLines, '');
  }

  const skillMarkdown = skillLines.join('\n');
  const agentsSectionMarkdown = [
    '<!-- tastecaliber:start -->',
    '## TasteCaliber Calibrated Rules & Workflow',
    'Always fetch scoped preferences via `taste_get_context` before editing and validate patches with `taste_verify_patch`.',
    '',
    ...enforced.slice(0, 10).map((l) => `- **[${l.category}]** ${l.ruleText}`),
    ...(verifiedSkills.length > 0
      ? ['', '### Verified Repo Facts', ...verifiedSkills.slice(0, 6).map((ms) => `- **${ms.triggerPattern}**: ${ms.factText}`)]
      : []),
    '<!-- tastecaliber:end -->',
  ].join('\n');

  return {
    skillName: cleanName,
    skillMarkdown,
    agentsSectionMarkdown,
    targetPaths: [
      `.agents/skills/${cleanName}/SKILL.md`,
      `.claude/skills/${cleanName}/SKILL.md`,
      `.opencode/skills/${cleanName}/SKILL.md`,
      'AGENTS.md',
    ],
    ruleCount: includedRuleCount,
    enforcedCount: enforced.length,
    microSkillCount: includedSkillCount,
    estimatedTokens: estimateTokens(skillMarkdown),
  };
}
