import { Pool } from 'pg';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('database');

let pool: Pool | null = null;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
    });

    pool.on('error', (err) => {
      logger.error('Unexpected error on idle client', { error: err.message });
    });
  }

  return pool;
}

export async function initializeDatabase() {
  const p = getPool();

  // Test connection
  const client = await p.connect();
  try {
    await client.query('SELECT NOW()');
    logger.info('Database connection successful');
  } finally {
    client.release();
  }

  // Run migrations
  await runMigrations();
}

async function runMigrations() {
  const p = getPool();
  const client = await p.connect();

  try {
    // Create migrations table if not exists
    await client.query(`
      CREATE TABLE IF NOT EXISTS migrations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) UNIQUE NOT NULL,
        executed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Get list of executed migrations
    const result = await client.query('SELECT name FROM migrations ORDER BY id');
    const executedMigrations = new Set(result.rows.map(r => r.name));

    // Recover installations that previously recorded vector setup in fallback mode.
    if (executedMigrations.has('002_vector_search')) {
      const vectorColumn = await client.query(`
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('source_chunks') AND attname = 'embedding' AND NOT attisdropped
      `);
      if (!vectorColumn.rowCount) executedMigrations.delete('002_vector_search');
    }

    // List of migrations to run
    const migrations = [
      { name: '001_initial_schema', fn: createInitialSchema },
      { name: '002_vector_search', fn: createVectorSchema },
      { name: '003_add_chunk_deleted_at', fn: addChunkDeletedAtColumn },
      { name: '004_add_source_language', fn: addSourceLanguageColumns },
      { name: '005_add_source_metadata', fn: addSourceMetadataColumns },
      { name: '006_citations_table', fn: addCitationsTable },
      { name: '007_notes_table', fn: addNotesTable },
      { name: '008_artifacts_table', fn: addArtifactsTable },
      { name: '009_research_jobs_table', fn: addResearchJobsTable },
      { name: '010_shared_links_table', fn: addSharedLinksTable },
      { name: '011_audit_logs_table', fn: addAuditLogsTable },
      { name: '012_notebook_permissions_table', fn: addNotebookPermissionsTable },
      { name: '013_source_additional_columns', fn: addSourceAdditionalColumns },
      { name: '014_message_feedback_columns', fn: addMessageFeedbackColumns },
      { name: '015_conversation_branching_columns', fn: addConversationBranchingColumns },
      { name: '016_source_inspection_table', fn: addSourceInspectionTable },
      { name: '017_source_refresh_table', fn: addSourceRefreshTable },
      { name: '018_flashcard_progress_table', fn: addFlashcardProgressTable },
      { name: '019_quiz_attempt_table', fn: addQuizAttemptTable },
      { name: '020_export_job_table', fn: addExportJobTable },
      { name: '021_learning_progress_table', fn: addLearningProgressTable },
      { name: '022_media_generation_table', fn: addMediaGenerationTable },
      { name: '023_image_generation_table', fn: addImageGenerationTable },
      { name: '024_comments_table', fn: addCommentsTable },
      { name: '025_activity_events_table', fn: addActivityEventsTable },
      { name: '026_user_presence_table', fn: addUserPresenceTable },
      { name: '027_teams_tables', fn: addTeamsTables },
      { name: '028_security_events_table', fn: addSecurityEventsTable },
      { name: '029_conversation_shares_table', fn: addConversationSharesTable },
      { name: '030_message_followup_columns', fn: addMessageFollowUpColumns },
      { name: 'upload_file_type_text', fn: async (client: any) => {
        await client.query('ALTER TABLE sources ALTER COLUMN file_type TYPE TEXT');
      } },
      { name: 'source_display_name', fn: async (client: any) => {
        await client.query('ALTER TABLE sources ADD COLUMN IF NOT EXISTS display_name VARCHAR(255)');
      } },
      { name: '031_auth_sessions', fn: addAuthSessions },
      { name: 'shared_link_role', fn: async (client: any) => {
        await client.query("ALTER TABLE shared_links ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'viewer'");
      } },
    ];

    for (const migration of migrations) {
      if (!executedMigrations.has(migration.name)) {
        logger.info(`Running migration: ${migration.name}`);
        try {
          await migration.fn(client);
          await client.query('INSERT INTO migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING', [migration.name]);
          logger.info(`Completed migration: ${migration.name}`);
        } catch (migError: any) {
          logger.warn(`Migration ${migration.name} note: ${migError.message}`);
          // If vector extension isn't installed in postgres container yet, log and continue gracefully
          if (migration.name === '002_vector_search') {
            logger.warn('pgvector extension may not be installed in PostgreSQL; vector search will operate in fallback mode.');
          } else {
            throw migError;
          }
        }
      }
    }
  } finally {
    client.release();
  }
}

async function createInitialSchema(client: any) {
  // Users table
  await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      name VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);

  // Notebooks table
  await client.query(`
    CREATE TABLE IF NOT EXISTS notebooks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_id UUID NOT NULL REFERENCES users(id),
      name VARCHAR(255) NOT NULL,
      description TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      archived_at TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);

  // Sources table
  await client.query(`
    CREATE TABLE IF NOT EXISTS sources (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      file_name VARCHAR(255) NOT NULL,
      file_type VARCHAR(50),
      file_size INTEGER,
      file_hash VARCHAR(255),
      content_preview TEXT,
      extraction_status VARCHAR(50) DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);

  // Source chunks table
  await client.query(`
    CREATE TABLE IF NOT EXISTS source_chunks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source_id UUID NOT NULL REFERENCES sources(id),
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      location_metadata JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);

  // Conversations table
  await client.query(`
    CREATE TABLE IF NOT EXISTS conversations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      user_id UUID NOT NULL REFERENCES users(id),
      title VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Messages table
  await client.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id UUID NOT NULL REFERENCES conversations(id),
      role VARCHAR(20) NOT NULL,
      content TEXT NOT NULL,
      citations JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Indexes for better query performance
  await client.query('CREATE INDEX IF NOT EXISTS idx_notebooks_owner ON notebooks(owner_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_sources_notebook ON sources(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_chunks_source ON source_chunks(source_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_conversations_notebook ON conversations(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id)');
}

async function createVectorSchema(client: any) {
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
  await client.query('ALTER TABLE source_chunks ADD COLUMN IF NOT EXISTS embedding vector(1536)');
}

async function addChunkDeletedAtColumn(client: any) {
  await client.query('ALTER TABLE source_chunks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP');
}

async function addSourceLanguageColumns(client: any) {
  await client.query(`
    ALTER TABLE sources
    ADD COLUMN IF NOT EXISTS language VARCHAR(50) DEFAULT 'auto',
    ADD COLUMN IF NOT EXISTS detected_language VARCHAR(50)
  `);
}

async function addSourceMetadataColumns(client: any) {
  await client.query(`
    ALTER TABLE sources
    ADD COLUMN IF NOT EXISTS source_status VARCHAR(50) DEFAULT 'completed',
    ADD COLUMN IF NOT EXISTS status_reason TEXT,
    ADD COLUMN IF NOT EXISTS metadata_json JSONB
  `);
}

async function addMessageFeedbackColumns(client: any) {
  await client.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS images JSONB,
    ADD COLUMN IF NOT EXISTS settings JSONB,
    ADD COLUMN IF NOT EXISTS feedback JSONB,
    ADD COLUMN IF NOT EXISTS feedback_comment TEXT,
    ADD COLUMN IF NOT EXISTS feedback_at TIMESTAMP
  `);
}

async function addMessageFollowUpColumns(client: any) {
  await client.query(`
    ALTER TABLE messages
    ADD COLUMN IF NOT EXISTS follow_ups JSONB,
    ADD COLUMN IF NOT EXISTS reliability VARCHAR(20)
  `);
}

async function addConversationBranchingColumns(client: any) {
  await client.query(`
    ALTER TABLE conversations
    ADD COLUMN IF NOT EXISTS parent_conversation_id UUID REFERENCES conversations(id),
    ADD COLUMN IF NOT EXISTS branched_from_message_id UUID REFERENCES messages(id)
  `);
}

async function addCitationsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS citations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      message_id UUID NOT NULL REFERENCES messages(id),
      source_id UUID NOT NULL REFERENCES sources(id),
      chunk_id UUID NOT NULL REFERENCES source_chunks(id),
      passage_text TEXT,
      location_metadata JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_citations_message ON citations(message_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_citations_source ON citations(source_id)');
}

async function addNotesTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS notes (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      title VARCHAR(255),
      content TEXT,
      tags TEXT[],
      source_ids UUID[], -- Reference to sources used
      message_id UUID REFERENCES messages(id), -- If saved from chat answer
      is_pinned BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_notes_notebook ON notes(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_notes_tags ON notes USING GIN(tags)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_notes_pinned ON notes(is_pinned)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_notes_message ON notes(message_id)');
}

async function addSourceInspectionTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS source_inspections (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source_id UUID NOT NULL REFERENCES sources(id),
      user_id UUID NOT NULL REFERENCES users(id),
      inspection_data JSONB, -- Extracted entities, summary, structure
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_source_inspections_source ON source_inspections(source_id)');
}

async function addSourceRefreshTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS source_refresh_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      source_id UUID NOT NULL REFERENCES sources(id),
      user_id UUID NOT NULL REFERENCES users(id),
      status VARCHAR(50) DEFAULT 'pending',
      error TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_source_refresh_source ON source_refresh_jobs(source_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_source_refresh_status ON source_refresh_jobs(status)');
}

async function addFlashcardProgressTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS flashcard_progress (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      flashcard_id UUID NOT NULL, -- References artifact of type 'flashcard'
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      ease_factor DECIMAL(3,2) DEFAULT 2.5,
      interval_days INTEGER DEFAULT 0,
      repetitions INTEGER DEFAULT 0,
      next_review TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_reviewed TIMESTAMP,
      last_rating INTEGER, -- 0=again, 1=hard, 2=good, 3=easy
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, flashcard_id)
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_flashcard_progress_user ON flashcard_progress(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_flashcard_progress_due ON flashcard_progress(next_review)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_flashcard_progress_notebook ON flashcard_progress(notebook_id)');
}

async function addQuizAttemptTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      quiz_id UUID NOT NULL, -- References artifact of type 'quiz'
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      answers JSONB, -- {questionIndex: answer}
      score DECIMAL(5,2), -- Percentage score
      correct_count INTEGER,
      total_questions INTEGER,
      time_spent_seconds INTEGER,
      status VARCHAR(20) DEFAULT 'in_progress', -- in_progress, completed, abandoned
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user ON quiz_attempts(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz ON quiz_attempts(quiz_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_quiz_attempts_notebook ON quiz_attempts(notebook_id)');
}

async function addExportJobTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS export_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      artifact_id UUID, -- Optional: export specific artifact
      export_type VARCHAR(50), -- pdf, docx, markdown, json, html, anki, csv
      scope VARCHAR(50), -- notebook, artifact, conversation, sources
      status VARCHAR(50) DEFAULT 'pending',
      file_path TEXT,
      file_size INTEGER,
      error TEXT,
      options JSONB, -- Export options (theme, include citations, etc.)
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_export_jobs_user ON export_jobs(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_export_jobs_notebook ON export_jobs(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_export_jobs_status ON export_jobs(status)');
}

async function addLearningProgressTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS learning_progress (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      metric_type VARCHAR(50), -- study_time_minutes, flashcards_reviewed, quizzes_completed, sources_read
      value DECIMAL(10,2),
      recorded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_learning_progress_user ON learning_progress(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_learning_progress_notebook ON learning_progress(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_learning_progress_type ON learning_progress(metric_type)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_learning_progress_date ON learning_progress(recorded_at)');
}

async function addMediaGenerationTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS media_generation_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      artifact_id UUID REFERENCES artifacts(id), -- Links to artifact when complete
      media_type VARCHAR(50), -- audio, video, image
      provider VARCHAR(50), -- elevenlabs, openai-tts, replicate, fal, etc.
      model VARCHAR(100),
      input_text TEXT,
      input_images JSONB, -- For video/image generation
      voice_id VARCHAR(100), -- For TTS
      voice_settings JSONB, -- stability, similarity_boost, etc.
      status VARCHAR(50) DEFAULT 'pending', -- pending, processing, completed, failed
      output_url TEXT,
      output_path TEXT,
      duration_seconds DECIMAL(10,2),
      file_size_bytes BIGINT,
      error TEXT,
      options JSONB, -- Additional provider-specific options
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      started_at TIMESTAMP,
      completed_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_media_jobs_user ON media_generation_jobs(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_media_jobs_notebook ON media_generation_jobs(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_media_jobs_status ON media_generation_jobs(status)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_media_jobs_type ON media_generation_jobs(media_type)');
}

async function addImageGenerationTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS image_generations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      prompt TEXT NOT NULL,
      negative_prompt TEXT,
      provider VARCHAR(50), -- replicate, fal, openai, stability
      model VARCHAR(100),
      width INTEGER,
      height INTEGER,
      steps INTEGER,
      cfg_scale DECIMAL(4,2),
      seed BIGINT,
      sampler VARCHAR(50),
      status VARCHAR(50) DEFAULT 'pending',
      image_urls TEXT[],
      image_paths TEXT[],
      error TEXT,
      options JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_image_gen_user ON image_generations(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_image_gen_notebook ON image_generations(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_image_gen_status ON image_generations(status)');
}

async function addCommentsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS comments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      entity_type VARCHAR(50) NOT NULL,
      entity_id UUID NOT NULL,
      user_id UUID NOT NULL REFERENCES users(id),
      parent_id UUID REFERENCES comments(id),
      content TEXT NOT NULL,
      mentions UUID[],
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      deleted_at TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_comments_entity ON comments(entity_type, entity_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_comments_user ON comments(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_comments_parent ON comments(parent_id)');
}

async function addActivityEventsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS activity_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      user_id UUID NOT NULL REFERENCES users(id),
      action VARCHAR(100) NOT NULL,
      entity_type VARCHAR(50) NOT NULL,
      entity_id UUID NOT NULL,
      metadata JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_activity_notebook ON activity_events(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_events(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_events(created_at DESC)');
}

async function addUserPresenceTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS user_presence (
      user_id UUID NOT NULL REFERENCES users(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      entity_type VARCHAR(50),
      entity_id UUID,
      cursor_position JSONB,
      selection JSONB,
      last_active TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      status VARCHAR(20) DEFAULT 'active',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, notebook_id, entity_type, entity_id)
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_presence_notebook ON user_presence(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_presence_last_active ON user_presence(last_active)');
}

async function addTeamsTables(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS teams (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL,
      description TEXT,
      owner_id UUID NOT NULL REFERENCES users(id),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS team_members (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      team_id UUID NOT NULL REFERENCES teams(id),
      user_id UUID NOT NULL REFERENCES users(id),
      role VARCHAR(20) NOT NULL DEFAULT 'member',
      joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(team_id, user_id)
    )
  `);

  await client.query(`
    CREATE TABLE IF NOT EXISTS team_notebooks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      team_id UUID NOT NULL REFERENCES teams(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      added_by UUID NOT NULL REFERENCES users(id),
      added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(team_id, notebook_id)
    )
  `);

  await client.query('CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_team_notebooks_team ON team_notebooks(team_id)');
}

async function addSecurityEventsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS security_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID REFERENCES users(id),
      ip INET NOT NULL,
      user_agent TEXT,
      event_type VARCHAR(100) NOT NULL,
      severity VARCHAR(20) NOT NULL,
      details JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_security_events_user ON security_events(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_security_events_type ON security_events(event_type)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_security_events_severity ON security_events(severity)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at DESC)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_security_events_ip ON security_events(ip)');
}

async function addConversationSharesTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS conversation_shares (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      conversation_id UUID NOT NULL REFERENCES conversations(id),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      created_by_id UUID NOT NULL REFERENCES users(id),
      token VARCHAR(255) UNIQUE NOT NULL,
      expires_at TIMESTAMP,
      access_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_conversation_shares_token ON conversation_shares(token)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_conversation_shares_conversation ON conversation_shares(conversation_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_conversation_shares_notebook ON conversation_shares(notebook_id)');
}

async function addArtifactsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS artifacts (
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
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_artifacts_notebook ON artifacts(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_artifacts_type ON artifacts(artifact_type)');
}

async function addResearchJobsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS research_jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      user_id UUID NOT NULL REFERENCES users(id),
      query TEXT NOT NULL,
      status VARCHAR(50) DEFAULT 'pending',
      results JSONB,
      error TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_research_jobs_notebook ON research_jobs(notebook_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_research_jobs_status ON research_jobs(status)');
}

async function addSharedLinksTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS shared_links (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      created_by_id UUID NOT NULL REFERENCES users(id),
      token VARCHAR(255) UNIQUE NOT NULL,
      expires_at TIMESTAMP,
      access_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_shared_links_token ON shared_links(token)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_shared_links_notebook ON shared_links(notebook_id)');
}

async function addAuditLogsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID REFERENCES users(id),
      action VARCHAR(100) NOT NULL,
      entity_type VARCHAR(50),
      entity_id UUID,
      changes JSONB,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_audit_logs_user ON audit_logs(user_id)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs(action)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)');
}

async function addNotebookPermissionsTable(client: any) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS notebook_permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notebook_id UUID NOT NULL REFERENCES notebooks(id),
      user_id UUID NOT NULL REFERENCES users(id),
      role VARCHAR(20) NOT NULL DEFAULT 'viewer',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMP,
      UNIQUE(notebook_id, user_id)
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS idx_permissions_notebook ON notebook_permissions(notebook_id)');
}

async function addSourceAdditionalColumns(client: any) {
  await client.query('ALTER TABLE sources ADD COLUMN IF NOT EXISTS language VARCHAR(50) DEFAULT \'auto\'');
  await client.query('ALTER TABLE sources ADD COLUMN IF NOT EXISTS detected_language VARCHAR(50)');
  await client.query('ALTER TABLE source_chunks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP');
  await client.query('CREATE INDEX IF NOT EXISTS idx_sources_notebook_status ON sources(notebook_id, extraction_status)');
  await client.query('CREATE INDEX IF NOT EXISTS idx_sources_hash ON sources(file_hash)');
}


async function addAuthSessions(client: import('pg').PoolClient) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS auth_sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      revoked_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS auth_used_refresh_tokens (
      session_id UUID NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      PRIMARY KEY (session_id, token_hash)
    );
    CREATE INDEX IF NOT EXISTS idx_auth_sessions_expiry ON auth_sessions(expires_at);
  `);
}
