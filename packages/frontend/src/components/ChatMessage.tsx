import { useState } from 'react';
import { BookOpen, Check, Copy, RefreshCw, Sparkles, ThumbsDown, ThumbsUp } from 'lucide-react';
import MarkdownRenderer from './MarkdownRenderer';
import api from '../lib/api';
import { useToast } from './ToastContext';

interface Citation { sourceId: string; fileName: string; snippet: string; location?: Record<string, unknown> }
interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations?: Citation[];
  images?: { type: 'base64' | 'url'; data: string; mimeType?: string }[];
  feedback?: { rating: 'thumbs_up' | 'thumbs_down' | number; comment?: string };
  followUps?: string[];
  reliability?: 'high' | 'medium' | 'low' | 'unknown';
}

export default function ChatMessage({ message, notebookId, conversationId, onRegenerate, onCitationsClick, regeneratingId, loading, partial }: {
  message: Message;
  notebookId: string;
  conversationId: string;
  onRegenerate: (id: string) => void;
  onCitationsClick: (id: string, citations: Citation[]) => void;
  regeneratingId: string | null;
  loading: boolean;
  partial?: boolean;
}) {
  const { showToast } = useToast();
  const [feedback, setFeedback] = useState(message.feedback);
  const [rating, setRating] = useState<'thumbs_up' | 'thumbs_down'>();
  const [comment, setComment] = useState('');
  const [saving, setSaving] = useState(false);
  const citations = message.citations ?? [];
  const regenerating = regeneratingId === message.id;

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.content);
      showToast('Response copied', 'success');
    } catch {
      showToast('Could not copy response', 'error');
    }
  }

  async function submitFeedback() {
    if (!rating || saving) return;
    setSaving(true);
    try {
      await api.post(`/notebooks/${notebookId}/chat/${conversationId}/messages/${message.id}/feedback`, { rating, comment });
      setFeedback({ rating, comment });
      setRating(undefined);
    } catch {
      showToast('Could not save feedback', 'error');
    } finally {
      setSaving(false);
    }
  }

  if (message.role === 'user') return (
    <article className="research-question" aria-label="Your message">
      {message.images?.map((image, index) => <img key={index} src={image.type === 'url' ? image.data : `data:${image.mimeType || 'image/jpeg'};base64,${image.data}`} alt={`Attached image ${index + 1}`} />)}
      {message.content}
    </article>
  );

  return (
    <article className="research-answer" aria-label="Assistant response">
      <div className="research-answer-label"><Sparkles size={16} aria-hidden="true" /> SourcePilot</div>
      <MarkdownRenderer content={message.content} citationCount={citations.length} onCitation={index => {
        const item = citations[index - 1];
        if (item) onCitationsClick(message.id, [{ ...item, fileName: `[${index}] ${item.fileName}` }]);
      }} />
      {!partial && <>
        <div className="work-actions research-answer-actions">
          <button className="work-button work-icon-button" title="Copy response" aria-label="Copy response" onClick={() => void copy()}><Copy size={15} /></button>
          <button className={regenerating ? 'work-button' : 'work-button work-icon-button'} title="Regenerate response" aria-label="Regenerate response" disabled={loading} onClick={() => onRegenerate(message.id)}><RefreshCw size={15} /> {regenerating && 'Regenerating…'}</button>
          {feedback ? <span className="work-muted"><Check size={14} /> Feedback saved</span> : <>
            <button className="work-button work-icon-button" title="Helpful" aria-label="Helpful" aria-pressed={rating === 'thumbs_up'} disabled={loading} onClick={() => setRating('thumbs_up')}><ThumbsUp size={15} /></button>
            <button className="work-button work-icon-button" title="Unhelpful" aria-label="Unhelpful" aria-pressed={rating === 'thumbs_down'} disabled={loading} onClick={() => setRating('thumbs_down')}><ThumbsDown size={15} /></button>
          </>}
          {citations.length > 0 && <button className="work-button" onClick={() => onCitationsClick(message.id, citations)}><BookOpen size={15} /> {citations.length} {citations.length === 1 ? 'reference' : 'references'}</button>}
          {message.reliability && message.reliability !== 'unknown' && <span className="work-muted">{message.reliability} evidence confidence</span>}
        </div>
        {rating && <div className="research-feedback">
          <label>Feedback (optional)<textarea value={comment} rows={2} onChange={event => setComment(event.target.value)} /></label>
          <div className="work-actions"><button className="work-button" disabled={saving} onClick={() => setRating(undefined)}>Cancel</button><button className="work-button work-primary" disabled={saving} onClick={() => void submitFeedback()}>{saving ? 'Saving…' : 'Submit feedback'}</button></div>
        </div>}
        {message.followUps?.length ? <div className="work-actions research-followups">
          {message.followUps.map((question, index) => <button className="work-button" disabled={loading} key={index} onClick={() => window.dispatchEvent(new CustomEvent('chat-follow-up', { detail: { question } }))}>{question}</button>)}
        </div> : null}
      </>}
    </article>
  );
}
