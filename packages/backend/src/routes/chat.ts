import { parseGenerationCommand } from '../../../shared/chatCommands.js';
import { completeChatRequest, streamChatRequest, validSourceSelection } from '../services/chatCommands.js';
import { readAssistantContent } from '../services/assistantContent.js';
import { chatRateLimiter } from '../middleware/rateLimit.js';
import { Router, Request, Response } from 'express';
import { getPool } from '../db/init.js';
import { createLogger } from '../utils/logger.js';
import { authenticateToken } from '../middleware/auth.js';
import { v4 as uuidv4 } from 'uuid';
import {
  searchRelevantChunks,
  searchVectorChunks,
  searchKeywordChunks,
  rerankChunks,
  storeCitations,
  getCitationsForMessage,
  resolveReferences,
  generateFollowUpQuestions,
  calculateReliability,
  ChatMessage,
  SearchResult,
  Citation
} from '../services/rag.js';
import { generateConversationTitle } from '../services/ai/index.js';
import { supportsVision, getVisionModel } from '../services/ai/aiClient.js';

const router = Router({ mergeParams: true });
router.use(authenticateToken);
const limitChat = chatRateLimiter();
const logger = createLogger('chat');

// List conversations in a notebook
router.get('/', async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      const result = await client.query(
        `SELECT c.id, c.title, c.created_at, c.updated_at
         FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.notebook_id = $1 AND n.owner_id = $2 AND n.deleted_at IS NULL
         ORDER BY c.updated_at DESC`,
        [notebookId, userId]
      );

      res.json(result.rows);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to list conversations', { error: error.message });
    res.status(500).json({ error: 'Failed to list conversations' });
  }
});

// Create a new conversation
router.post('/', limitChat, async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { title } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      const convoId = uuidv4();
      const result = await client.query(
        `INSERT INTO conversations (id, notebook_id, user_id, title)
         SELECT $1, n.id, $3, $4 FROM notebooks n
         WHERE n.id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL
         RETURNING id, title, created_at, updated_at`,
        [convoId, notebookId, userId, title || 'New Research Chat']
      );

      if (!result.rowCount) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }
      res.status(201).json(result.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create conversation', { error: error.message });
    res.status(500).json({ error: 'Failed to create conversation' });
  }
});

// Get messages for a conversation
router.get('/:conversationId/messages', async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId } = req.params;
    const userId = (req as any).userId;
    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      const messagesResult = await client.query(
        `SELECT id, role, content, images, feedback, citations, follow_ups, reliability, created_at
         FROM messages
         WHERE conversation_id = $1
         ORDER BY created_at ASC`,
        [conversationId]
      );

      // Enrich messages with citations from citations table
      const enrichedMessages = await Promise.all(
        messagesResult.rows.map(async (msg: any) => {
          if (msg.role === 'assistant') {
            const citations = Array.isArray(msg.citations) && msg.citations.length ? msg.citations : await getCitationsForMessage(client, msg.id);
            return {
              ...msg,
              content: readAssistantContent(msg.content),
              feedback: msg.feedback ?? undefined,
              citations,
              follow_ups: msg.follow_ups ? (Array.isArray(msg.follow_ups) ? msg.follow_ups : JSON.parse(msg.follow_ups)) : [],
              reliability: msg.reliability || 'unknown',
            };
          }
          return {
            ...msg,
            follow_ups: msg.follow_ups ? (Array.isArray(msg.follow_ups) ? msg.follow_ups : JSON.parse(msg.follow_ups)) : [],
            reliability: msg.reliability || 'unknown',
          };
        })
      );

      res.json(enrichedMessages);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get messages', { error: error.message });
    res.status(500).json({ error: 'Failed to get messages' });
  }
});

