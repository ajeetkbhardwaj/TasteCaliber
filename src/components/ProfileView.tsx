import { useState, type FormEvent } from 'react';
import {
  ThumbsUp,
  ThumbsDown,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Search,
  Pencil,
  Archive,
  Sparkles,
  Plus,
  Trash2,
  Layers,
} from 'lucide-react';
import {
  DomainPack,
  LintFileResult,
  TASTE_CATEGORIES,
  TasteCategory,
  TasteLearning,
  TastePackage,
  TasteScope,
} from '../engine/types';

interface ProfileViewProps {
  learnings: TasteLearning[];
  packages: TastePackage[];
  lintResults: LintFileResult[];
  domainPacks?: DomainPack[];
  activeWorkspace?: string;
  onFeedback: (learningId: string, feedback: 'accept' | 'reject') => Promise<void>;
  onResolveConflict: (
    learningId: string,
    resolution: 'keep_existing' | 'accept_new' | 'keep_both',
  ) => Promise<void>;
  onSyncPackages: (action: 'push' | 'pull', fromScope: TasteScope, toScope: TasteScope) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export function ProfileView({
  learnings,
  packages,
  lintResults,
  domainPacks,
  activeWorkspace,
  onFeedback,
  onResolveConflict,
  onSyncPackages,
  onRefresh,
}: ProfileViewProps) {
  const [scopeFilter, setScopeFilter] = useState<'all' | TasteScope>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enforced' | 'hint' | 'conflicted' | 'archived'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [selectedPkgScope, setSelectedPkgScope] = useState<TasteScope>('project');

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRuleText, setEditRuleText] = useState('');
  const [editRationale, setEditRationale] = useState('');
  const [editCategory, setEditCategory] = useState<TasteCategory>('typescript');

