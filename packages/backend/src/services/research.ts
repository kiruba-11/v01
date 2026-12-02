import { createLogger } from '../utils/logger.js';
import { callChatCompletion } from './ai/index.js';
import { generateEmbedding } from './embeddings.js';
import { getPool } from '../db/init.js';

const logger = createLogger('research');

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
  publishedAt?: string;
  relevanceScore?: number;
}

export interface ResearchPlan {
  subQuestions: string[];
  searchQueries: string[];
  estimatedSources: number;
}

export interface SourceEvaluation {
  url: string;
  credibility: 'high' | 'medium' | 'low';
  relevance: number; // 0-1
  bias: 'neutral' | 'left' | 'right' | 'commercial' | 'academic';
  reason: string;
}

export interface ResearchReport {
  executiveSummary: string;
  keyFindings: ResearchFinding[];
  comparativeAnalysis?: ComparativeAnalysis;
  recommendations: string[];
  sources: CitedSource[];
  methodology: string;
  limitations: string[];
  generatedAt: string;
}

export interface ResearchFinding {
  claim: string;
  evidence: string[];
  confidence: number; // 0-1
  sources: string[];
}

export interface ComparativeAnalysis {
  dimensions: string[];
  entities: ComparativeEntity[];
  summary: string;
}

export interface ComparativeEntity {
  name: string;
  attributes: Record<string, string>;
  sources: string[];
}

export interface CitedSource {
  id: string;
  title: string;
  url: string;
  author?: string;
  publishedAt?: string;
  credibility: 'high' | 'medium' | 'low';
  relevance: number;
  snippet: string;
}

/**
 * Search the web using multiple providers
 */
export async function searchWeb(
  query: string,
  options: {
    provider?: 'searxng' | 'bing' | 'google' | 'duckduckgo';
    maxResults?: number;
    recencyDays?: number;
    safeSearch?: boolean;
  } = {}
): Promise<SearchResult[]> {
  const provider = options.provider || process.env.SEARCH_PROVIDER || 'searxng';
  const maxResults = options.maxResults || 10;
  const recencyDays = options.recencyDays;

  try {
    switch (provider) {
      case 'searxng':
        return await searchSearxng(query, maxResults, recencyDays);
      case 'bing':
        return await searchBing(query, maxResults, recencyDays);
      case 'google':
        return await searchGoogle(query, maxResults, recencyDays);
      case 'duckduckgo':
        return await searchDuckDuckGo(query, maxResults);
      default:
        throw new Error(`Unknown search provider: ${provider}`);
    }
  } catch (error: any) {
    logger.error('Web search failed', { provider, query, error: error.message });
    return [];
  }
}

async function searchSearxng(query: string, maxResults: number, recencyDays?: number): Promise<SearchResult[]> {
  const searxngUrl = process.env.SEARXNG_URL || 'http://localhost:8080';

  const params = new URLSearchParams({
    q: query,
    format: 'json',
    safesearch: '1',
    language: 'en',
  });

  if (recencyDays) {
    params.append('time_range', recencyDays <= 1 ? 'day' : recencyDays <= 7 ? 'week' : recencyDays <= 30 ? 'month' : 'year');
  }

  const response = await fetch(`${searxngUrl}/search?${params.toString()}`, {
    headers: {
      'User-Agent': 'SourcePilot/1.0',
    },
  });

  if (!response.ok) {
    throw new Error(`SearXNG search failed: ${response.status}`);
  }

  const data = await response.json();

  return (data.results || [])
    .slice(0, maxResults)
    .map((r: any) => ({
      title: r.title,
      url: r.url,
      snippet: r.content || r.snippet,
      source: 'searxng',
      publishedAt: r.publishedDate,
      relevanceScore: r.score,
    }));
}

async function searchBing(query: string, maxResults: number, recencyDays?: number): Promise<SearchResult[]> {
  const apiKey = process.env.BING_SEARCH_API_KEY;
  if (!apiKey) {
    throw new Error('BING_SEARCH_API_KEY not configured');
  }

  const params = new URLSearchParams({
    q: query,
    count: maxResults.toString(),
    mkt: 'en-US',
    safeSearch: 'Moderate',
    responseFilter: 'Webpages',
  });

  if (recencyDays) {
    params.append('freshness', recencyDays <= 1 ? 'Day' : recencyDays <= 7 ? 'Week' : 'Month');
  }

  const response = await fetch(`https://api.bing.microsoft.com/v7.0/search?${params.toString()}`, {
    headers: {
      'Ocp-Apim-Subscription-Key': apiKey,
    },
  });

  if (!response.ok) {
    throw new Error(`Bing search failed: ${response.status}`);
  }

  const data = await response.json();

  return (data.webPages?.value || [])
    .slice(0, maxResults)
    .map((r: any) => ({
      title: r.name,
      url: r.url,
      snippet: r.snippet,
      source: 'bing',
      publishedAt: r.dateLastCrawled,
    }));
}