// Send message to conversation (RAG Q&A)
router.post('/:conversationId/messages', limitChat, async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId } = req.params;
    const userId = (req as any).userId;
    const { content, settings, images, sourceIds } = req.body;

    if (!content || typeof content !== 'string') {
      res.status(400).json({ error: 'Message content is required' });
      return;
    }

    if (!validSourceSelection(sourceIds)) {
      res.status(400).json({ error: 'Choose valid notebook sources.' });
      return;
    }
    const savedSettings = sourceIds?.length ? { ...settings, sourceIds } : settings;

    // Validate images if provided
    if (images && Array.isArray(images) && images.length > 0) {
      if (!supportsVision()) {
        res.status(400).json({
          error: 'Image uploads are not supported with the current AI provider configuration. Please configure a vision-capable provider (Anthropic, OpenAI, or Gemini) with AI_VISION_PROVIDER.'
        });
        return;
      }

      // Validate image format
      for (const img of images) {
        if (!img.type || !img.data || !['base64', 'url'].includes(img.type)) {
          res.status(400).json({ error: 'Invalid image format. Each image must have type (base64|url) and data fields.' });
          return;
        }
        if (img.type === 'base64' && !img.mimeType) {
          res.status(400).json({ error: 'Base64 images require a mimeType field (e.g., image/jpeg, image/png)' });
          return;
        }
      }
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Fetch conversation history before saving the new user message
      const historyResult = await client.query(
        `SELECT role, content, images FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
        [conversationId]
      );
      const history: ChatMessage[] = historyResult.rows.map(r => ({
        role: r.role,
        content: r.role === 'assistant' ? readAssistantContent(r.content) : r.content,
        images: r.images ? (Array.isArray(r.images) ? r.images : JSON.parse(r.images)) : undefined
      }));

      // Save user message
      const userMsgId = uuidv4();
      await client.query(
        `INSERT INTO messages (id, conversation_id, role, content, images)
         VALUES ($1, $2, 'user', $3, $4)`,
        [userMsgId, conversationId, content, images ? JSON.stringify(images) : null]
      );

      const resolvedQuery = parseGenerationCommand(content) ? content : await resolveReferences(content, history);
      const { answer, citations, chunks: relevantChunks } = await completeChatRequest({
        client, notebookId, content: resolvedQuery, history, settings, sourceIds, images, requestId: (req as any).requestId,
      });

      // Generate follow-up questions
      const followUps = parseGenerationCommand(content)?.command.study ? [] : await generateFollowUpQuestions(resolvedQuery, answer, citations);

      // Calculate reliability indicator
      const reliability = calculateReliability(relevantChunks, citations);

      // Save assistant response
      const assistantMsgId = uuidv4();
      const assistantResult = await client.query(
        `INSERT INTO messages (id, conversation_id, role, content, citations, settings, follow_ups, reliability)
         VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7)
         RETURNING id, role, content, citations, created_at`,
        [assistantMsgId, conversationId, answer, JSON.stringify(citations), savedSettings ? JSON.stringify(savedSettings) : null, JSON.stringify(followUps), reliability]
      );

      // Store citations in citations table
      await storeCitations(client, assistantMsgId, citations, relevantChunks);

      // Update conversation timestamp
      await client.query('UPDATE conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);

      res.status(201).json({
        ...assistantResult.rows[0],
        follow_ups: followUps,
        reliability
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to send message', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to send message' });
  }
});

// Send message with SSE streaming
router.post('/:conversationId/messages/stream', limitChat, async (req: Request, res: Response) => {
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  try {
    const { notebookId, conversationId } = req.params;
    const userId = (req as any).userId;
    const { content, settings, images, sourceIds } = req.body;

    if (!content || typeof content !== 'string') {
      res.status(400).json({ error: 'Message content is required' });
      return;
    }

    if (!validSourceSelection(sourceIds)) {
      res.status(400).json({ error: 'Choose valid notebook sources.' });
      return;
    }
    const savedSettings = sourceIds?.length ? { ...settings, sourceIds } : settings;

    // Validate images if provided
    if (images && Array.isArray(images) && images.length > 0) {
      if (!supportsVision()) {
        res.status(400).json({
          error: 'Image uploads are not supported with the current AI provider configuration. Please configure a vision-capable provider (Anthropic, OpenAI, or Gemini) with AI_VISION_PROVIDER.'
        });
        return;
      }

      // Validate image format
      for (const img of images) {
        if (!img.type || !img.data || !['base64', 'url'].includes(img.type)) {
          res.status(400).json({ error: 'Invalid image format. Each image must have type (base64|url) and data fields.' });
          return;
        }
        if (img.type === 'base64' && !img.mimeType) {
          res.status(400).json({ error: 'Base64 images require a mimeType field (e.g., image/jpeg, image/png)' });
          return;
        }
      }
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Fetch conversation history before saving the new user message
      const historyResult = await client.query(
        `SELECT role, content, images FROM messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
        [conversationId]
      );
      const history: ChatMessage[] = historyResult.rows.map(r => ({
        role: r.role,
        content: r.role === 'assistant' ? readAssistantContent(r.content) : r.content,
        images: r.images ? (Array.isArray(r.images) ? r.images : JSON.parse(r.images)) : undefined
      }));

      // Save user message
      const userMsgId = uuidv4();
      await client.query(
        `INSERT INTO messages (id, conversation_id, role, content, images)
         VALUES ($1, $2, 'user', $3, $4)`,
        [userMsgId, conversationId, content, images ? JSON.stringify(images) : null]
      );

      // Set up SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      let citations: Citation[] = [];
      let citedChunks: SearchResult[] = [];
      let fullAnswer = '';
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ type: 'accepted', userMessageId: userMsgId })}\n\n`);
      const heartbeat = setInterval(() => {
        if (!res.destroyed) res.write(': processing sources\n\n');
      }, 15000);
      try {
        for await (const event of streamChatRequest({
          client, notebookId, content, history, settings, sourceIds, images, requestId: (req as any).requestId, signal: abort.signal,
        })) {
          if (res.destroyed) return;
          if (event.type === 'start') {
            citations = event.citations;
            citedChunks = event.chunks;
            res.write(`data: ${JSON.stringify({ type: 'start', citations, userMessageId: userMsgId })}\n\n`);
          } else {
            fullAnswer += event.content;
            res.write(`data: ${JSON.stringify(event)}\n\n`);
          }
        }
      } finally {
        clearInterval(heartbeat);
      }
      if (res.destroyed || abort.signal.aborted) return;
      if (!fullAnswer.trim()) throw new Error('The provider returned an empty response');

      // Generate follow-up questions
      const followUps = parseGenerationCommand(content)?.command.study ? [] : await generateFollowUpQuestions(content, fullAnswer, citations);

      // Calculate reliability indicator
      const reliability = calculateReliability(citedChunks, citations);

      // Save assistant response
      const assistantMsgId = uuidv4();
      await client.query(
        `INSERT INTO messages (id, conversation_id, role, content, citations, settings, follow_ups, reliability)
         VALUES ($1, $2, 'assistant', $3, $4, $5, $6, $7)`,
        [assistantMsgId, conversationId, fullAnswer, JSON.stringify(citations), savedSettings ? JSON.stringify(savedSettings) : null, JSON.stringify(followUps), reliability]
      );

      // Store citations in citations table
      await storeCitations(client, assistantMsgId, citations, citedChunks);

      // Update conversation timestamp
      await client.query('UPDATE conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);

      // Auto-generate conversation title if it's still the default
      try {
        const convoResult = await client.query(
          'SELECT title FROM conversations WHERE id = $1',
          [conversationId]
        );
        const currentTitle = convoResult.rows[0]?.title;
        if (currentTitle === 'New Research Chat') {
          const newTitle = await generateConversationTitle(content, fullAnswer);
          await client.query(
            'UPDATE conversations SET title = $1, updated_at = NOW() WHERE id = $2',
            [newTitle, conversationId]
          );
          logger.debug('Auto-generated conversation title', { conversationId, title: newTitle });
        }
      } catch (titleErr: any) {
        logger.warn('Failed to auto-generate title', { error: titleErr.message });
        // Non-fatal, continue
      }

      res.write(`data: ${JSON.stringify({ type: 'end', messageId: assistantMsgId, followUps, reliability })}\n\n`);
      res.end();
    } finally {
      client.release();
    }
  } catch (error: any) {
    if (res.destroyed) return;
    logger.error('Failed to send streaming message', { error: error.message });
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'Failed to send message' });
    } else {
      res.write(`data: ${JSON.stringify({ type: 'error', error: error.message })}\n\n`);
      res.end();
    }
  }
});

// Regenerate assistant response
router.post('/:conversationId/messages/:messageId/regenerate', limitChat, async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId, messageId } = req.params;
    const userId = (req as any).userId;
    const { settings } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Get the message to regenerate (must be assistant message)
      const msgResult = await client.query(
        `SELECT * FROM messages WHERE id = $1 AND conversation_id = $2 AND role = 'assistant'`,
        [messageId, conversationId]
      );

      if (msgResult.rows.length === 0) {
        res.status(404).json({ error: 'Assistant message not found' });
        return;
      }

      const originalMessage = msgResult.rows[0];

      // Get the user message that triggered this response
      const userMsgResult = await client.query(
        `SELECT * FROM messages
         WHERE conversation_id = $1 AND role = 'user' AND created_at < $2
         ORDER BY created_at DESC LIMIT 1`,
        [conversationId, originalMessage.created_at]
      );

      if (userMsgResult.rows.length === 0) {
        res.status(400).json({ error: 'No user message found to regenerate from' });
        return;
      }

      const userMessage = userMsgResult.rows[0];

      // Get conversation history before the user message
      const historyResult = await client.query(
        `SELECT role, content, images FROM messages
         WHERE conversation_id = $1 AND created_at < $2
         ORDER BY created_at ASC`,
        [conversationId, userMessage.created_at]
      );
      const history: ChatMessage[] = historyResult.rows.map(r => ({
        role: r.role,
        content: r.role === 'assistant' ? readAssistantContent(r.content) : r.content,
        images: r.images ? (Array.isArray(r.images) ? r.images : JSON.parse(r.images)) : undefined
      }));

      const previousSettings = originalMessage.settings;
      const priorSelection = previousSettings?.sourceIds;
      const sourceIds = validSourceSelection(priorSelection) ? priorSelection : undefined;
      const savedSettings = sourceIds?.length ? { ...previousSettings, ...settings, sourceIds } : settings ?? previousSettings;
      const { answer, citations, chunks: relevantChunks } = await completeChatRequest({
        client, notebookId, content: userMessage.content, history, settings: settings ?? previousSettings, sourceIds,
        images: userMessage.images, requestId: (req as any).requestId,
      });

      // Generate follow-up questions
      const followUps = parseGenerationCommand(userMessage.content)?.command.study ? [] : await generateFollowUpQuestions(userMessage.content, answer, citations);

      // Calculate reliability indicator
      const reliability = calculateReliability(relevantChunks, citations);

      // Update the existing message (or create new one)
      const regeneratedResult = await client.query(
        `UPDATE messages
         SET content = $1, citations = $2, settings = $3, follow_ups = $4, reliability = $5
         WHERE id = $6
         RETURNING id, role, content, citations, follow_ups, reliability, created_at`,
        [answer, JSON.stringify(citations), savedSettings ? JSON.stringify(savedSettings) : null, JSON.stringify(followUps), reliability, messageId]
      );

      // Store updated citations
      await storeCitations(client, messageId, citations, relevantChunks);

      // Update conversation timestamp
      await client.query('UPDATE conversations SET updated_at = NOW() WHERE id = $1', [conversationId]);

      res.json(regeneratedResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to regenerate response', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to regenerate response' });
  }
});

// Add feedback to a message
router.post('/:conversationId/messages/:messageId/feedback', limitChat, async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId, messageId } = req.params;
    const userId = (req as any).userId;
    const { rating, comment } = req.body; // rating: 'thumbs_up' | 'thumbs_down' | 1-5

    if (!['thumbs_up', 'thumbs_down', 1, 2, 3, 4, 5].includes(rating) || (comment !== undefined && (typeof comment !== 'string' || comment.length > 2000))) {
      res.status(400).json({ error: 'Provide a valid rating and a comment under 2,000 characters.' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      const updated = await client.query(
        `UPDATE messages
         SET feedback = $1, feedback_comment = $2, feedback_at = NOW()
         WHERE id = $3 AND conversation_id = $4 AND role = 'assistant'`,
        [JSON.stringify({ rating, comment }), comment || null, messageId, conversationId]
      );

      if (!updated.rowCount) {
        res.status(404).json({ error: 'Assistant response not found.' });
        return;
      }
      res.json({ success: true });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to add feedback', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to add feedback' });
  }
});

// Create a branch from a message (conversation branching)
router.post('/:conversationId/branch', limitChat, async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId } = req.params;
    const userId = (req as any).userId;
    const { branchFromMessageId, title } = req.body;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify conversation ownership
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Get messages up to the branch point
      const messagesResult = await client.query(
        `SELECT role, content, images, citations, settings FROM messages
         WHERE conversation_id = $1 AND created_at <= (
           SELECT created_at FROM messages WHERE id = $2
         )
         ORDER BY created_at ASC`,
        [conversationId, branchFromMessageId]
      );

      // Create new conversation
      const newConvoId = uuidv4();
      const newConvoResult = await client.query(
        `INSERT INTO conversations (id, notebook_id, user_id, title, parent_conversation_id, branched_from_message_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, title, created_at, updated_at`,
        [newConvoId, notebookId, userId, title || 'Branched Conversation', conversationId, branchFromMessageId]
      );

      // Copy messages to new conversation
      for (const msg of messagesResult.rows) {
        const newMsgId = uuidv4();
        await client.query(
          `INSERT INTO messages (id, conversation_id, role, content, images, citations, settings)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [newMsgId, newConvoId, msg.role, msg.content, msg.images, msg.citations, msg.settings]
        );
      }

      res.status(201).json(newConvoResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to create branch', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to create branch' });
  }
});

