import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowUp, Download, MessageSquare, Paperclip, Plus, Settings2, Share2, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import api from '../lib/api';
import { readEventStream } from '../lib/eventStream';
import { downloadFile } from '../lib/download';
import { useAuthStore } from '../store/auth';
import CitationsModal from './CitationsModal';
import ChatMessage from './ChatMessage';
import { ToastProvider } from './ToastContext';

interface Citation {
  sourceId: string;
  fileName: string;
  snippet: string;
  location?: Record<string, unknown>;
}
interface ChatImage {
  type: 'base64' | 'url';
  data: string;
  mimeType?: string;
}
interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  created_at: string;
  images?: ChatImage[];
  citations?: Citation[];
  feedback?: { rating: 'thumbs_up' | 'thumbs_down' | number; comment?: string };
  followUps?: string[];
  follow_ups?: string[];
  reliability?: 'high' | 'medium' | 'low' | 'unknown';
}
interface Conversation { id: string; title: string }
type StreamEvent =
  | { type: 'start'; citations: Citation[]; userMessageId: string }
  | { type: 'token'; content: string }
  | { type: 'error'; error: string }
  | { type: 'end'; messageId: string; followUps?: string[]; reliability?: Message['reliability'] };

const SETTINGS = {
  responseStyle: ['academic', 'analytical', 'beginner-friendly', 'concise', 'technical'],
  responseLength: ['short', 'medium', 'detailed'],
  outputFormat: ['explanation', 'checklist', 'table', 'tutorial', 'interview-questions', 'troubleshooting-guide'],
};
const SETTINGS_LABELS = { responseStyle: 'Style', responseLength: 'Length', outputFormat: 'Format' };
type Setting = keyof typeof SETTINGS;

function messageFor(error: unknown, fallback: string) {
  return isAxiosError(error) ? error.response?.data?.error || fallback : error instanceof Error ? error.message : fallback;
}

