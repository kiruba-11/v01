import { useStepTransition } from '../hooks/useStepTransition';
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowUp, ChevronDown, Download, FolderTree, GraduationCap, MessageSquare, NotebookPen, Paperclip, Plus, Search, Settings2, Share2, Sparkles, Square, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import api, { authenticatedFetch } from '../lib/api';
import { readEventStream } from '../lib/eventStream';
import { downloadFile } from '../lib/download';
import { studyMarkdown } from '../lib/chatStudy';
import { readResearchStorage, writeResearchStorage } from '../lib/notebookResearch';
import { useAuthStore } from '../store/auth';
import CitationsModal from './CitationsModal';
import ChatMessage from './ChatMessage';
import SettingsDropdown from './SettingsDropdown';
import NotebookSearchWorkspace, { type SearchLaunch } from './NotebookSearchWorkspace';
import '../styles/researchControls.css';
import ArivuIdentity, { ARIVU_IDENTITY } from './ArivuIdentity';
import { ToastProvider } from './ToastContext';
import { chatCommandCategories, filterChatCommands, parseChatCommand, type ChatCommand } from '../../../shared/chatCommands.js';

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
  | { type: 'accepted'; userMessageId: string }
  | { type: 'start'; citations: Citation[]; userMessageId: string }
  | { type: 'token'; content: string }
  | { type: 'error'; error: string }
  | { type: 'end'; messageId: string; followUps?: string[]; reliability?: Message['reliability'] };

