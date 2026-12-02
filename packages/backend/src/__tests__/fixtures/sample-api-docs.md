# SourcePilot API Reference

## Authentication

All API endpoints (except health checks) require authentication via Bearer token.

```
Authorization: Bearer <jwt_token>
```

## Notebooks

### List Notebooks

```
GET /api/v1/notebooks
```

Response:
```json
[
  {
    "id": "uuid",
    "title": "My Research",
    "description": "Research notes",
    "created_at": "2024-01-15T10:30:00Z",
    "updated_at": "2024-01-20T14:22:00Z"
  }
]
```

### Create Notebook

```
POST /api/v1/notebooks
Content-Type: application/json

{
  "title": "New Notebook",
  "description": "Optional description"
}
```

### Get Notebook

```
GET /api/v1/notebooks/:id
```

### Update Notebook

```
PATCH /api/v1/notebooks/:id
Content-Type: application/json

{
  "title": "Updated Title",
  "description": "Updated description"
}
```

### Delete Notebook

```
DELETE /api/v1/notebooks/:id
```

## Sources

### List Sources

```
GET /api/v1/notebooks/:notebookId/sources
```

### Upload Source

```
POST /api/v1/notebooks/:notebookId/sources
Content-Type: multipart/form-data

file: <binary>
```

Supported formats: PDF, DOCX, TXT, MD, CSV, XLSX, JSON

### Get Source

```
GET /api/v1/notebooks/:notebookId/sources/:sourceId
```

### Delete Source

```
DELETE /api/v1/notebooks/:notebookId/sources/:sourceId
```

## Chat

### List Conversations

```
GET /api/v1/notebooks/:notebookId/chat
```

### Create Conversation

```
POST /api/v1/notebooks/:notebookId/chat
Content-Type: application/json

{
  "title": "Optional title"
}
```

### Get Messages

```
GET /api/v1/notebooks/:notebookId/chat/:conversationId/messages
```

### Send Message (RAG)

```
POST /api/v1/notebooks/:notebookId/chat/:conversationId/messages
Content-Type: application/json

{
  "content": "What is the architecture?",
  "settings": {
    "retrievalLimit": 6,
    "temperature": 0.3,
    "model": "auto"
  }
}
```

### Stream Message (RAG)

```
POST /api/v1/notebooks/:notebookId/chat/:conversationId/messages/stream
Content-Type: application/json

{
  "content": "Explain the RAG pipeline",
  "settings": {
    "retrievalLimit": 10
  }
}
```

Response: Server-Sent Events (SSE)
```
data: {"type": "start", "citations": [...]}

data: {"type": "token", "content": "The"}

data: {"type": "token", "content": " RAG"}

data: {"type": "token", "content": " pipeline"}

data: {"type": "end", "messageId": "uuid", "followUps": [...], "reliability": "high"}
```

### Regenerate Response

```
POST /api/v1/notebooks/:notebookId/chat/:conversationId/messages/:messageId/regenerate
Content-Type: application/json

{
  "settings": {
    "temperature": 0.5
  }
}
```

### Add Feedback

```
POST /api/v1/notebooks/:notebookId/chat/:conversationId/messages/:messageId/feedback
Content-Type: application/json

{
  "rating": "thumbs_up",
  "comment": "Very helpful answer"
}
```

### Branch Conversation

```
POST /api/v1/notebooks/:notebookId/chat/:conversationId/branch
Content-Type: application/json

{
  "branchFromMessageId": "uuid",
  "title": "New Branch"
}
```

## Health

### Liveness

```
GET /api/v1/health/live
```

### Readiness

```
GET /api/v1/health/ready
```

### AI Provider Status

```
GET /api/v1/health/ai
```

### Detailed Health

```
GET /api/v1/health/detailed
```

Response:
```json
{
  "status": "healthy",
  "timestamp": "2024-01-20T14:22:00Z",
  "checks": {
    "database": { "status": "healthy", "connection": "connected" },
    "redis": { "status": "healthy", "connection": "connected" },
    "ai": { "status": "healthy", "provider": "anthropic", "model": "claude-3-5-sonnet" },
    "embedding": { "status": "healthy", "provider": "openai", "model": "text-embedding-3-small" },
    "disk": { "status": "healthy", "percentUsed": 45 }
  },
  "environment": {
    "nodeVersion": "v20.10.0",
    "platform": "linux",
    "uptimeSeconds": 3600,
    "memoryUsage": { "heapUsed": 104857600, "heapTotal": 209715200 }
  }
}
```

## Monitoring (Admin)

### System Info

```
GET /api/v1/monitoring/system
```

### Metrics

```
GET /api/v1/monitoring/metrics?timeRange=1h
```

### Queue Status

```
GET /api/v1/monitoring/queue
```

### Database Stats

```
GET /api/v1/monitoring/database/stats
```

## Error Responses

All errors follow this format:

```json
{
  "error": "Human-readable message",
  "code": "ERROR_CODE",
  "requestId": "uuid",
  "details": {}
}
```

Common codes:
- `VALIDATION_ERROR` (400)
- `AUTH_FAILURE` (401/403)
- `NOT_FOUND` (404)
- `RATE_LIMITED` (429) - includes `Retry-After` header
- `INTERNAL_ERROR` (500)