async function searchGoogle(query: string, maxResults: number, recencyDays?: number): Promise<SearchResult[]> {
  const apiKey = process.env.GOOGLE_CUSTOM_SEARCH_API_KEY;
  const cx = process.env.GOOGLE_CUSTOM_SEARCH_ENGINE_ID;

  if (!apiKey || !cx) {
    throw new Error('Google Custom Search not configured');
  }

  const params = new URLSearchParams({
    key: apiKey,
    cx,
    q: query,
    num: Math.min(maxResults, 10).toString(),
    safe: 'active',
  });

  if (recencyDays) {
    params.append('dateRestrict', `d${recencyDays}`);
  }

  const response = await fetch(`https://www.googleapis.com/customsearch/v1?${params.toString()}`);

  if (!response.ok) {
    throw new Error(`Google search failed: ${response.status}`);
  }

  const data = await response.json();

  return (data.items || [])
    .slice(0, maxResults)
    .map((r: any) => ({
      title: r.title,
      url: r.link,
      snippet: r.snippet,
      source: 'google',
    }));
}

async function searchDuckDuckGo(query: string, maxResults: number): Promise<SearchResult[]> {
  // Use HTML scraping as DuckDuckGo doesn't have a public API
  // This is a simplified implementation
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; SourcePilot/1.0)',
    },
  });

  if (!response.ok) {
    throw new Error(`DuckDuckGo search failed: ${response.status}`);
  }

  const html = await response.text();
  const results: SearchResult[] = [];

  // Simple regex extraction (in production, use a proper HTML parser)
  const linkRegex = /<a[^>]+class="result__snippet"[^>]*>([^<]+)<\/a>/g;
  const urlRegex = /<a[^>]+class="result__url"[^>]*>([^<]+)<\/a>/g;
  const titleRegex = /<a[^>]+class="result__title"[^>]*>([^<]+)<\/a>/g;

  // This is a placeholder - real implementation would parse properly
  return results;
}

/**
 * Plan research by breaking down the question
 */
export async function planResearch(query: string, depth: 'fast' | 'deep' = 'deep'): Promise<ResearchPlan> {
  const systemPrompt = `You are a research planner. Break down the research question into sub-questions and search queries.

Research depth: ${depth}
Question: ${query}

Return a JSON object with:
{
  "subQuestions": ["specific question 1", "specific question 2", ...],
  "searchQueries": ["search query 1", "search query 2", ...],
  "estimatedSources": number
}

Focus on creating diverse, specific search queries that will find authoritative sources.`;

  try {
    const response = await callChatCompletion([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: query },
    ], { temperature: 0.3, responseFormat: 'json_object', maxTokens: 1000 });

    return JSON.parse(response);
  } catch (error: any) {
    logger.warn('Research planning failed, using fallback', { error: error.message });

    // Fallback plan
    const keywords = query.split(/\s+/).filter(w => w.length > 3).slice(0, 5);
    return {
      subQuestions: [
        `What is ${query}?`,
        `How does ${query} work?`,
        `What are the key aspects of ${query}?`,
        `What are the latest developments in ${query}?`,
      ],
      searchQueries: [
        query,
        `${query} overview`,
        `${query} best practices`,
        `${query} 2024 2025`,
        ...keywords.map(k => `${query} ${k}`),
      ],
      estimatedSources: depth === 'deep' ? 20 : 10,
    };
  }
}

/**
 * Evaluate source credibility
 */