const SETTINGS = {
  responseStyle: ['academic', 'analytical', 'beginner-friendly', 'concise', 'technical'],
  responseLength: ['short', 'medium', 'detailed'],
  outputLanguage: ['auto', 'English', 'Tamil', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Punjabi', 'Telugu', 'Spanish', 'French', 'German', 'Chinese', 'Japanese'],
  outputFormat: ['explanation', 'checklist', 'table', 'tutorial', 'troubleshooting-guide'],
};
const RESPONSE_FIELDS = [
  { key: 'responseStyle', label: 'Style' },
  { key: 'responseLength', label: 'Explanation depth' },
  { key: 'outputFormat', label: 'Response format' },
] as const;
const CITATION_OPTIONS = [
  { value: 'inline', label: 'Inline links and reference list' },
  { value: 'list', label: 'Reference list with plain markers' },
];
const SCOPE_OPTIONS = [
  { value: 'selection', label: 'Selected sources when available' },
  { value: 'all', label: 'All ready sources' },
];
const COMMAND_ICONS = { Research: Search, 'Search & Discovery': FolderTree, 'Learning & Study': GraduationCap, 'Writing & Organization': NotebookPen, 'Response Settings': Settings2 };
const SETTINGS_ACTIONS = { language: 'outputLanguage', 'response-style': 'responseStyle', 'response-depth': 'responseLength' } as const;
type Setting = keyof typeof SETTINGS;

function settingOptions(key: Setting) {
  return SETTINGS[key].map(value => ({
    value,
    label: value === 'auto' ? 'Match my message' : value.slice(0, 1).toUpperCase() + value.slice(1).replace(/-/g, ' '),
  }));
}

interface ResponsePreferences {
  settings: Record<Setting, string>;
  inlineCitations: boolean;
  sourceScope: 'selection' | 'all';
}

function readResponsePreferences(storageKey: string): ResponsePreferences {
  const saved = readResearchStorage<Partial<ResponsePreferences>>(storageKey, {});
  const defaults = { responseStyle: 'analytical', responseLength: 'medium', outputFormat: 'explanation', outputLanguage: 'auto' };
  for (const field of Object.keys(defaults) as Setting[]) {
    const value = saved.settings?.[field];
    if (value && SETTINGS[field].includes(value)) defaults[field] = value;
  }
  return { settings: defaults, inlineCitations: saved.inlineCitations !== false, sourceScope: saved.sourceScope === 'all' ? 'all' : 'selection' };
}

function ChatMenu({ label, trigger, children }: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);

  function close() {
    if (menu.current) menu.current.open = false;
    summary.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const element = menu.current;
      if (element?.open && event.target instanceof Node && !element.contains(event.target)) element.open = false;
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);

  return <details ref={menu} className="work-menu research-menu research-menu--conversation" onKeyDown={event => {
    if (event.key !== 'Escape' || !menu.current?.open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }}>
    <summary ref={summary} aria-label={label} title={label}>{trigger}</summary>
    <div className="research-menu-content">{children(close)}</div>
  </details>;
}

function fitComposer(input: HTMLTextAreaElement | null) {
  if (!input?.offsetWidth) return;
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
}

function messageFor(error: unknown, fallback: string) {
  return isAxiosError(error) ? error.response?.data?.error || fallback : error instanceof Error ? error.message : fallback;
}

export default function ChatPanel({ notebookId, sourceIds = [], sources = [], onSelectionChange, searchLaunch, onOpenSource, studioDraft, onSaveNote }: {
  notebookId: string; sourceIds?: string[]; sources?: { id: string; name: string }[];
  searchLaunch?: SearchLaunch; onOpenSource?: (id: string) => void; onSelectionChange?: (ids: string[]) => void;
  studioDraft?: { text: string }; onSaveNote?: (content: string) => void;
}) {
  const base = `/notebooks/${notebookId}/chat`;
  const accountId = useAuthStore(state => state.user?.id ?? 'local');
  const preferencesKey = 'sourcepilot.response.preferences.' + accountId + '.' + notebookId;
  const client = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [composerFocused, setComposerFocused] = useState(false);
  const [dismissedDraft, setDismissedDraft] = useState<string>();
  const [commandIndex, setCommandIndex] = useState(0);
  const commandId = useId();
  const commandPopup = useRef<HTMLDivElement>(null);
  const lastCommandQuery = useRef('');
  const [images, setImages] = useState<ChatImage[]>([]);
  const [attaching, setAttaching] = useState(false);
  const [stream, setStream] = useState<{ user: Message; assistant: Message }>();
  const [sending, setSending] = useState(false);
  const [regenerating, setRegenerating] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const [sharing, setSharing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [preferences, setPreferences] = useState(() => readResponsePreferences(preferencesKey));
  const { settings, inlineCitations, sourceScope } = preferences;
  const [searchRequest, setSearchRequest] = useState<SearchLaunch>();
  const [settingsView, setSettingsView] = useState<string>();
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const settingsTitleId = useId();
  const [citation, setCitation] = useState<{ messageId: string; citations: Citation[] }>();
  const composer = useRef<HTMLTextAreaElement>(null);
  const attachment = useRef<HTMLInputElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const stoppedRequest = useRef<AbortController | null>(null);
  const stickToEnd = useRef(true);
  const appliedStudioDraft = useRef<typeof studioDraft>();
  const conversations = useQuery({
    queryKey: ['conversations', notebookId],
    queryFn: async ({ signal }) => (await api.get<Conversation[]>(base, { signal })).data,
  });
  const active = selected ?? conversations.data?.[0]?.id;
  const conversationPane = useStepTransition(active ?? 'new', 0, true, 18);
  const activeTitle = conversations.data?.find(chat => chat.id === active)?.title ?? 'Research chat';
  const historyKey = ['messages', notebookId, active];
  const history = useQuery({
    queryKey: historyKey,
    enabled: Boolean(active),
    queryFn: async ({ signal }) => (await api.get<Message[]>(`${base}/${active}/messages`, { signal })).data,
  });
  const create = useMutation({
    mutationFn: async (signal?: AbortSignal) =>
      (await api.post<Conversation>(base, { title: 'New Research Chat' }, { signal })).data,
    onSuccess: chat => {
      client.setQueryData<Conversation[]>(['conversations', notebookId], list => [chat, ...(list ?? [])]);
      setSelected(chat.id);
      setStream(undefined);
      setError('');
      setStopped(false);
    },
    onError: (cause, signal) => {
      if (!signal?.aborted) setError(messageFor(cause, 'Could not create chat.'));
    },
  });
  const messages = [
    ...(history.data ?? []),
    ...(stream ? [stream.user, stream.assistant] : []),
  ];
  const busy = sending || Boolean(regenerating) || create.isPending;
  const lastContent = messages.at(-1)?.content;
  const selectedCommand = parseChatCommand(draft);
  const slashInput = /^[\t ]*\/([\w-]*(?:[\t ]+[^\r\n]*)?)$/.exec(draft);
  const hasCommandArguments = selectedCommand && /^\s*\/[\w-]+\s/.test(draft);
  const popupOpen = Boolean(composerFocused && !busy && slashInput && draft !== dismissedDraft && !hasCommandArguments);
  const commandQuery = slashInput?.[1] ?? '';
  const results = filterChatCommands(popupOpen ? commandQuery : lastCommandQuery.current);
  useLayoutEffect(() => { if (popupOpen) lastCommandQuery.current = commandQuery; }, [popupOpen, commandQuery]);
  const commandGroups = chatCommandCategories.map(category => ({
    category, commands: results.filter(item => item.category === category),
  })).filter(group => group.commands.length);
  const matchingCommands = commandGroups.flatMap(group => group.commands);
  const activeCommand = popupOpen ? matchingCommands[commandIndex] : undefined;
  const responseSettings = { ...settings, outputLanguage: settings.outputLanguage === 'auto' ? undefined : settings.outputLanguage };

  useEffect(() => {
    if (popupOpen) commandPopup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [commandIndex, popupOpen]);

  useEffect(() => { if (searchLaunch) setSearchRequest(searchLaunch); }, [searchLaunch]);
  useEffect(() => { writeResearchStorage(preferencesKey, preferences); }, [preferencesKey, preferences]);
  useEffect(() => {
    if (!settingsView) return;
    const element = settingsDialog.current;
    if (element && !element.open) element.showModal();
    const field = SETTINGS_ACTIONS[settingsView as keyof typeof SETTINGS_ACTIONS] ??
      (settingsView === 'citations' || settingsView === 'source-scope' ? settingsView : undefined);
    if (field) element?.querySelector<HTMLElement>('[data-setting="' + field + '"]')?.focus();
  }, [settingsView]);

  function updateSetting(key: Setting, value: string) {
    setPreferences(current => ({ ...current, settings: { ...current.settings, [key]: value } }));
  }

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (stickToEnd.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [lastContent, messages.length, active]);
  useLayoutEffect(() => fitComposer(composer.current), [draft]);
  useEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    let width = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== width) {
        width = entry.contentRect.width;
        fitComposer(composer.current);
      }
      if (stickToEnd.current) viewport.scrollTop = viewport.scrollHeight;
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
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

  function runComposerAction(command: Pick<ChatCommand, 'id' | 'action'>, query?: string) {
    setDraft('');
    setError('');
    if (command.action === 'search') setSearchRequest({ id: command.id, query });
    else setSettingsView(command.id);
  }

  function selectCommand(command: Pick<ChatCommand, 'id' | 'action'>) {
    if (command.action) {
      const topic = selectedCommand?.command.id === command.id ? selectedCommand.topic : undefined;
      runComposerAction(command, topic);
      return;
    }
    const next = '/' + command.id + ' ';
    setDraft(next);
    setDismissedDraft(next);
    composer.current?.focus();
  }

  function stopGeneration() {
    if (!controller.current) return;
    stoppedRequest.current = controller.current;
    controller.current.abort();
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (controller.current || busy || attaching || (!draft.trim() && !images.length)) return;
    if (/^\s*\/[a-z][a-z-]*(?:\s|$)/i.test(draft) && !selectedCommand) {
      setError('Choose a slash command from the suggestions.');
      return;
    }
    if (selectedCommand?.command.action) {
      runComposerAction(selectedCommand.command, selectedCommand.topic);
      return;
    }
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
    setStopped(false);
    stickToEnd.current = true;
    try {
      chatId ??= (await create.mutateAsync(request.signal)).id;
      if (request.signal.aborted) return;
      setSending(true);
      setDraft('');
      setImages([]);
      setStream({ user, assistant });
      const response = await authenticatedFetch(`${base}/${chatId}/messages/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, images: sentImages, sourceIds: sourceScope === 'all' ? [] : sourceIds, settings: responseSettings }),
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
        if (frame.type === 'accepted' || frame.type === 'start') {
          savedUser = true;
          user = { ...user, id: frame.userMessageId || user.id };
          if (frame.type === 'start') assistant = { ...assistant, citations: frame.citations };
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
      setDraft(current => current || text);
      setImages(current => current.length ? current : sentImages);
    } finally {
      const wasStopped = stoppedRequest.current === request;
      if (wasStopped) {
        stoppedRequest.current = null;
        setStream(undefined);
        setStopped(true);
        if (chatId) void client.invalidateQueries({ queryKey: ['messages', notebookId, chatId] });
        if (!savedUser) {
          setDraft(current => current || draft);
          setImages(current => current.length ? current : sentImages);
        }
      }
      controller.current = null;
      if (!request.signal.aborted || wasStopped) setSending(false);
    }
  }

  async function regenerate(messageId: string) {
    if (busy || !active) return;
    setRegenerating(messageId);
    setError('');
    try {
      const { data } = await api.post<Message>(`${base}/${active}/messages/${messageId}/regenerate`, { settings: responseSettings });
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
    const title = activeTitle;
    const transcript = history.data ?? [];
    const content = format === 'json'
      ? JSON.stringify({ title, notebookId, messages: transcript }, null, 2)
      : `# ${title}\n\n` + transcript.map(message => {
        const references = message.citations?.map((item, index) => `[${index + 1}] ${item.fileName}`).join('\n');
        const rendered = message.role === 'assistant' ? studyMarkdown(message.content) : message.content;
        return `## ${message.role === 'user' ? 'You' : 'Assistant'}\n\n${rendered}${references ? `\n\n${references}` : ''}`;
      }).join('\n\n');
    downloadFile(content, `conversation-${active}.${format}`, format === 'json' ? 'application/json' : 'text/markdown');
  }

  return (
    <ToastProvider>
      <section className="research-chat" aria-label="Research chat">
        <div className="research-scroll" ref={scroll} onScroll={event => {
          const element = event.currentTarget;
          stickToEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        }}>
          <div className="research-conversation">
            <ChatMenu label="Conversation menu" trigger={<>
              <MessageSquare size={14} aria-hidden="true" />
              <span title={activeTitle}>{activeTitle}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </>}>
              {close => <>
                <label>Chat history
                  <select value={active ?? ''} disabled={busy} onChange={event => {
                    stickToEnd.current = true;
                    setSelected(event.target.value);
                    setStream(undefined);
                    setError('');
                    setStopped(false);
                    close();
                  }}>
                    {!conversations.data?.length && <option value="">Research chat</option>}
                    {conversations.data?.map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
                  </select>
                </label>
                <div className="research-menu-actions">
                  <button className="work-button" type="button" disabled={busy} onClick={() => { close(); create.mutate(undefined); }}><Plus size={15} /> New chat</button>
                  <button className="work-button" type="button" disabled={!history.data?.length || busy || sharing} onClick={() => { close(); void share(); }}><Share2 size={15} /> Share conversation</button>
                  <button className="work-button" type="button" disabled={!history.data?.length} onClick={() => { close(); exportHistory('md'); }}><Download size={15} /> Download Markdown</button>
                  <button className="work-button" type="button" disabled={!history.data?.length} onClick={() => { close(); exportHistory('json'); }}><Download size={15} /> Download JSON</button>
                </div>
              </>}
            </ChatMenu>
          </div>
          <div className="research-messages" ref={conversationPane}>
            {conversations.isPending || (active && history.isPending && !stream) ? <p role="status">Loading chat history…</p> :
              conversations.isError || history.isError ? <div className="work-empty"><p>Chat history could not load.</p><button className="work-button" onClick={() => void (conversations.isError ? conversations.refetch() : history.refetch())}>Retry</button></div> :
              !messages.length && <div className="work-empty"><MessageSquare size={24} /><h2>What are you researching?</h2><p>Ask a question about your sources or start with a summary.</p><button className="work-button" onClick={() => selectCommand({ id: 'summarize' })}>Summarize my sources</button></div>}
            {messages.filter(message => message.content || message.images?.length).map(message => (
              <ChatMessage key={message.id} message={{ ...message, followUps: message.followUps ?? message.follow_ups }}
                notebookId={notebookId} conversationId={active ?? ''} onRegenerate={regenerate} onSaveNote={onSaveNote}
                onCitationsClick={(messageId, citations) => setCitation({ messageId, citations })}
                inlineCitations={inlineCitations} regeneratingId={regenerating} loading={busy || message.id === stream?.assistant.id}
                partial={message.id === stream?.assistant.id}
                preparingStudy={message.id === stream?.assistant.id && Boolean(parseChatCommand(stream.user.content)?.command.study)}
              />
            ))}
            {sending && <p className="research-progress" role="status">{stream?.assistant.content ? 'Writing response…' : 'Reviewing sources…'}</p>}
          </div>
        </div>
        <form className="research-composer" onSubmit={send}>
          {error && <p className="work-error" role="alert">{error}</p>}
          {stopped && <p className="research-stop-status" role="status">Generation stopped.</p>}
          {images.length > 0 && <div className="research-attachments">
            {images.map((image, index) => <div key={index}>
              <img src={`data:${image.mimeType};base64,${image.data}`} alt={`Attachment ${index + 1}`} />
              <button className="work-button work-icon-button" type="button" aria-label={`Remove attachment ${index + 1}`} onClick={() => setImages(current => current.filter((_, i) => i !== index))}><X size={14} /></button>
            </div>)}
          </div>}
          <div className="research-command-popup" ref={commandPopup} data-open={popupOpen} aria-hidden={!popupOpen}>
            <div className="research-command-heading"><strong>Commands</strong><span>↑ ↓ Navigate · Enter Select</span></div>
            {matchingCommands.length === 0 && <p className="work-muted" role="status">No matching commands. Try a different name.</p>}
            <div id={commandId} role="listbox" aria-label="Slash commands">
              {commandGroups.map(({ category, commands }) => {
                const Icon = COMMAND_ICONS[category];
                return <div key={category} role="group" aria-label={category}>
                  <div className="research-command-category" aria-hidden="true">{category}</div>
                  {commands.map(command => <button type="button" role="option" key={command.id} id={commandId + '-' + command.id}
                    tabIndex={-1} aria-selected={command.id === activeCommand?.id}
                    onPointerDown={event => event.preventDefault()} onClick={() => selectCommand(command)}>
                    <Icon size={16} aria-hidden="true" />
                    <span><strong>/{command.id}</strong><small>{command.description}</small></span>
                  </button>)}
                </div>;
              })}
            </div>
          </div>
          <textarea ref={composer} aria-label="Message" rows={2} value={draft} placeholder="Ask a question or type / for commands…"
            aria-autocomplete="list" aria-controls={popupOpen ? commandId : undefined}
            aria-activedescendant={activeCommand ? commandId + '-' + activeCommand.id : undefined}
            aria-describedby={selectedCommand && !popupOpen ? commandId + '-description' : undefined}
            onFocus={() => setComposerFocused(true)} onBlur={() => setComposerFocused(false)}
            onChange={event => { setDraft(event.target.value); setDismissedDraft(undefined); setCommandIndex(0); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (popupOpen) {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  setDismissedDraft(draft);
                  return;
                }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  if (matchingCommands.length) {
                    event.preventDefault();
                    const direction = event.key === 'ArrowDown' ? 1 : -1;
                    setCommandIndex(current => (current + direction + matchingCommands.length) % matchingCommands.length);
                  }
                  return;
                }
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  if (activeCommand) selectCommand(activeCommand);
                  return;
                }
              }
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} />
          {selectedCommand && !popupOpen && <p className="research-command-description" id={commandId + '-description'}>
            {selectedCommand.command.description} Add instructions or send.
          </p>}
          <div className="research-composer-controls">
            <div className="research-composer-tools">
              <input type="file" hidden ref={attachment} multiple accept="image/jpeg,image/png,image/gif,image/webp" onChange={event => {
                void attach(Array.from(event.target.files ?? []));
                event.target.value = '';
              }} />
              <button className="work-button work-icon-button" type="button" disabled={busy || attaching || images.length >= 3}
                aria-label={attaching ? 'Reading images' : 'Attach image'} title="Attach image" onClick={() => attachment.current?.click()}>
                <Paperclip size={16} aria-hidden="true" />
              </button>
            </div>
            <div className="research-composer-send">
              <button className="work-button arivu-composer-badge" type="button" aria-label="Arivu model information"
                title="Arivu model information" onClick={() => setSettingsView('model')}><Sparkles size={14} aria-hidden="true" /> {ARIVU_IDENTITY}</button>
              {sending ? <button className="work-button work-primary research-send-button" type="button" aria-label="Stop generation"
                title="Stop generation" onClick={stopGeneration}><Square size={14} aria-hidden="true" /></button>
                : <button className="work-button work-primary research-send-button" type="submit" aria-label="Send" title="Send"
                  disabled={busy || attaching || conversations.isPending || (!draft.trim() && !images.length)}><ArrowUp size={17} aria-hidden="true" /></button>}
            </div>
          </div>
        </form>
      </section>
      <NotebookSearchWorkspace notebookId={notebookId} selectedIds={sourceIds} launch={searchRequest} onOpenSource={onOpenSource} />
      <dialog className="work-dialog research-response-dialog" ref={settingsDialog} aria-labelledby={settingsTitleId}
        onClose={() => { if (!settingsDialog.current?.open) setSettingsView(undefined); }}>
        <header><h2 id={settingsTitleId}>{settingsView === 'model' ? 'Model information' :
          settingsView === 'language' ? 'Response language' : 'Response settings'}</h2>
          <button className="work-button work-icon-button" type="button" aria-label="Close response settings"
            onClick={() => settingsDialog.current?.close()}><X size={17} /></button>
        </header>
        {settingsView === 'language' ? <SettingsDropdown name="outputLanguage" label="Output language"
          value={settings.outputLanguage} options={settingOptions('outputLanguage')} onChange={value => updateSetting('outputLanguage', value)} /> : <ArivuIdentity />}
        {settingsView && settingsView !== 'model' && settingsView !== 'language' && <div className="response-settings-grid">
          {RESPONSE_FIELDS.map(({ key, label }) => <SettingsDropdown key={key} name={key} label={label}
            value={settings[key]} options={settingOptions(key)} onChange={value => updateSetting(key, value)} />)}
          <SettingsDropdown name="citations" label="Citation display" value={inlineCitations ? 'inline' : 'list'} options={CITATION_OPTIONS}
            onChange={value => setPreferences(current => ({ ...current, inlineCitations: value === 'inline' }))} />
          <SettingsDropdown name="source-scope" label="Chat source scope" value={sourceScope} options={SCOPE_OPTIONS}
            className="response-settings-scope" onChange={value => setPreferences(current =>
              ({ ...current, sourceScope: value === 'all' ? 'all' : 'selection' }))} />
          {settingsView === 'source-scope' && <fieldset className="research-source-scope">
            <legend>Notebook source selection</legend>
            {sources.length === 0 && <p className="work-muted">Add sources and wait for them to be ready.</p>}
            {sources.map(source => <label key={source.id} className="research-check">
              <input type="checkbox" checked={sourceIds.includes(source.id)} onChange={event =>
                onSelectionChange?.(event.target.checked ? [...sourceIds, source.id] : sourceIds.filter(id => id !== source.id))} /> {source.name}
            </label>)}
          </fieldset>}
        </div>}
      </dialog>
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
