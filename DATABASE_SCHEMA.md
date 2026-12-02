# SourcePilot Database Schema

## Overview

This document describes the PostgreSQL database schema for SourcePilot. The schema is designed to support multi-tenant notebooks, document ingestion, retrieval-augmented generation (RAG), and learning artifact management.

## Core Tables

### users

```sql
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Store user account information
**Indexes**: email (UNIQUE)
**Relations**: 1 user → many notebooks, conversations

### notebooks

```sql
CREATE TABLE notebooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES users(id),
  name VARCHAR(255) NOT NULL,
  description TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  archived_at TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Group documents and conversations by notebook
**Indexes**: owner_id, owner_id + deleted_at
**Relations**: 1 notebook → many sources, conversations, notes, artifacts, research_jobs, shared_links

### sources

```sql
CREATE TABLE sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  file_name VARCHAR(255) NOT NULL,
  file_type VARCHAR(50),
  file_size INTEGER,
  file_hash VARCHAR(255),
  content_preview TEXT,
  source_status VARCHAR(50) DEFAULT 'completed',
  status_reason TEXT,
  metadata_json JSONB,
  extraction_status VARCHAR(50) DEFAULT 'pending',
  language VARCHAR(50) DEFAULT 'auto',
  detected_language VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Store uploaded documents and imported sources
**Extraction Status**: pending, processing, completed, failed
**Indexes**: notebook_id, file_hash, notebook_id + extraction_status
**Relations**: 1 source → many chunks, citations

### source_chunks

```sql
CREATE TABLE source_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id UUID NOT NULL REFERENCES sources(id),
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  location_metadata JSONB,
  embedding vector(1536),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Store parsed and segmented document content
**Location Metadata Example**:
```json
{
  "page": 5,
  "section": "Introduction",
  "timestamp": "00:05:32",
  "start_offset": 1024,
  "end_offset": 2048
}
```
**Indexes**: source_id, source_id + chunk_index
**Relations**: 1 chunk → many citations, embeddings

### conversations

```sql
CREATE TABLE conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  user_id UUID NOT NULL REFERENCES users(id),
  title VARCHAR(255),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Store chat conversation threads
**Indexes**: notebook_id, user_id, notebook_id + user_id
**Relations**: 1 conversation → many messages

### messages

```sql
CREATE TABLE messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id),
  role VARCHAR(20) NOT NULL,
  content TEXT NOT NULL,
  citations JSONB,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Store individual chat messages
**Role**: user | assistant
**Citations Example**:
```json
[
  {
    "source_id": "uuid",
    "chunk_id": "uuid",
    "passage_text": "...",
    "location": { "page": 5 }
  }
]
```
**Indexes**: conversation_id

### citations

```sql
CREATE TABLE citations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id UUID NOT NULL REFERENCES messages(id),
  source_id UUID NOT NULL REFERENCES sources(id),
  chunk_id UUID NOT NULL REFERENCES source_chunks(id),
  passage_text TEXT,
  location_metadata JSONB,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Store normalized citation data for analysis and verification
**Indexes**: message_id, source_id

### notes

```sql
CREATE TABLE notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  title VARCHAR(255),
  content TEXT,
  tags TEXT[],
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Store user notes and saved AI answers
**Indexes**: notebook_id, tags (GIN)

### artifacts

```sql
CREATE TABLE artifacts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  user_id UUID NOT NULL REFERENCES users(id),
  artifact_type VARCHAR(50),
  title VARCHAR(255),
  content JSONB,
  status VARCHAR(50),
  source_ids UUID[],
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  deleted_at TIMESTAMP
);
```

**Purpose**: Store generated content from Studio (audio, video, mind map, reports, flashcards, quiz, infographic, slide deck)
**Artifact Types**: report, flashcard, quiz, mind_map, infographic, presentation, audio, video, data_table
**Indexes**: notebook_id, artifact_type

### research_jobs

```sql
CREATE TABLE research_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  user_id UUID NOT NULL REFERENCES users(id),
  query TEXT NOT NULL,
  status VARCHAR(50) DEFAULT 'pending',
  results JSONB,
  error TEXT,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Track external research and web search jobs
**Indexes**: notebook_id, status
**Status**: pending, processing, completed, failed

### shared_links

```sql
CREATE TABLE shared_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  created_by_id UUID NOT NULL REFERENCES users(id),
  token VARCHAR(255) UNIQUE NOT NULL,
  expires_at TIMESTAMP,
  access_count INTEGER DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Enable notebook sharing with external users
**Indexes**: token, notebook_id

### notebook_permissions

```sql
CREATE TABLE notebook_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notebook_id UUID NOT NULL REFERENCES notebooks(id),
  user_id UUID NOT NULL REFERENCES users(id),
  role VARCHAR(20) NOT NULL DEFAULT 'viewer',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  revoked_at TIMESTAMP,
  UNIQUE(notebook_id, user_id)
);
```

**Purpose**: Manage collaborative access to notebooks
**Role**: viewer | editor | admin

### audit_logs

```sql
CREATE TABLE audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id),
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50),
  entity_id UUID,
  changes JSONB,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
```