export async function evaluateSources(urls: string[], query: string): Promise<SourceEvaluation[]> {
  const systemPrompt = `You are a source evaluator. For each URL, assess its credibility and relevance to the research query.

Query: ${query}

For each URL, return:
{
  "url": "the URL",
  "credibility": "high|medium|low",
  "relevance": 0.0-1.0,
  "bias": "neutral|left|right|commercial|academic",
  "reason": "brief explanation"
}

Consider: domain authority, author expertise, publication type, recency, citations, bias indicators.`;

  try {
    const response = await callChatCompletion([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Evaluate these URLs:\n${urls.join('\n')}` },
    ], { temperature: 0.2, responseFormat: 'json_object', maxTokens: 2000 });

    const parsed = JSON.parse(response);
    return Array.isArray(parsed) ? parsed : parsed.evaluations || [];
  } catch (error: any) {
    logger.warn('Source evaluation failed, using defaults', { error: error.message });

    // Default evaluations
    return urls.map(url => {
      const domain = new URL(url).hostname;
      const isAcademic = domain.includes('.edu') || domain.includes('.gov') || domain.includes('arxiv') || domain.includes('pubmed');
      const isCommercial = domain.includes('.com') && !isAcademic;

      return {
        url,
        credibility: isAcademic ? 'high' : isCommercial ? 'medium' : 'medium',
        relevance: 0.7,
        bias: isAcademic ? 'academic' : isCommercial ? 'commercial' : 'neutral',
        reason: isAcademic ? 'Academic/government source' : 'Commercial source',
      };
    });
  }
}

/**
 * Synthesize research findings into a report
 */
export async function synthesizeResearch(
  query: string,
  searchResults: SearchResult[],
  sourceEvaluations: SourceEvaluation[],
  depth: 'fast' | 'deep' = 'deep'
): Promise<ResearchReport> {
  // Filter high-quality sources
  const qualitySources = searchResults
    .map((result, i) => ({
      ...result,
      evaluation: sourceEvaluations[i] || { credibility: 'medium', relevance: 0.5, bias: 'neutral', reason: 'Not evaluated' },
    }))
    .filter(r => r.evaluation.credibility !== 'low' && r.evaluation.relevance > 0.3)
    .sort((a, b) => b.evaluation.relevance - a.evaluation.relevance);

  const sourceContext = qualitySources
    .map((r, i) => `[${i + 1}] ${r.title}\nURL: ${r.url}\nSnippet: ${r.snippet}\nCredibility: ${r.evaluation.credibility}`)
    .join('\n\n');

  const systemPrompt = `You are SourcePilot Research Assistant. Synthesize a comprehensive research report based on the provided sources.

Query: ${query}
Depth: ${depth}

Sources:
${sourceContext}

Generate a JSON report with:
{
  "executiveSummary": "2-3 paragraph summary",
  "keyFindings": [
    {"claim": "finding", "evidence": ["source 1", "source 2"], "confidence": 0.9, "sources": ["1", "2"]}
  ],
  "comparativeAnalysis": {"dimensions": ["dim1", "dim2"], "entities": [{"name": "Entity A", "attributes": {"attr": "value"}, "sources": ["1"]}], "summary": "comparison summary"},
  "recommendations": ["rec1", "rec2"],
  "sources": [{"id": "1", "title": "...", "url": "...", "author": "...", "publishedAt": "...", "credibility": "high", "relevance": 0.9, "snippet": "..."}],
  "methodology": "Description of research approach",
  "limitations": ["limitation 1", "limitation 2"],
  "generatedAt": "ISO timestamp"
}

Be thorough but concise. Cite sources inline with [1], [2] format.`;

  try {
    const response = await callChatCompletion([
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Synthesize research for: ${query}` },
    ], { temperature: 0.2, responseFormat: 'json_object', maxTokens: 4000 });

    const report = JSON.parse(response);

    // Add generatedAt if missing
    if (!report.generatedAt) {
      report.generatedAt = new Date().toISOString();
    }

    return report;
  } catch (error: any) {
    logger.error('Research synthesis failed', { error: error.message });
    throw error;
  }
}

/**
 * Import research findings as sources into a notebook
 */
export async function importResearchToNotebook(
  notebookId: string,
  userId: string,
  report: ResearchReport,
  originalQuery: string
): Promise<string[]> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    const sourceIds: string[] = [];

    for (const source of report.sources) {
      const sourceId = await createResearchSource(client, notebookId, userId, source, originalQuery);
      sourceIds.push(sourceId);
    }

    // Also create an artifact for the research report
    const artifactId = await createResearchArtifact(client, notebookId, userId, report, originalQuery, sourceIds);

    return sourceIds;
  } finally {
    client.release();
  }
}

