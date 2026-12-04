import api from './api';

export type SearchScope = 'all' | 'notebook' | 'web';
export type ResearchDepth = 'fast' | 'deep';
export const SEARCH_PROVIDERS = { searxng: 'SearXNG', bing: 'Bing', google: 'Google' } as const;
export const SEARCH_SCOPES = { all: 'All sources', notebook: 'Notebook only', web: 'Web only' } as const;
export const RESEARCH_DEPTHS = { fast: 'Fast research', deep: 'Deep research' } as const;
export const RELEVANCE_MODES = { hybrid: 'Combined relevance', keyword: 'Keyword matches', semantic: 'Meaning similarity' } as const;

export interface SearchPreferences {
  provider: keyof typeof SEARCH_PROVIDERS;
  scope: SearchScope;
  depth: ResearchDepth;
  notebook: boolean;
  web: boolean;
  selection: 'all' | 'selected';
  limit: number;
  relevance: keyof typeof RELEVANCE_MODES;
}

const defaults: SearchPreferences = {
  provider: 'searxng', scope: 'notebook', depth: 'fast', notebook: true, web: true,
  selection: 'all', limit: 10, relevance: 'hybrid',
};

export function readSearchPreferences(value: Partial<SearchPreferences> | null): SearchPreferences {
  return {
    provider: Object.prototype.hasOwnProperty.call(SEARCH_PROVIDERS, value?.provider ?? '') ? value!.provider! : defaults.provider,
    scope: Object.prototype.hasOwnProperty.call(SEARCH_SCOPES, value?.scope ?? '') ? value!.scope! : defaults.scope,
    depth: value?.depth === 'deep' ? 'deep' : 'fast',
    notebook: value?.notebook !== false,
    web: value?.web !== false,
    selection: value?.selection === 'selected' ? 'selected' : 'all',
    limit: typeof value?.limit === 'number' && Number.isFinite(value.limit) ? Math.min(20, Math.max(1, Math.floor(value.limit))) : defaults.limit,
    relevance: Object.prototype.hasOwnProperty.call(RELEVANCE_MODES, value?.relevance ?? '') ? value!.relevance! : defaults.relevance,
  };
}

export function readResearchStorage<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; }
}

export function writeResearchStorage<T>(key: string, value: T) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* The current session can still use these preferences. */ }
}

type NotebookHit = { kind: 'notebook'; id: string; sourceId: string; title: string; snippet: string; location?: { page?: number; formattedTimestamp?: string }; relevance?: number };
type WebHit = { kind: 'web'; id: string; url: string; title: string; snippet: string; source?: string; relevance?: number };
export type ResearchHit = NotebookHit | WebHit;

function safeWebLink(url: string) {
  try { return ['https:', 'http:'].includes(new URL(url).protocol); } catch { return false; }
}

function mergeResults(lists: ResearchHit[][], limit: number) {
  const merged = new Map<string, { result: ResearchHit; rank: number }>();
  for (const list of lists) {
    list.forEach((result, index) => {
      const key = result.kind + ':' + result.id;
      const existing = merged.get(key);
      const weight = 1 / (60 + index + 1);
      if (existing) existing.rank += weight;
      else merged.set(key, { result, rank: weight });
    });
  }
  return [...merged.values()].sort((a, b) => b.rank - a.rank).slice(0, limit).map(item => item.result);
}

export async function runNotebookResearch({ notebookId, query, preferences, selectedIds, signal, onStage }: {
  notebookId: string; query: string; preferences: SearchPreferences; selectedIds: string[];
  signal: AbortSignal; onStage: (stage: string) => void;
}) {
  const root = '/notebooks/' + notebookId;
  const includeNotebook = preferences.notebook && preferences.scope !== 'web';
  const includeWeb = preferences.web && preferences.scope !== 'notebook';
  if (!includeNotebook && !includeWeb) throw new Error('Enable a search source or choose a different scope.');
  if (includeNotebook && preferences.selection === 'selected' && !selectedIds.length) {
    throw new Error('Select at least one ready source in Sources, or change the search scope to all notebook sources.');
  }

  const queries = [query];
  let warning = '';
  if (preferences.depth === 'deep') {
    onStage('Planning related searches…');
    try {
      const { data } = await api.post<{ searchQueries: string[] }>(root + '/research/plan', { query, depth: 'deep' }, { signal });
      const extra = Array.isArray(data.searchQueries) ? data.searchQueries.filter(item => typeof item === 'string' && item.trim()) : [];
      queries.push(...new Set(extra.map(item => item.trim().slice(0, 500)).filter(item => item.toLowerCase() !== query.toLowerCase())));
      queries.splice(4);
    } catch {
      signal.throwIfAborted();
      warning = 'Research planning was unavailable. Results use the original query.';
    }
  }

  const results: ResearchHit[][] = [];
  let failures = 0;
  // Finish each subquery before starting the next so deep research does not flood providers.
  for (const [index, term] of queries.entries()) {
    signal.throwIfAborted();
    onStage((includeNotebook && includeWeb ? 'Searching notebook passages and the web' :
      includeNotebook ? 'Retrieving relevant notebook passages' : 'Searching external sources') +
      (queries.length > 1 ? ' · ' + (index + 1) + ' of ' + queries.length : '…'));
    const pending: Promise<ResearchHit[]>[] = [];
    if (includeNotebook) pending.push(api.get<{ results: Omit<NotebookHit, 'kind'>[] }>(root + '/chat/debug/retrieval', {
      signal, params: { view: 'search', query: term, limit: preferences.limit, relevance: preferences.relevance,
        sourceIds: preferences.selection === 'selected' ? selectedIds.join(',') : undefined },
    }).then(({ data }) => data.results.map(result => ({ ...result, kind: 'notebook' as const }))));
    if (includeWeb) pending.push(api.post<{ results: { url: string; title: string; snippet: string; source?: string; relevanceScore?: number }[] }>(
      root + '/research/search', { query: term, provider: preferences.provider, maxResults: preferences.limit }, { signal },
    ).then(({ data }) => data.results.filter(item => safeWebLink(item.url)).map(item => ({
      kind: 'web' as const, id: item.url, url: item.url, title: item.title || item.url,
      snippet: item.snippet, source: item.source, relevance: item.relevanceScore,
    }))));
    for (const result of await Promise.allSettled(pending)) {
      if (result.status === 'fulfilled') results.push(result.value);
      else failures++;
    }
  }
  signal.throwIfAborted();
  if (failures && !results.length) throw new Error('Search could not reach any enabled source. Check the provider and try again.');
  if (failures) warning += (warning ? ' ' : '') + 'Some searches failed. The available results are shown.';
  if (preferences.depth === 'deep' && queries.length === 1 && !warning) warning = 'The planner returned no additional queries.';
  onStage('Ranking and merging results…');
  return { results: mergeResults(results, preferences.limit), warning };
}