**Purpose**: Audit trail for security and compliance
**Indexes**: user_id, action, created_at (DESC)

## Performance Critical Indexes

```sql
-- Notebook queries
CREATE INDEX IF NOT EXISTS idx_notebooks_owner ON notebooks(owner_id);
CREATE INDEX IF NOT EXISTS idx_notebooks_owner_deleted ON notebooks(owner_id, deleted_at);

-- Source queries
CREATE INDEX IF NOT EXISTS idx_sources_notebook ON sources(notebook_id);
CREATE INDEX IF NOT EXISTS idx_sources_notebook_status ON sources(notebook_id, extraction_status);
CREATE INDEX IF NOT EXISTS idx_sources_hash ON sources(file_hash);

-- Chunk retrieval
CREATE INDEX IF NOT EXISTS idx_chunks_source ON source_chunks(source_id);
CREATE INDEX IF NOT EXISTS idx_chunks_source_index ON source_chunks(source_id, chunk_index);

-- Conversation queries
CREATE INDEX IF NOT EXISTS idx_conversations_notebook ON conversations(notebook_id);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);

-- Message queries
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at DESC);

-- Citation queries
CREATE INDEX IF NOT EXISTS idx_citations_message ON citations(message_id);
CREATE INDEX IF NOT EXISTS idx_citations_source ON citations(source_id);

-- Notes queries
CREATE INDEX IF NOT EXISTS idx_notes_notebook ON notes(notebook_id);
CREATE INDEX IF NOT EXISTS idx_notes_tags ON notes USING GIN(tags);

-- Research job queries
CREATE INDEX IF NOT EXISTS idx_research_jobs_notebook ON research_jobs(notebook_id);
CREATE INDEX IF NOT EXISTS idx_research_jobs_status ON research_jobs(status);

-- Shared links
CREATE INDEX IF NOT EXISTS idx_shared_links_token ON shared_links(token);
CREATE INDEX IF NOT EXISTS idx_shared_links_notebook ON shared_links(notebook_id);

-- Full-text search (when needed)
CREATE INDEX IF NOT EXISTS idx_sources_name_search ON sources USING GIN(to_tsvector('english', file_name));
CREATE INDEX IF NOT EXISTS idx_chunks_content_search ON source_chunks USING GIN(to_tsvector('english', content));
```

### Vector Search Index (pgvector)

```sql
-- Embeddings approximate nearest neighbor search
CREATE INDEX IF NOT EXISTS idx_embeddings_vector ON source_chunks USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);
```

## Soft Deletion

All core entities support soft deletion via `deleted_at` timestamp:

```sql
-- Query active records
SELECT * FROM notebooks WHERE deleted_at IS NULL;

-- Query deleted records
SELECT * FROM notebooks WHERE deleted_at IS NOT NULL;

-- Cascade soft deletion
UPDATE sources SET deleted_at = NOW() WHERE notebook_id = $1 AND deleted_at IS NULL;
UPDATE source_chunks SET deleted_at = NOW() WHERE source_id IN (SELECT id FROM sources WHERE notebook_id = $1);
```

## Data Retention Policies

### Active Data
- Users: indefinite (until account deletion)
- Notebooks: indefinite
- Sources: indefinite
- Chunks: indefinite
- Conversations: indefinite
- Messages: indefinite

### Audit Logs
- Retention: 1 year minimum
- Deletion: After 7 years (configurable)

## Transaction Guarantees

### ACID Compliance
- All writes use transactions
- Foreign key constraints enforced
- Isolation level: READ_COMMITTED (default)

### Long-Running Operations

For operations that might span multiple database calls:

```sql
BEGIN;
  -- Multiple operations
  INSERT INTO sources (...) RETURNING id;
  UPDATE notebooks SET updated_at = NOW() WHERE id = $1;
COMMIT;
```

## Migration Strategy

Migrations are version-controlled in `packages/backend/src/db/init.ts`:

```
001_initial_schema
002_vector_search
003_add_chunk_deleted_at
004_add_source_language
005_add_source_metadata
006_citations_table
007_notes_table
008_artifacts_table
009_research_jobs_table
010_shared_links_table
011_audit_logs_table
012_notebook_permissions_table
013_source_additional_columns
```

Each migration:
1. Creates new tables/indexes
2. Alters existing tables
3. Provides rollback (when possible)
4. Includes data migration if needed

## Performance Tuning

### Query Optimization

```sql
-- Analyze query plans
EXPLAIN ANALYZE SELECT ... FROM source_chunks WHERE source_id = $1;

-- Check index usage
SELECT schemaname, tablename, indexname FROM pg_indexes WHERE tablename = 'source_chunks';

-- Check index size
SELECT indexname, pg_size_pretty(pg_relation_size(indexrelid)) FROM pg_stat_user_indexes;
```

### Vacuum and Analyze

```sql
-- Manual maintenance (automatic by default)
VACUUM ANALYZE source_chunks;
REINDEX TABLE source_chunks;
```

---

For more details on data architecture, see:
- [ARCHITECTURE.md](ARCHITECTURE.md)
- [MASTER_SPECIFICATION.md](MASTER_SPECIFICATION.md)