// Get source content for citation inspection
router.get('/:conversationId/sources/:sourceId', async (req: Request, res: Response) => {
  try {
    const { notebookId, conversationId, sourceId } = req.params;
    const userId = (req as any).userId;

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify access
      const convoCheck = await client.query(
        `SELECT c.id FROM conversations c
         JOIN notebooks n ON c.notebook_id = n.id
         WHERE c.id = $1 AND c.notebook_id = $2 AND n.owner_id = $3 AND n.deleted_at IS NULL`,
        [conversationId, notebookId, userId]
      );

      if (convoCheck.rows.length === 0) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }

      // Get source with chunks
      const sourceResult = await client.query(
        `SELECT s.*,
           (SELECT json_agg(json_build_object(
             'chunk_index', sc.chunk_index,
             'content', sc.content,
             'location_metadata', sc.location_metadata
           ) ORDER BY sc.chunk_index)
            FROM source_chunks sc
            WHERE sc.source_id = s.id AND sc.deleted_at IS NULL) as chunks
         FROM sources s
         WHERE s.id = $1 AND s.notebook_id = $2 AND s.deleted_at IS NULL`,
        [sourceId, notebookId]
      );

      if (sourceResult.rows.length === 0) {
        res.status(404).json({ error: 'Source not found' });
        return;
      }

      res.json(sourceResult.rows[0]);
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to get source', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to get source' });
  }
});

