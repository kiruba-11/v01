# SourcePilot Question-to-Answer Pipeline Architecture Audit

## Executive Summary

This audit traces the complete request flow from frontend user question through the RAG pipeline to AI response and back to frontend rendering. The system implements a solid Retrieval-Augmented Generation (RAG) architecture with multi-provider AI support, vector search, and comprehensive citation tracking. However, several critical gaps exist around streaming, markdown rendering, conversation history management, and production hardening.

---

## 1. Complete Request Flow Diagram

```
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                    FRONTEND (React + Vite)                                      │
├─────────────────────────────────────────────────────────────────────────────────────────────────┤
│  NotebookPage.tsx                                                                               │
│  ├── Left Panel: SourceUpload + SourceList (sources)                                            │
│  ├── Center Panel: ChatPanel (chat) OR NotesPanel (notes)                                       │
│  └── Right Panel: StudioPanel (studio artifacts)                                                │
│                                                                                                 │
│  ChatPanel.tsx ──► handleSendMessage()                                                          │
│    │                                                                                             │
│    ▼                                                                                             │
│  POST /api/notebooks/:notebookId/chat/:conversationId/messages                                   │
│    │  - content: user question                                                                   │
│    │  - settings: { responseStyle, responseLength, outputFormat, customInstructions }          │
│    │  - images: optional multimodal images                                                      │
│    ▼                                                                                             │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
                                              │
                                              ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                    BACKEND (Express.js + TypeScript)                            │
├─────────────────────────────────────────────────────────────────────────────────────────────────┤
│  routes/chat.ts ──► POST /:conversationId/messages                                              │
│    │                                                                                             │
│    ├── Verify notebook ownership & conversation access                                           │
│    ├── Fetch conversation history (last 10 turns for context)                                   │
│    ├── Save user message to DB                                                                   │
│    │                                                                                             │
│    ▼                                                                                             │
│  services/rag.ts ──► searchRelevantChunks(client, notebookId, query, 6)                        │
│    │                                                                                             │
│    ├── generateEmbedding(query) ──► services/ai/aiClient.ts                                    │
│    │    ├── resolveAIConfig('embedding') ──► services/ai/config.ts                              │
│    │    │   - Auto-detects provider from env (ANTHROPIC_API_KEY, OPENAI_API_KEY, etc.)          │
│    │    │   - Falls back to OmniRoute / pseudo-embeddings                                       │
│    │    └── Calls embeddings API (OpenAI-compatible) or pseudo-embedding fallback              │
│    │                                                                                             │
│    ├── Vector search (pgvector):                                                                 │
│    │    SELECT ... FROM source_chunks sc JOIN sources s ...                                      │
│    │    ORDER BY sc.embedding <=> $1::vector ASC LIMIT 6                                        │
│    │    (fallback: keyword ILIKE search → ultimate fallback: first N chunks)                   │
│    │                                                                                             │
│    └── Deduplicate by source_id + content                                                         │
│    │                                                                                             │
│    ▼                                                                                             │
│  services/rag.ts ──► generateRagAnswer(query, chunks, history, settings)                        │
│    │                                                                                             │
│    ├── Build citations array from chunks (sourceId, fileName, snippet, location)                │
│    ├── Build context text with source headers [Source N: filename (Page/Timestamp)]             │
│    ├── Build dynamic system prompt:                                                             │
│    │   - Base RAG guidelines (citations, continuity, no fabrication)                            │
│    │   - Style prompt (academic/analytical/beginner-friendly/concise/technical)                 │
│    │   - Length prompt (short/medium/detailed)                                                  │
│    │   - Format prompt (explanation/checklist/table/tutorial/interview/troubleshooting)        │
│    │   - Custom instructions + audience level                                                    │
│    ├── Compose messages: [system, ...history.slice(-10), user_query]                           │
│    ├── Adjust maxTokens by length (800/1500/2500)                                               │
│    │                                                                                             │
│    ▼                                                                                             │
│  services/ai/aiClient.ts ──► callChatCompletion(messages, options)                              │
│    │                                                                                             │
│    ├── resolveAIConfig('chat') ──► provider config                                              │
│    ├── Route to provider:                                                                        │
│    │   - Anthropic native: /messages endpoint with system param                                 │
│    │   - OpenAI-compatible: /chat/completions (OmniRoute, Ollama, OpenAI, NVIDIA, etc.)       │
│    │   - Response format support (json_object)                                                  │
│    └── Return AI response text                                                                   │
│    │                                                                                             │
│    ▼                                                                                             │
│  Back in generateRagAnswer:                                                                      │
│    ├── On success: return { answer, citations }                                                 │
│    └── On failure: Fallback to snippet-based answer with citations                              │
│    │                                                                                             │
│    ▼                                                                                             │
│  Back in chat.ts route:                                                                          │
│    ├── Save assistant message to DB (with citations JSONB)                                      │
│    ├── storeCitations() ──► INSERT INTO citations table (normalized)                            │
│    ├── Update conversation updated_at                                                            │
│    └── Return assistant message to frontend                                                      │
│                                                                                                 │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
                                              │
                                              ▼
┌─────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                    FRONTEND RESPONSE HANDLING                                   │
├─────────────────────────────────────────────────────────────────────────────────────────────────┤
│  ChatPanel.tsx ──► handleSendMessage() continuation                                             │
│    │                                                                                             │
│    ├── setMessages(prev => [...prev, res.data])                                                 │
│    │   - res.data includes: id, role, content, citations[], created_at                          │
│    │                                                                                             │
│    ▼                                                                                             │
│  Render in messages.map():                                                                       │
│    ├── User messages: aligned right, accent background                                          │
│    ├── Assistant messages: aligned left, tertiary background                                    │
│    ├── Content: rendered as raw text (whiteSpace: pre-wrap) — NO MARKDOWN                       │
│    ├── Citations: displayed as "Sources: fileName1, fileName2" (inline, not clickable)         │
│    └── Loading state: "Thinking and analyzing sources..."                                       │
│                                                                                                 │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 2. What Works Well

### 2.1 Core RAG Pipeline
- ✅ **Multi-strategy retrieval**: Vector similarity (pgvector) → keyword fallback → first-N fallback
- ✅ **Deduplication**: Content+source based deduplication prevents duplicate context
- ✅ **Citation system**: Full citation tracking with normalized `citations` table + JSONB in messages
- ✅ **Context construction**: Proper source headers with page/timestamp metadata
- ✅ **Conversation history**: Last 10 turns included for continuity
- ✅ **Dynamic system prompts**: Style, length, format, audience, and custom instructions all supported

### 2.2 AI Provider Abstraction
- ✅ **Multi-provider support**: Anthropic (native), OpenAI-compatible (OmniRoute, Ollama, Groq, NVIDIA, DeepSeek, Gemini, custom)
- ✅ **Auto-detection**: Provider resolved from env vars with sensible fallbacks
- ✅ **Separate configs for chat vs embedding**: Different models per purpose
- ✅ **Graceful degradation**: Pseudo-embeddings when real providers unavailable

### 2.3 Database & Persistence
- ✅ **Complete schema**: Users, notebooks, sources, chunks, conversations, messages, citations
- ✅ **Soft deletes**: Consistent `deleted_at` pattern across entities
- ✅ **Indexes**: Proper indexes for notebook_id, source_id, conversation_id, vector search
- ✅ **Migrations**: Version-controlled in `db/init.ts` with graceful pgvector handling

### 2.4 Frontend Architecture
- ✅ **Three-panel layout**: Sources (left), Chat/Notes (center), Studio (right)
- ✅ **React Query**: Server state management with invalidation
- ✅ **Zustand**: Auth state management
- ✅ **Optimistic UI**: User message appears immediately before server response
- ✅ **Multi-language Studio**: 10 languages supported for artifact generation

### 2.5 Advanced Features
- ✅ **Conversation branching**: Fork from any message
- ✅ **Message feedback**: Thumbs up/down with comments
- ✅ **Source inspection**: View full source content and chunks
- ✅ **Deep Read**: YouTube video transcription + visual frame analysis (yt-dlp, faster-whisper, tesseract)
- ✅ **Research pipeline**: Plan → Search → Evaluate → Synthesize → Import

---

## 3. What's Missing / Broken (Gap Analysis)

### 3.1 Critical Gaps

| Gap | Impact | Location |
|-----|--------|----------|
| **No streaming responses** | Poor UX for long answers; users wait 10-30s with only "Thinking..." | `aiClient.ts`, `chat.ts`, `ChatPanel.tsx` |
| **No Markdown rendering** | AI responses with code blocks, tables, lists render as raw text | `ChatPanel.tsx` (line 174: `whiteSpace: pre-wrap`) |
| **No syntax highlighting** | Code blocks unreadable | Frontend dependencies missing |
| **Citations not clickable** | Cannot navigate to source context from chat | `ChatPanel.tsx` line 177 |
| **No conversation history truncation/summarization** | Context window overflow risk with long conversations | `rag.ts` line 216: `history.slice(-10)` only |

### 3.2 High-Priority Gaps

| Gap | Impact | Location |
|-----|--------|----------|
| **No reranking** | Retrieved chunks may not be optimally ordered | `rag.ts` `searchRelevantChunks` |
| **No hybrid search** | Vector + keyword not combined (only fallback) | `rag.ts` lines 77-131 |
| **Fixed 6-chunk limit** | Not configurable; may be too few/many | `chat.ts` line 171 |
| **No token budget management** | Context may exceed model limits | `rag.ts` lines 220-223 |
| **Pseudo-embeddings by default** | Poor retrieval quality without real embedding provider | `aiClient.ts` lines 87-125 |
| **Settings not passed from frontend** | `settings` object in chat request but UI lacks controls | `ChatPanel.tsx` line 93-94 |

### 3.3 Medium-Priority Gaps

| Gap | Impact | Location |
|-----|--------|----------|
| **No citation detail modal** | Can't view full source snippet from chat | Frontend missing |
| **No message regeneration UI** | Backend supports it (`/regenerate`) but no frontend button | `ChatPanel.tsx` |
| **No conversation title auto-generation** | Titles stay "New Research Chat" | `chat.ts` line 55 |
| **Source upload progress** | No progress indicator during processing | `SourceUpload.tsx` |
| **No error boundary for AI failures** | Generic "Failed to generate response" | `ChatPanel.tsx` line 100 |
| **Studio artifacts not persisted to chat** | Generated artifacts exist in isolation | `StudioPanel.tsx` |
| **No WebSocket/SSE for real-time updates** | Polling required for job status | `research.ts`, `sourceRefresh.ts` |

### 3.4 Low-Priority / Technical Debt

| Gap | Impact | Location |
|-----|--------|----------|
| **Citation format inconsistent** | `fileName` includes timestamp inline vs structured `location` | `rag.ts` lines 160-178 |
| **Hardcoded model fallbacks** | 'gpt-3.5-turbo', 'llama3' may be outdated | `config.ts` |
| **No request/response logging for debugging** | Hard to trace production issues | `aiClient.ts` |
| **Duplicate AI config logic** | `aiProvider.ts` and `config.ts` overlap | Both files |
| **No API versioning** | Breaking changes risk | All routes |

---

## 4. Priority Recommendations by Roadmap Phase

### Phase 1: Core Chat UX (Week 1-2) — **HIGHEST PRIORITY**

| # | Task | Effort | Files to Modify |
|---|------|--------|-----------------|
| 1 | **Add streaming (SSE) support** | High | `aiClient.ts` (streaming fetch), `chat.ts` (SSE response), `ChatPanel.tsx` (EventSource) |
| 2 | **Add Markdown rendering** | Medium | `ChatPanel.tsx` (add `react-markdown` + `remark-gfm`), `package.json` |
| 3 | **Add syntax highlighting** | Medium | `ChatPanel.tsx` (add `react-syntax-highlighter`), `package.json` |
| 4 | **Make citations clickable** | Low | `ChatPanel.tsx` (citation chips with onClick → source detail modal) |
| 5 | **Add conversation history token budget** | Medium | `rag.ts` (truncate/summarize history to fit maxTokens) |
| 6 | **Expose settings UI in ChatPanel** | Medium | `ChatPanel.tsx` (style/length/format selectors), pass to API |

### Phase 2: Retrieval Quality (Week 3-4)

| # | Task | Effort | Files to Modify |
|---|------|--------|-----------------|
| 7 | **Implement hybrid search** | High | `rag.ts` (combine vector + keyword with RRF) |
| 8 | **Add cross-encoder reranking** | High | `rag.ts` (new rerank step), `aiClient.ts` (rerank API) |
| 9 | **Make chunk limit configurable** | Low | `chat.ts` (req.body.limit), `rag.ts` (param) |
| 10 | **Add token-aware context assembly** | Medium | `rag.ts` (count tokens, fit within budget) |
| 11 | **Fix pseudo-embedding default** | Medium | `config.ts` (require real provider or explicit opt-in) |
| 12 | **Add retrieval logging/debug endpoint** | Low | New route `/debug/retrieval` |

### Phase 3: Conversation & Citation UX (Week 5-6)

| # | Task | Effort | Files to Modify |
|---|------|--------|-----------------|
| 13 | **Citation detail modal** | Medium | New `CitationModal.tsx`, `ChatPanel.tsx` integration |
| 14 | **Message regeneration button** | Low | `ChatPanel.tsx` (call `/regenerate`), loading state |
| 15 | **Auto-generate conversation titles** | Low | `chat.ts` (after first assistant response, call AI for title) |
| 16 | **Conversation summarization for long history** | Medium | `rag.ts` (summarize older turns, keep recent verbatim) |
| 17 | **Export conversation (MD/PDF)** | Medium | New export route, `ChatPanel.tsx` button |

### Phase 4: Production Hardening (Week 7-8)

| # | Task | Effort | Files to Modify |
|---|------|--------|-----------------|
| 18 | **Unify AI config** | Medium | Merge `aiProvider.ts` → `config.ts`, remove duplicate |
| 19 | **Add request/response logging** | Low | `aiClient.ts` (log prompts, responses, timing) |
| 20 | **API versioning** | Medium | Route prefix `/api/v1/`, version header |
| 21 | **Rate limiting per user** | Medium | `middleware/rateLimit.ts`, apply to chat routes |
| 22 | **Health check endpoints** | Low | `/health/live`, `/health/ready` (already in `health.ts`) |
| 23 | **Structured error codes** | Low | Standardize error responses across routes |

### Phase 5: Advanced Features (Week 9+)

| # | Task | Effort | Files to Modify |
|---|------|--------|-----------------|
| 24 | **WebSocket for real-time job updates** | High | `jobQueue.ts`, `research.ts`, `sourceRefresh.ts`, frontend hooks |
| 25 | **Multi-modal chat (images)** | Medium | `ChatPanel.tsx` (image upload), `aiClient.ts` (vision models) |
| 26 | **Studio → Chat integration** | Medium | `StudioPanel.tsx` (send artifact to chat), `ChatPanel.tsx` (render) |
| 27 | **Conversation sharing/public links** | Medium | `sharing.ts`, new frontend page |
| 28 | **Collaborative editing (Yjs/Automerge)** | High | New collaboration service, `NotesPanel.tsx` |

---

## 5. Specific Code Locations for Quick Wins

### Immediate Fixes (< 1 hour each)

1. **ChatPanel.tsx line 93-94**: Add settings to API call
   ```typescript
   // Currently: only content sent
   const res = await api.post(`/notebooks/${notebookId}/chat/${activeConvoId}/messages`, {
     content: userQuery,
     // ADD: settings: getCurrentSettings()
   });
   ```

2. **ChatPanel.tsx line 174**: Add Markdown rendering
   ```tsx
   // Replace: <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
   // With: <Markdown>{m.content}</Markdown> (after npm i react-markdown remark-gfm)
   ```

3. **ChatPanel.tsx line 177**: Make citations clickable
   ```tsx
   // Replace: <strong>Sources:</strong> {m.citations.map((cit: any) => cit.fileName).join(', ')}
   // With: citation chips with onClick handlers
   ```

4. **rag.ts line 216**: Better history management
   ```typescript
   // Replace: ...history.slice(-10)
   // With: truncateHistoryToTokenBudget(history, maxTokens - estimatedContextTokens)
   ```

5. **config.ts**: Remove pseudo-embedding default
   ```typescript
   // Require real embedding provider or explicit ENABLE_PSEUDO_EMBEDDINGS=true
   ```

---

## 6. Architecture Decision Records Needed

Before implementing Phase 1-2, the team should decide:

1. **Streaming protocol**: SSE vs WebSocket vs Server-Sent Events with fetch streams?
2. **Markdown parser**: `react-markdown` vs `marked` vs custom?
3. **Reranking approach**: Cross-encoder (local) vs Cohere rerank API vs LLM-based?
4. **Token counting**: `tiktoken` (approx) vs provider-specific?
5. **Citation UX**: Inline numbers [1] vs sidebar vs hover cards?

---

## 7. Testing Gaps

| Test Type | Current State | Needed |
|-----------|---------------|--------|
| Unit: `searchRelevantChunks` | ❌ | Mock pgvector, test fallbacks |
| Unit: `generateRagAnswer` | ❌ | Mock AI, test citation mapping |
| Integration: Chat flow | ❌ | Full E2E with test DB |
| Streaming | ❌ | New test suite |
| Citation accuracy | ❌ | Golden set of Q&A with expected citations |
| Provider failover | ❌ | Test Anthropic → OpenAI-compatible fallback |

---

## 8. Summary

The SourcePilot Q&A pipeline has **strong foundations** (multi-provider AI, vector search, citations, conversation branching) but **critical UX gaps** (no streaming, no Markdown, non-clickable citations). The backend is production-ready for non-streaming use cases; the frontend needs significant polish for a competitive chat experience.

**Recommended immediate focus**: Phase 1 (streaming + Markdown + clickable citations) will deliver 80% of perceived quality improvement with ~2 weeks of work.

---

*Report generated: 2026-11-29*
*Repository: /home/kiruba/Data/REA/v01*
*Audited files: 20+ backend routes/services, 5+ frontend components*