  // Bootstrap (/learn-taste) state
  const [showBootstrap, setShowBootstrap] = useState(false);
  const [bootstrapText, setBootstrapText] = useState('');
  const [bootstrapScope, setBootstrapScope] = useState<TasteScope>('project');
  const [bootstrapping, setBootstrapping] = useState(false);
  const [bootstrapNotice, setBootstrapNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Domain Pack editor state
  const [showDomainForm, setShowDomainForm] = useState(false);
  const [editingDomainSlug, setEditingDomainSlug] = useState<string | null>(null);
  const [domSlug, setDomSlug] = useState('');
  const [domLabel, setDomLabel] = useState('');
  const [domDesc, setDomDesc] = useState('');
  const [domKeywords, setDomKeywords] = useState('');
  const [domExtensions, setDomExtensions] = useState('');
  const [domAxesText, setDomAxesText] = useState('');
  const [savingDomain, setSavingDomain] = useState(false);
  const [domainNotice, setDomainNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const availableCategories = Array.from(
    new Set<string>([
      ...TASTE_CATEGORIES,
      ...(domainPacks ?? []).map((d) => d.slug),
      ...learnings.map((l) => l.category),
    ]),
  ).sort();

  const filtered = learnings.filter((l) => {
    if (statusFilter === 'all' && l.status === 'archived') return false;
    if (scopeFilter !== 'all' && l.scope !== scopeFilter) return false;
    if (statusFilter !== 'all' && l.status !== statusFilter) return false;
    if (categoryFilter !== 'all' && l.category !== categoryFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return (
        l.ruleText.toLowerCase().includes(q) ||
        l.rationale.toLowerCase().includes(q) ||
        l.category.toLowerCase().includes(q) ||
        (l.tags ?? []).some((t) => t.toLowerCase().includes(q))
      );
    }
    return true;
  });

  const handleFeedback = async (id: string, feedback: 'accept' | 'reject') => {
    setBusyId(id);
    try {
      await onFeedback(id, feedback);
    } finally {
      setBusyId(null);
    }
  };

  const handleResolve = async (
    id: string,
    resolution: 'keep_existing' | 'accept_new' | 'keep_both',
  ) => {
    setBusyId(id);
    try {
      await onResolveConflict(id, resolution);
    } finally {
      setBusyId(null);
    }
  };

  const startEdit = (item: TasteLearning) => {
    setEditingId(item.id);
    setEditRuleText(item.ruleText);
    setEditRationale(item.rationale);
    setEditCategory(item.category);
  };

  const handleSaveEdit = async (id: string) => {
    if (!editRuleText.trim()) {
      setSyncMessage({ type: 'err', text: 'Rule text cannot be empty.' });
      return;
    }
    setBusyId(id);
    setSyncMessage(null);
    try {
      const res = await fetch(`/api/learnings/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ruleText: editRuleText.trim(),
          rationale: editRationale.trim(),
          category: editCategory,
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setSyncMessage({ type: 'err', text: j.error || 'Failed to save changes.' });
        return;
      }
      setEditingId(null);
      setSyncMessage({ type: 'ok', text: 'Saved preference changes.' });
      await onRefresh();
    } catch {
      setSyncMessage({ type: 'err', text: 'Network error while saving rule changes.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleArchive = async (id: string) => {
    setBusyId(id);
    setSyncMessage(null);
    try {
      const res = await fetch(`/api/learnings/${id}`, { method: 'DELETE' });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setSyncMessage({ type: 'err', text: j.error || 'Failed to archive learning.' });
        return;
      }
      setSyncMessage({ type: 'ok', text: 'Archived learning.' });
      await onRefresh();
    } catch {
      setSyncMessage({ type: 'err', text: 'Network error while archiving learning.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleRestore = async (id: string) => {
    setBusyId(id);
    setSyncMessage(null);
    try {
      const res = await fetch(`/api/learnings/${id}/restore`, { method: 'POST' });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setSyncMessage({ type: 'err', text: j.error || 'Failed to restore learning.' });
        return;
      }
      setSyncMessage({ type: 'ok', text: 'Restored learning.' });
      await onRefresh();
    } catch {
      setSyncMessage({ type: 'err', text: 'Network error while restoring learning.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleBootstrap = async (e: FormEvent) => {
    e.preventDefault();
    if (bootstrapText.trim().length < 10) {
      setBootstrapNotice({ type: 'err', text: 'Paste at least 10 characters of coding guidelines or notes.' });
      return;
    }
    setBootstrapping(true);
    setBootstrapNotice(null);
    try {
      const res = await fetch('/api/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: bootstrapText.trim(),
          scope: bootstrapScope,
          workspaceId: activeWorkspace && activeWorkspace !== 'all' ? activeWorkspace : undefined,
          sourceAgent: 'TasteCaliber Workbench',
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        learned?: unknown[] | number;
        processedCount?: number;
        skippedNoise?: number;
      };
      if (!res.ok) {
        setBootstrapNotice({ type: 'err', text: json.error || 'Bootstrap failed.' });
        return;
      }
      const learnedCount = Array.isArray(json.learned) ? json.learned.length : Number(json.learned ?? 0);
      setBootstrapNotice({
        type: 'ok',
        text: `Processed ${json.processedCount ?? 0} statement(s): ${learnedCount} learned/updated, ${json.skippedNoise ?? 0} noise filtered.`,
      });
      setBootstrapText('');
      await onRefresh();
    } catch {
      setBootstrapNotice({ type: 'err', text: 'Network error while bootstrapping rules.' });
    } finally {
      setBootstrapping(false);
    }
  };

  const openNewDomainForm = () => {
    setEditingDomainSlug(null);
    setDomSlug('');
    setDomLabel('');
    setDomDesc('');
    setDomKeywords('');
    setDomExtensions('');
    setDomAxesText('');
    setDomainNotice(null);
    setShowDomainForm(true);
  };

  const openEditDomainForm = (pack: DomainPack) => {
    setEditingDomainSlug(pack.slug);
    setDomSlug(pack.slug);
    setDomLabel(pack.label);
    setDomDesc(pack.description);
    setDomKeywords(pack.keywords.join(', '));
    setDomExtensions(pack.fileExtensions.join(', '));
    setDomAxesText((pack.conflictAxes ?? []).map((a) => `${a.sideA} vs ${a.sideB}`).join('\n'));
    setDomainNotice(null);
    setShowDomainForm(true);
  };

  const handleSaveDomain = async (e: FormEvent) => {
    e.preventDefault();
    if (domSlug.trim().length < 2 || domLabel.trim().length < 2) {
      setDomainNotice({ type: 'err', text: 'Slug and display label must each be at least 2 characters.' });
      return;
    }
    setSavingDomain(true);
    setDomainNotice(null);
    try {
      const keywords = domKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean);
      const fileExtensions = domExtensions
        .split(',')
        .map((ext) => ext.trim())
        .filter(Boolean);
      const conflictAxes = domAxesText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const parts = line.split(/\s+vs\s+|\s*\|\s*|,/i).map((p) => p.trim()).filter(Boolean);
          return parts.length >= 2 ? [parts[0], parts[1]] : null;
        })
        .filter((x): x is [string, string] => Boolean(x));

      const res = await fetch('/api/domains', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: domSlug.trim(),
          label: domLabel.trim(),
          description: domDesc.trim(),
          keywords,
          fileExtensions,
          conflictAxes,
          replace: Boolean(editingDomainSlug),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; created?: boolean };
      if (!res.ok) {
        setDomainNotice({ type: 'err', text: json.error || 'Failed to save domain pack.' });
        return;
      }
      setDomainNotice({
        type: 'ok',
        text: editingDomainSlug
          ? `Updated domain pack "${domSlug.trim()}".`
          : `Registered domain pack "${domSlug.trim()}".`,
      });
      setShowDomainForm(false);
      setEditingDomainSlug(null);
      await onRefresh();
    } catch {
      setDomainNotice({ type: 'err', text: 'Network error while saving domain pack.' });
    } finally {
      setSavingDomain(false);
    }
  };

  const handleDeleteDomain = async (slug: string) => {
    setDomainNotice(null);
    setBusyId(`dom-${slug}`);
    try {
      const res = await fetch(`/api/domains/${encodeURIComponent(slug)}`, { method: 'DELETE' });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setDomainNotice({ type: 'err', text: json.error || 'Failed to delete domain pack.' });
        return;
      }
      setDomainNotice({ type: 'ok', text: `Deleted custom domain pack "${slug}".` });
      await onRefresh();
    } catch {
      setDomainNotice({ type: 'err', text: 'Network error while deleting domain pack.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleSync = async (action: 'push' | 'pull', fromScope: TasteScope, toScope: TasteScope) => {
    setSyncMessage({ type: 'ok', text: 'Synchronizing...' });
    try {
      await onSyncPackages(action, fromScope, toScope);
      setSyncMessage({ type: 'ok', text: `Completed ${action}: ${fromScope} -> ${toScope}` });
    } catch (err) {
      setSyncMessage({ type: 'err', text: err instanceof Error ? err.message : 'Sync failed.' });
    }
  };

  const activePackage =
    (activeWorkspace && activeWorkspace !== 'all'
      ? packages.find(
          (p) =>
            p.namespace.toLowerCase() === activeWorkspace.toLowerCase() &&
            p.scope === selectedPkgScope,
        )
      : undefined) ??
    packages.find((p) => p.scope === selectedPkgScope) ??
    packages[0];
  const allLintErrors = lintResults.reduce((sum, r) => sum + r.errors, 0);
  const isCustomPkgWorkspace =
    activePackage &&
    activePackage.namespace !== 'local-studio' &&
    activePackage.namespace !== 'local';

  return (
    <div className="space-y-6">
      {/* Filter & Search Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Scope filter">
            {(['all', 'project', 'global', 'remote'] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                onClick={() => setScopeFilter(sc)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  scopeFilter === sc
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {sc === 'all' ? 'All Scopes' : sc.charAt(0).toUpperCase() + sc.slice(1)}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Status filter">
              {(['all', 'enforced', 'hint', 'conflicted', 'archived'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    statusFilter === st
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {st === 'all' ? 'All Active' : st.charAt(0).toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowBootstrap((v) => !v)}
              className="px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {showBootstrap ? 'Close Bootstrap' : 'Bootstrap Rules'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2 relative">
            <label htmlFor="taste-search" className="sr-only">
              Search learnings
            </label>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="taste-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter learnings by rule, rationale, or keyword..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
          <div>
            <label htmlFor="taste-category-select" className="sr-only">
              Filter by category
            </label>
            <select
              id="taste-category-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="all">All Categories</option>
              {availableCategories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        {showBootstrap && (
          <form onSubmit={handleBootstrap} className="pt-4 border-t border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-semibold text-slate-900">
                  Batch Bootstrap Guidelines (/learn-taste)
                </h3>
                <p className="text-xs text-slate-600">
                  Paste bulleted conventions, ESLint notes, or code review guidelines to extract and classify them via Taste.
                </p>
              </div>
              <select
                aria-label="Bootstrap target scope"
                value={bootstrapScope}
                onChange={(e) => setBootstrapScope(e.target.value as TasteScope)}
                className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="project">Project Scope</option>
                <option value="global">Global Scope</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={bootstrapText}
              onChange={(e) => setBootstrapText(e.target.value)}
              placeholder="- Always validate API bodies with zod schemas&#10;- Prefer async/await over raw .then() chains&#10;- Use parameterized SQLite queries exclusively"
              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              {bootstrapNotice ? (
                <span
                  role={bootstrapNotice.type === 'err' ? 'alert' : 'status'}
                  className={`text-xs ${bootstrapNotice.type === 'err' ? 'text-red-700 font-medium' : 'text-emerald-800'}`}
                >
                  {bootstrapNotice.text}
                </span>
              ) : (
                <span className="text-xs text-slate-500">Semantic deduplication merges overlapping rules automatically.</span>
              )}
              <button
                type="submit"
                disabled={bootstrapping}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {bootstrapping ? 'Extracting...' : 'Extract & Learn Batch'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Learnings List + Markdown Preview Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Learned Preferences ({filtered.length})
            </h2>
            <span className="text-xs text-slate-500">Accept/Reject recalibrates via Meta-RL</span>
          </div>

          {filtered.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-slate-800">No learnings match your current filters</p>
              <p className="mt-1 text-xs text-slate-500">
                Reset filters or record a new signal in the Signal &amp; Diff Lab.
              </p>
              <button
                type="button"
                onClick={() => {
                  setScopeFilter('all');
                  setStatusFilter('all');
                  setCategoryFilter('all');
                  setSearchQuery('');
                }}
                className="mt-4 px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 cursor-pointer"
              >
                Clear Filters
              </button>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200" data-testid="learnings-list">
              {filtered.map((item) => {
                const statusColor =
                  item.status === 'enforced'
                    ? 'text-emerald-700'
                    : item.status === 'conflicted'
                      ? 'text-amber-700'
                      : item.status === 'archived'
                        ? 'text-slate-400'
                        : 'text-slate-600';
                const statusLabel =
                  item.status === 'enforced'
                    ? 'Enforced'
                    : item.status === 'conflicted'
                      ? 'Conflict'
                      : item.status === 'archived'
                        ? 'Archived'
                        : 'Hint';
                const isEditing = editingId === item.id;

                return (
                  <li key={item.id} className="p-5 hover:bg-slate-50/70 transition-colors">
                    {isEditing ? (
                      <div className="space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Rule Text
                            </label>
                            <input
                              type="text"
                              value={editRuleText}
                              onChange={(e) => setEditRuleText(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 mb-1">
                              Category / Domain
                            </label>
                            <input
                              type="text"
                              list="taste-edit-categories"
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                            />
                            <datalist id="taste-edit-categories">
                              {availableCategories.map((c) => (
                                <option key={c} value={c} />
                              ))}
                            </datalist>
                          </div>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Rationale
                          </label>
                          <input
                            type="text"
                            value={editRationale}
                            onChange={(e) => setEditRationale(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                          />
                        </div>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 rounded hover:bg-slate-200 cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleSaveEdit(item.id)}
                            className="px-3 py-1 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                          >
                            Save Changes
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="space-y-1.5 flex-1 min-w-[220px]">
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-mono font-medium text-slate-700">{item.category}</span>
                            <span aria-hidden="true">·</span>
                            <span>{item.scope}</span>
                            <span aria-hidden="true">·</span>
                            <span className={`font-semibold ${statusColor}`}>{statusLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-800">
                              conf {item.confidence.toFixed(2)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              +{item.acceptCount} / -{item.rejectCount}
                            </span>
                          </div>
                          <p className="text-sm font-medium text-slate-900 leading-snug">{item.ruleText}</p>
                          {item.rationale && (
                            <p className="text-xs text-slate-600 leading-relaxed">{item.rationale}</p>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleFeedback(item.id, 'accept')}
                            aria-label={`Reinforce "${item.ruleText}"`}
                            className="px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                            Accept
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleFeedback(item.id, 'reject')}
                            aria-label={`Reject "${item.ruleText}"`}
                            className="px-2.5 py-1.5 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-md hover:bg-red-100 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                            Reject
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => startEdit(item)}
                            aria-label={`Edit "${item.ruleText}"`}
                            title="Edit rule"
                            className="p-1.5 text-slate-600 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 hover:text-slate-900 cursor-pointer disabled:opacity-50"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          {item.status === 'archived' ? (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => handleRestore(item.id)}
                              aria-label={`Restore "${item.ruleText}"`}
                              className="px-2.5 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-200 rounded-md hover:bg-slate-200 whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              Restore
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId === item.id}
                              onClick={() => handleArchive(item.id)}
                              aria-label={`Archive "${item.ruleText}"`}
                              title="Archive rule"
                              className="p-1.5 text-slate-600 bg-slate-100 border border-slate-200 rounded-md hover:bg-red-50 hover:text-red-700 hover:border-red-200 cursor-pointer disabled:opacity-50"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {item.status === 'conflicted' && (
                      <div className="mt-3 p-3 bg-amber-50 border border-amber-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-xs text-amber-900">
                          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                          <span>
                            Contradicts existing rule <span className="font-mono">{item.conflictsWithId}</span>
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleResolve(item.id, 'keep_existing')}
                            className="px-2.5 py-1 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap cursor-pointer"
                          >
                            Keep Existing
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleResolve(item.id, 'accept_new')}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-slate-900 rounded hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                          >
                            Accept New
                          </button>
                          <button
                            type="button"
                            disabled={busyId === item.id}
                            onClick={() => handleResolve(item.id, 'keep_both')}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-amber-100 rounded hover:bg-amber-200 whitespace-nowrap cursor-pointer"
                          >
                            Keep as Hint
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Live taste.md Package & Lint Inspector */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Taste Packages &amp; taste.md</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {allLintErrors === 0 ? 'Lint valid (0 errors)' : `${allLintErrors} lint error(s)`}
              </p>
            </div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(['project', 'global', 'remote'] as const).map((sc) => (
                <button
                  key={sc}
                  type="button"
                  onClick={() => setSelectedPkgScope(sc)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                    selectedPkgScope === sc ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {sc}
                </button>
              ))}
            </div>
          </div>

          <div className="p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="text-xs text-slate-600 font-mono">
                {selectedPkgScope === 'project'
                  ? isCustomPkgWorkspace
                    ? `.tastecaliber/taste/workspaces/${activePackage.namespace}/taste.md`
                    : '.tastecaliber/taste/taste.md'
                  : selectedPkgScope === 'global'
                    ? `~/.tastecaliber/taste/${activePackage?.category ?? 'typescript'}/taste.md`
                    : `tastecaliber.dev/${activePackage?.namespace ?? 'local'}/taste`}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleSync('push', 'project', 'global')}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" /> Push to Global
                </button>
                <button
                  type="button"
                  onClick={() => handleSync('pull', 'remote', 'project')}
                  className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 rounded-md hover:bg-slate-200 inline-flex items-center gap-1 whitespace-nowrap cursor-pointer"
                >
                  Pull Remote
                </button>
              </div>
            </div>

            {syncMessage && (
              <div
                role={syncMessage.type === 'err' ? 'alert' : 'status'}
                className={`text-xs border rounded px-3 py-2 flex items-center gap-2 ${
                  syncMessage.type === 'err'
                    ? 'text-red-800 bg-red-50 border-red-200'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}
              >
                {syncMessage.type === 'err' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{syncMessage.text}</span>
              </div>
            )}

            <pre className="p-4 bg-slate-950 text-slate-100 rounded-lg text-xs font-mono overflow-x-auto max-h-[380px] leading-relaxed whitespace-pre-wrap">
              {activePackage?.markdownContent || '# No taste.md content generated yet'}
            </pre>

            <div className="pt-2 border-t border-slate-200">
              <h3 className="text-xs font-semibold text-slate-800 mb-2">Package Lint Summary</h3>
              <ul className="space-y-1.5 text-xs">
                {lintResults.map((res) => (
                  <li key={res.file} className="flex items-center justify-between font-mono">
                    <span className="text-slate-700 truncate pr-2">{res.file}</span>
                    <span className={res.valid ? 'text-emerald-700 shrink-0' : 'text-red-700 shrink-0'}>
                      {res.valid ? 'valid' : `${res.errors} err`} · {res.warnings} warn
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </div>

      {/* Domain Packs & Custom Category Taxonomy Manager */}
      <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 inline-flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-700" />
              Domain Packs &amp; Custom Conflict Axes ({domainPacks?.length ?? 0})
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Extend Taste classification beyond the built-in 11 categories with custom keywords, file extensions, and contradiction pairs.
            </p>
          </div>
          <button
            type="button"
            onClick={() => (showDomainForm ? setShowDomainForm(false) : openNewDomainForm())}
            className="px-3 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            {showDomainForm ? 'Close Editor' : 'Add Domain Pack'}
          </button>
        </div>

        {domainNotice && (
          <div
            role="status"
            className={`p-3 text-xs rounded-lg border ${
              domainNotice.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            {domainNotice.text}
          </div>
        )}

        {showDomainForm && (
          <form onSubmit={handleSaveDomain} className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="dom-slug" className="block text-xs font-medium text-slate-700 mb-1">
                  Domain Slug
                </label>
                <input
                  id="dom-slug"
                  type="text"
                  value={domSlug}
                  disabled={Boolean(editingDomainSlug)}
                  onChange={(e) => setDomSlug(e.target.value)}
                  placeholder="e.g. rust"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white disabled:bg-slate-100"
                />
              </div>
              <div>
                <label htmlFor="dom-label" className="block text-xs font-medium text-slate-700 mb-1">
                  Display Label
                </label>
                <input
                  id="dom-label"
                  type="text"
                  value={domLabel}
                  onChange={(e) => setDomLabel(e.target.value)}
                  placeholder="e.g. Rust Systems"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor="dom-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Description
              </label>
              <input
                id="dom-desc"
                type="text"
                value={domDesc}
                onChange={(e) => setDomDesc(e.target.value)}
                placeholder="Cargo, clippy, error propagation, and async runtime rules"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="dom-keywords" className="block text-xs font-medium text-slate-700 mb-1">
                  Keywords (comma-separated)
                </label>
                <input
                  id="dom-keywords"
                  type="text"
                  value={domKeywords}
                  onChange={(e) => setDomKeywords(e.target.value)}
                  placeholder="cargo, clippy, tokio, unwrap, borrow"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
                />
              </div>
              <div>
                <label htmlFor="dom-exts" className="block text-xs font-medium text-slate-700 mb-1">
                  File Extensions (comma-separated)
                </label>
                <input
                  id="dom-exts"
                  type="text"
                  value={domExtensions}
                  onChange={(e) => setDomExtensions(e.target.value)}
                  placeholder=".rs, .toml"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor="dom-axes" className="block text-xs font-medium text-slate-700 mb-1">
                Contradiction Axes (one per line, e.g. <span className="font-mono">unwrap vs result propagation</span>)
              </label>
              <textarea
                id="dom-axes"
                rows={2}
                value={domAxesText}
                onChange={(e) => setDomAxesText(e.target.value)}
                placeholder="unwrap vs result propagation"
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowDomainForm(false);
                  setEditingDomainSlug(null);
                }}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingDomain}
                className="px-4 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {savingDomain ? 'Saving...' : editingDomainSlug ? 'Save Domain Pack' : 'Create Domain Pack'}
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {(domainPacks ?? []).map((pack) => (
            <div key={pack.id} className="border border-slate-200 rounded-lg p-4 flex flex-col justify-between space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">{pack.label}</span>
                      <span className="text-[11px] font-mono text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                        {pack.slug}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-600">{pack.description}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditDomainForm(pack)}
                      aria-label={`Edit ${pack.label}`}
                      title="Edit domain pack"
                      className="p-1.5 text-slate-600 bg-slate-100 border border-slate-200 rounded hover:bg-slate-200 cursor-pointer"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    {!pack.isBuiltin && (
                      <button
                        type="button"
                        disabled={busyId === `dom-${pack.slug}`}
                        onClick={() => handleDeleteDomain(pack.slug)}
                        aria-label={`Delete ${pack.label}`}
                        title="Delete custom domain pack"
                        className="p-1.5 text-slate-600 bg-slate-100 border border-slate-200 rounded hover:bg-red-50 hover:text-red-700 hover:border-red-200 cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-[11px] text-slate-500 font-mono space-y-0.5 pt-1">
                  <p className="truncate">kw: {pack.keywords.join(', ') || 'none'}</p>
                  <p className="truncate">ext: {pack.fileExtensions.join(', ') || 'any'}</p>
                  {(pack.conflictAxes?.length ?? 0) > 0 && (
                    <p className="text-amber-800 truncate">
                      axes: {(pack.conflictAxes ?? []).map((a) => `${a.sideA} <-> ${a.sideB}`).join('; ')}
                    </p>
                  )}
                </div>
              </div>
              <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span>{pack.isBuiltin ? 'Starter Pack' : 'Custom Pack'}</span>
                <button
                  type="button"
                  onClick={() => setCategoryFilter(pack.slug)}
                  className="text-blue-700 font-medium hover:underline cursor-pointer"
                >
                  Filter Rules
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