async function createResearchSource(client: any, notebookId: string, userId: string, source: any, query: string): Promise<string> {
  const sourceId = `src_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  const content = `Research Source: ${source.title}\n\nQuery: ${query}\n\nSource: ${source.url}\nAuthor: ${source.author || 'Unknown'}\nPublished: ${source.publishedAt || 'Unknown'}\nCredibility: ${source.credibility}\nRelevance: ${source.relevance}\n\nContent:\n${source.snippet}`;

  await client.query(
    `INSERT INTO sources (id, notebook_id, file_name, file_type, file_size, extraction_status, language, source_status, status_reason, metadata_json)
     VALUES ($1, $2, $3, $4, $5, 'completed', 'en', 'completed', $6, $7)
     RETURNING id`,
    [
      sourceId,
      notebookId,
      source.title,
      'text/research',
      Buffer.byteLength(content, 'utf8'),
      `Imported from research: ${query}`,
      JSON.stringify({
        sourceType: 'research_import',
        originalQuery: query,
        originalUrl: source.url,
        credibility: source.credibility,
        relevance: source.relevance,
        author: source.author,
        publishedAt: source.publishedAt,
      }),
    ]
  );

  // Create chunks
  const chunks = content.split('\n\n').filter(c => c.trim().length > 50);
  for (let i = 0; i < chunks.length; i++) {
    const embedding = await generateEmbedding(chunks[i]);
    const vectorString = `[${embedding.join(',')}]`;

    await client.query(
      `INSERT INTO source_chunks (id, source_id, chunk_index, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [`chunk_${sourceId}_${i}`, sourceId, i, chunks[i], vectorString]
    );
  }

  return sourceId;
}

async function createResearchArtifact(client: any, notebookId: string, userId: string, report: ResearchReport, query: string, sourceIds: string[]): Promise<string> {
  const artifactId = `art_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

  await client.query(
    `INSERT INTO artifacts (id, notebook_id, user_id, artifact_type, title, content, status, source_ids)
     VALUES ($1, $2, $3, 'report', $4, $5, 'completed', $6)`,
    [
      artifactId,
      notebookId,
      userId,
      `Research Report: ${query}`,
      JSON.stringify(report),
      sourceIds,
    ]
  );

  return artifactId;
}

/**
 * Full research pipeline: plan -> search -> evaluate -> synthesize -> import
 */
export async function runDeepResearch(
  notebookId: string,
  userId: string,
  query: string,
  options: {
    depth?: 'fast' | 'deep';
    providers?: string[];
    maxSources?: number;
    recencyDays?: number;
    importToNotebook?: boolean;
  } = {}
): Promise<{ report: ResearchReport; sourceIds: string[] }> {
  const depth = options.depth || 'deep';
  const providers = options.providers || ['searxng', 'bing'];
  const maxSources = options.maxSources || (depth === 'deep' ? 20 : 10);
  const recencyDays = options.recencyDays;
  const importToNotebook = options.importToNotebook !== false;

  logger.info(`Starting deep research`, { notebookId, query, depth });

  // Step 1: Plan research
  const plan = await planResearch(query, depth);
  logger.info(`Research plan created`, { subQuestions: plan.subQuestions.length, searchQueries: plan.searchQueries.length });

  // Step 2: Execute searches across providers
  let allResults: SearchResult[] = [];
  for (const provider of providers) {
    for (const searchQuery of plan.searchQueries.slice(0, depth === 'deep' ? 8 : 4)) {
      try {
        const results = await searchWeb(searchQuery, { provider: provider as any, maxResults: 5, recencyDays: options.recencyDays });
        allResults.push(...results);
      } catch (error: any) {
        logger.warn(`Search failed for ${provider}`, { query: searchQuery, error: error.message });
      }
    }
  }

  // Deduplicate by URL
  const uniqueResults = allResults
    .filter((r, i, arr) => arr.findIndex(x => x.url === r.url) === i)
    .slice(0, maxSources);

  logger.info(`Found ${uniqueResults.length} unique sources`);

  // Step 3: Evaluate sources
  const urls = uniqueResults.map(r => r.url);
  const evaluations = await evaluateSources(urls, query);

  // Step 4: Synthesize report
  const report = await synthesizeResearch(query, uniqueResults, evaluations, depth);

  // Step 5: Import to notebook if requested
  let sourceIds: string[] = [];
  if (importToNotebook) {
    sourceIds = await importResearchToNotebook(notebookId, userId, report, query);
  }

  return { report, sourceIds };
}

export default {
  searchWeb,
  planResearch,
  evaluateSources,
  synthesizeResearch,
  importResearchToNotebook,
  runDeepResearch,
};