// Debug retrieval endpoint - shows retrieval details for a query
router.get('/debug/retrieval', async (req: Request, res: Response) => {
  try {
    const { notebookId } = req.params;
    const userId = (req as any).userId;
    const { query, limit = 6, view, sourceIds: selected, relevance } = req.query;

    if (!query || typeof query !== 'string') {
      res.status(400).json({ error: 'Query parameter is required' });
      return;
    }

    const pool = getPool();
    const client = await pool.connect();

    try {
      // Verify notebook access
      const notebookCheck = await client.query(
        `SELECT id FROM notebooks WHERE id = $1 AND owner_id = $2`,
        [notebookId, userId]
      );

      if (notebookCheck.rows.length === 0) {
        res.status(404).json({ error: 'Notebook not found' });
        return;
      }

      const retrievalLimit = Math.min(Math.max(parseInt(limit as string) || 6, 1), 20);

      if (view === 'search') {
        const sourceIds = typeof selected === 'string' ? selected.split(',') : [];
        if ((selected !== undefined && typeof selected !== 'string') || !validSourceSelection(sourceIds)) {
          res.status(400).json({ error: 'Invalid source selection.' });
          return;
        }
        const candidates = relevance === 'keyword'
          ? await searchKeywordChunks(client, notebookId, query, retrievalLimit * 3, sourceIds)
          : relevance === 'semantic'
            ? await searchVectorChunks(client, notebookId, query, retrievalLimit, sourceIds)
            : await searchRelevantChunks(client, notebookId, query, retrievalLimit, sourceIds, false);
        const score = (result: SearchResult) => relevance === 'keyword' ? result.keywordScore
          : relevance === 'semantic' ? result.vectorScore : undefined;
        const results = relevance === 'keyword' ? candidates.sort((a, b) => (score(b) ?? 0) - (score(a) ?? 0)) : candidates;
        res.json({ results: results.slice(0, retrievalLimit).map(result => ({
          id: result.id, sourceId: result.source_id, title: result.file_name,
          snippet: result.content.slice(0, 350), location: result.location_metadata,
          relevance: score(result),
        })) });
        return;
      }

      // Run vector search
      const vectorResults = await searchVectorChunks(client, notebookId, query, retrievalLimit * 2);

      // Run keyword search
      const keywordResults = await searchKeywordChunks(client, notebookId, query, retrievalLimit * 2);

      // Run hybrid search (what the chat endpoint uses)
      const hybridResults = await searchRelevantChunks(client, notebookId, query, retrievalLimit);

      // Run reranked results
      const rerankedResults = await rerankChunks(query, hybridResults, retrievalLimit);

      res.json({
        query,
        limit: retrievalLimit,
        vectorSearch: {
          count: vectorResults.length,
          results: vectorResults.map(r => ({
            id: r.id,
            source_id: r.source_id,
            file_name: r.file_name,
            similarity: r.similarity,
            vectorScore: r.vectorScore,
            snippet: r.content.slice(0, 200),
          })),
        },
        keywordSearch: {
          count: keywordResults.length,
          results: keywordResults.map(r => ({
            id: r.id,
            source_id: r.source_id,
            file_name: r.file_name,
            similarity: r.similarity,
            keywordScore: r.keywordScore,
            snippet: r.content.slice(0, 200),
          })),
        },
        hybridSearch: {
          count: hybridResults.length,
          results: hybridResults.map(r => ({
            id: r.id,
            source_id: r.source_id,
            file_name: r.file_name,
            similarity: r.similarity,
            vectorScore: r.vectorScore,
            keywordScore: r.keywordScore,
            rrfScore: r.rrfScore,
            snippet: r.content.slice(0, 200),
          })),
        },
        rerankedResults: {
          count: rerankedResults.length,
          results: rerankedResults.map(r => ({
            id: r.id,
            source_id: r.source_id,
            file_name: r.file_name,
            similarity: r.similarity,
            rerankScore: r.rerankScore,
            snippet: r.content.slice(0, 200),
          })),
        },
      });
    } finally {
      client.release();
    }
  } catch (error: any) {
    logger.error('Failed to debug retrieval', { error: error.message });
    res.status(500).json({ error: error.message || 'Failed to debug retrieval' });
  }
});

export default router;