export default function ChatPanel({ notebookId, studioDraft }: { notebookId: string; studioDraft?: { text: string } }) {
  const base = `/notebooks/${notebookId}/chat`;
  const token = useAuthStore(state => state.token);
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<ChatImage[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [stream, setStream] = useState<{ user: Message; assistant: Message }>();
  const [sending, setSending] = useState(false);
  const [regenerating, setRegenerating] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState({ responseStyle: 'analytical', responseLength: 'medium', outputFormat: 'explanation' });
  const [citation, setCitation] = useState<{ messageId: string; citations: Citation[] }>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const attachment = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const stickToEnd = useRef(true);
  const appliedStudioDraft = useRef<typeof studioDraft>();
  const conversations = useQuery({
    queryKey: ['conversations', notebookId],
    queryFn: async ({ signal }) => (await api.get<Conversation[]>(base, { signal })).data,
  });
  const active = selected ?? conversations.data?.[0]?.id;
  const historyKey = ['messages', notebookId, active];
  const history = useQuery({
    queryKey: historyKey,
    enabled: Boolean(active),
    queryFn: async ({ signal }) => (await api.get<Message[]>(`${base}/${active}/messages`, { signal })).data,
  });
  const create = useMutation({
    mutationFn: async () => (await api.post<Conversation>(base, { title: 'New Research Chat' })).data,
    onSuccess: chat => {
      client.setQueryData<Conversation[]>(['conversations', notebookId], list => [chat, ...(list ?? [])]);
      setSelected(chat.id);
      setStream(undefined);
      setError('');
    },
    onError: cause => setError(messageFor(cause, 'Could not create chat.')),
  });
  const messages = [
    ...(history.data ?? []),
    ...(stream ? [stream.user, stream.assistant] : []),
  ];
  const busy = sending || Boolean(regenerating) || create.isPending;
  const lastContent = messages.at(-1)?.content;

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (stickToEnd.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [lastContent, messages.length, active]);
  useEffect(() => {
    if (!studioDraft || appliedStudioDraft.current === studioDraft) return;
    appliedStudioDraft.current = studioDraft;
    setDraft(current => [current, studioDraft.text].filter(Boolean).join('\n\n'));
    composer.current?.focus();
  }, [studioDraft]);
  useEffect(() => {
    const insert = (event: Event) => {
      setDraft((event as CustomEvent<{ question: string }>).detail.question);
      composer.current?.focus();
    };
    window.addEventListener('chat-follow-up', insert);
    return () => window.removeEventListener('chat-follow-up', insert);
  }, []);

  async function attach(files: File[]) {
    const allowed = files.filter(file => ['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.type) && file.size <= 10 * 1024 * 1024);
    setError(allowed.length < files.length || images.length + allowed.length > 3 ? 'Attach up to three JPEG, PNG, GIF, or WebP images, each under 10 MB.' : '');
    setAttaching(true);
    try {
      const additions = await Promise.all(allowed.slice(0, 3 - images.length).map(file => new Promise<ChatImage>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve({ type: 'base64', mimeType: file.type, data: String(reader.result).split(',')[1] });
        reader.onerror = reject;
        reader.readAsDataURL(file);
      })));
      setImages(current => [...current, ...additions]);
    } catch {
      setError('An image could not be read. Try attaching it again.');
    } finally {
      setAttaching(false);
    }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controller.current || busy || attaching || (!draft.trim() && !images.length)) return;
    const request = new AbortController();
    controller.current = request;
    const text = draft.trim() || 'Describe these images in the context of my notebook.';
    const sentImages = images;
    const now = new Date().toISOString();
    let user: Message = { id: crypto.randomUUID(), role: 'user', content: text, images: sentImages, created_at: now };
    let assistant: Message = { id: crypto.randomUUID(), role: 'assistant', content: '', created_at: now };
    let savedUser = false;
    let chatId = active;
    setError('');
    setSending(true);
    stickToEnd.current = true;
    try {
      chatId ??= (await create.mutateAsync()).id;
      if (request.signal.aborted) return;
      setDraft('');
      setImages([]);
      setStream({ user, assistant });
      const response = await fetch(`/api${base}/${chatId}/messages/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ content: text, images: sentImages, settings }),
        signal: request.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || 'Could not send your message.');
      }
      let completed = false;
      for await (const payload of readEventStream(response)) {
        if (!payload || typeof payload !== 'object' || !('type' in payload)) continue;
        const frame = payload as StreamEvent;
        if (frame.type === 'start') {
          savedUser = true;
          user = { ...user, id: frame.userMessageId || user.id };
          assistant = { ...assistant, citations: frame.citations };
        } else if (frame.type === 'token' && typeof frame.content === 'string') {
          assistant = { ...assistant, content: assistant.content + frame.content };
        } else if (frame.type === 'error') {
          throw new Error(frame.error || 'Generation failed.');
        } else if (frame.type === 'end' && frame.messageId) {
          assistant = { ...assistant, id: frame.messageId, followUps: frame.followUps, reliability: frame.reliability };
          completed = true;
          break;
        }
        setStream({ user, assistant });
      }
      if (!completed) throw new Error('The response was interrupted. You can resend your question.');
      await client.cancelQueries({ queryKey: ['messages', notebookId, chatId] });
      client.setQueryData<Message[]>(['messages', notebookId, chatId], existing => [
        ...(existing ?? []).filter(message => message.id !== user.id && message.id !== assistant.id), user, assistant,
      ]);
      setStream(undefined);
      void client.invalidateQueries({ queryKey: ['conversations', notebookId] });
    } catch (cause) {
      if (request.signal.aborted) return;
      setError(messageFor(cause, 'Could not send your message.'));
      if (!assistant.content) {
        setStream(undefined);
        if (savedUser && chatId) void client.invalidateQueries({ queryKey: ['messages', notebookId, chatId] });
      }
      if (!savedUser) {
        setDraft(current => current || text);
        setImages(current => current.length ? current : sentImages);
      } else {
        setDraft(current => current || text);
        setImages(current => current.length ? current : sentImages);
      }
    } finally {
      controller.current = null;
      if (!request.signal.aborted) setSending(false);
    }
  }

  async function regenerate(messageId: string) {
    if (busy || !active) return;
    setRegenerating(messageId);
    setError('');
    try {
      const { data } = await api.post<Message>(`${base}/${active}/messages/${messageId}/regenerate`, { settings });
      client.setQueryData<Message[]>(historyKey, list => list?.map(message => message.id === messageId ? { ...message, ...data } : message));
      void client.invalidateQueries({ queryKey: historyKey });
    } catch (cause) {
      setError(messageFor(cause, 'Could not regenerate the answer.'));
    } finally {
      setRegenerating(null);
    }
  }

  async function share() {
    if (!active || sharing) return;
    setSharing(true);
    setError('');
    try {
      const { data } = await api.post<{ token: string }>(`/notebooks/${notebookId}/sharing/conversation-shares`, { conversationId: active, expiresInDays: 30 });
      setShareUrl(`${window.location.origin}/share/conversation/${data.token}`);
      setCopied(false);
    } catch (cause) {
      setError(messageFor(cause, 'Could not create a share link.'));
    } finally {
      setSharing(false);
    }
  }

  function exportHistory(format: 'md' | 'json') {
    const title = conversations.data?.find(chat => chat.id === active)?.title ?? 'Research chat';
    const transcript = history.data ?? [];
    const content = format === 'json'
      ? JSON.stringify({ title, notebookId, messages: transcript }, null, 2)
      : `# ${title}\n\n` + transcript.map(message => {
        const references = message.citations?.map((item, index) => `[${index + 1}] ${item.fileName}`).join('\n');
        return `## ${message.role === 'user' ? 'You' : 'Assistant'}\n\n${message.content}${references ? `\n\n${references}` : ''}`;
      }).join('\n\n');
    downloadFile(content, `conversation-${active}.${format}`, format === 'json' ? 'application/json' : 'text/markdown');
  }

  return (
    <ToastProvider>
      <section className="research-chat" aria-label="Research chat">
        <header className="research-chat-header">
          <div className="research-history">
            <MessageSquare size={16} aria-hidden="true" />
            <select aria-label="Chat history" value={active ?? ''} disabled={busy} onChange={event => {
              stickToEnd.current = true;
              setSelected(event.target.value);
              setStream(undefined);
              setError('');
            }}>
              {!conversations.data?.length && <option value="">Research chat</option>}
              {conversations.data?.map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
            </select>
          </div>
          <div className="work-actions">
            <button className="work-button" title="New chat" disabled={busy} onClick={() => create.mutate()}><Plus size={16} /> <span>New chat</span></button>
            <button className="work-button work-icon-button" title="Chat settings" aria-label="Chat settings" aria-expanded={showSettings} onClick={() => setShowSettings(value => !value)}><Settings2 size={16} /></button>
            <button className="work-button work-icon-button" title="Share conversation" aria-label="Share conversation" disabled={!history.data?.length || busy || sharing} onClick={() => void share()}><Share2 size={16} /></button>
            <details className="work-menu">
              <summary title="Export conversation" aria-label="Export conversation"><Download size={16} /></summary>
              <div><button className="work-button" disabled={!history.data?.length} onClick={() => exportHistory('md')}>Markdown</button><button className="work-button" disabled={!history.data?.length} onClick={() => exportHistory('json')}>JSON</button></div>
            </details>
          </div>
        </header>
        {showSettings && <div className="research-settings">
          {(Object.keys(SETTINGS) as Setting[]).map(key => <label key={key}>
            {SETTINGS_LABELS[key]}
            <select value={settings[key]} onChange={event => setSettings(current => ({ ...current, [key]: event.target.value }))}>
              {SETTINGS[key].map(value => <option key={value} value={value}>{value.replace(/-/g, ' ')}</option>)}
            </select>
          </label>)}
        </div>}
        <div className="research-scroll" ref={scroll} onScroll={event => {
          const element = event.currentTarget;
          stickToEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        }}>
          <div className="research-messages">
            {conversations.isPending || (active && history.isPending && !stream) ? <p role="status">Loading chat history…</p> :
              conversations.isError || history.isError ? <div className="work-empty"><p>Chat history could not load.</p><button className="work-button" onClick={() => void (conversations.isError ? conversations.refetch() : history.refetch())}>Retry</button></div> :
              !messages.length && <div className="work-empty"><MessageSquare size={24} /><h2>What are you researching?</h2><p>Ask a question about your sources or start with a summary.</p><button className="work-button" onClick={() => { setDraft('Summarize the key findings across my sources.'); composer.current?.focus(); }}>Summarize my sources</button></div>}
            {messages.filter(message => message.content || message.images?.length).map(message => (
              <ChatMessage key={message.id} message={{ ...message, followUps: message.followUps ?? message.follow_ups }}
                notebookId={notebookId} conversationId={active ?? ''} onRegenerate={regenerate}
                onCitationsClick={(messageId, citations) => setCitation({ messageId, citations })}
                regeneratingId={regenerating} loading={busy || message.id === stream?.assistant.id}
                partial={message.id === stream?.assistant.id}
              />
            ))}
            {sending && <p className="research-progress" role="status">{stream?.assistant.content ? 'Writing response…' : 'Reviewing sources…'}</p>}
          </div>
        </div>
        <form className="research-composer" onSubmit={send}>
          {error && <p className="work-error" role="alert">{error}</p>}
          {images.length > 0 && <div className="research-attachments">
            {images.map((image, index) => <div key={index}>
              <img src={`data:${image.mimeType};base64,${image.data}`} alt={`Attachment ${index + 1}`} />
              <button className="work-button work-icon-button" type="button" aria-label={`Remove attachment ${index + 1}`} onClick={() => setImages(current => current.filter((_, i) => i !== index))}><X size={14} /></button>
            </div>)}
          </div>}
          <textarea ref={composer} aria-label="Message" rows={2} value={draft} placeholder="Ask a question about your sources…"
            onChange={event => setDraft(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} />
          <div className="work-actions">
            <input type="file" hidden ref={attachment} multiple accept="image/jpeg,image/png,image/gif,image/webp" onChange={event => {
              void attach(Array.from(event.target.files ?? []));
              event.target.value = '';
            }} />
            <button className="work-button" type="button" disabled={busy || attaching || images.length >= 3} onClick={() => attachment.current?.click()}><Paperclip size={16} /> {attaching ? 'Reading images…' : 'Attach image'}</button>
            <button className="work-button work-primary" type="submit" disabled={busy || attaching || conversations.isPending || (!draft.trim() && !images.length)}><ArrowUp size={16} /> Send</button>
          </div>
        </form>
      </section>
      {citation && <CitationsModal key={citation.messageId + citation.citations.map(item => item.fileName).join(',')} isOpen onClose={() => setCitation(undefined)} citations={citation.citations} messageId={citation.messageId} notebookId={notebookId} conversationId={active ?? ''} />}
      {shareUrl && <div className="work-overlay" onClick={() => setShareUrl('')}>
        <section className="work-dialog" role="dialog" aria-modal="true" aria-label="Share conversation" onClick={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') setShareUrl(''); }}>
          <header><h2>Share conversation</h2><button className="work-button work-icon-button" autoFocus aria-label="Close" onClick={() => setShareUrl('')}><X size={16} /></button></header>
          <p>Anyone with the link can read this conversation for 30 days.</p>
          <input aria-label="Share link" readOnly value={shareUrl} onFocus={event => event.currentTarget.select()} />
          <div className="work-actions"><button className="work-button work-primary" onClick={() => void navigator.clipboard?.writeText(shareUrl).then(() => setCopied(true), () => setCopied(false))}>{copied ? 'Copied' : 'Copy link'}</button><a href={shareUrl} target="_blank" rel="noreferrer">Open link</a></div>
        </section>
      </div>}
    </ToastProvider>
  );
}
