# SourcePilot Technical Documentation

## Overview

SourcePilot is a local-only reverse-engineering tool with shared CLI/MCP workflows. It provides RAG-based Q&A over technical documents, source code, and multimedia content.

## Architecture

The system follows a layered architecture:

1. **Domain Layer**: Core business logic, entities, and contracts
2. **Provider Adapters**: External service integrations (AI providers, databases)
3. **Application Workflows**: Shared use cases and orchestrations
4. **CLI/MCP Adapters**: User-facing interfaces

## Key Features

### RAG Pipeline

The Retrieval-Augmented Generation pipeline consists of:

| Component | Description |
|-----------|-------------|
| Chunking | Splits documents into overlapping chunks |
| Embedding | Converts text to vector representations |
| Retrieval | Hybrid vector + keyword search with RRF |
| Reranking | Cross-encoder reranking for precision |
| Generation | LLM-based answer generation with citations |

### AI Providers

Supported providers:
- **Anthropic**: Claude models via native API
- **OpenAI**: GPT models via OpenAI API
- **Ollama**: Local models via OpenAI-compatible endpoint
- **OmniRoute**: Multi-provider routing
- **NVIDIA**: Nemotron and embedding models
- **Gemini**: Google's models via OpenAI-compatible endpoint

## Configuration

Environment variables for configuration:

```bash
# AI Provider
AI_PROVIDER=anthropic
AI_MODEL=claude-3-5-sonnet-20241022
ANTHROPIC_API_KEY=sk-ant-...

# Database
DATABASE_URL=postgresql://user:pass@localhost:5432/sourcepilot

# Server
PORT=3010
NODE_ENV=development
```

## Code Example: RAG Search

```typescript
async function searchRelevantChunks(
  client: PoolClient,
  notebookId: string,
  query: string,
  limit: number = 6
): Promise<SearchResult[]> {
  // Vector search
  const vectorResults = await searchVectorChunks(client, notebookId, query, limit * 2);
  
  // Keyword search
  const keywordResults = await searchKeywordChunks(client, notebookId, query, limit * 2);
  
  // Hybrid RRF fusion
  const hybridResults = fuseResults(vectorResults, keywordResults, limit);
  
  // Cross-encoder reranking
  return await rerankChunks(query, hybridResults, limit);
}
```

## API Endpoints

### Health Checks

| Endpoint | Description |
|----------|-------------|
| `/api/v1/health/live` | Liveness probe |
| `/api/v1/health/ready` | Readiness probe |
| `/api/v1/health/ai` | AI provider status |
| `/api/v1/health/detailed` | Comprehensive health |

### Chat

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/v1/notebooks/:id/chat` | GET | List conversations |
| `/api/v1/notebooks/:id/chat` | POST | Create conversation |
| `/api/v1/notebooks/:id/chat/:convoId/messages` | POST | Send message (RAG) |
| `/api/v1/notebooks/:id/chat/:convoId/messages/stream` | POST | Streaming RAG |

## Error Codes

Standardized error codes:

- `VALIDATION_ERROR` - Request validation failed (400)
- `AUTH_FAILURE` - Authentication failed (401)
- `NOT_FOUND` - Resource not found (404)
- `RATE_LIMITED` - Rate limit exceeded (429)
- `INTERNAL_ERROR` - Server error (500)

## Rate Limiting

Per-user rate limits:
- Chat endpoints: 10 requests/minute
- General API: 100 requests/15 minutes (IP-based)

## Testing

Run tests with:

```bash
npm run test:qa           # Quality assurance tests
npm run test:benchmark    # Performance benchmarks
npm run test:retrieval    # Retrieval quality tests
npm run test:answer-quality  # Answer quality tests
npm run test:provider-dashboard  # Provider performance
```