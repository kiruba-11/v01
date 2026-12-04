import { useState, useEffect } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import api from '../lib/api';
import MarkdownRenderer from '../components/MarkdownRenderer';
import { studyMarkdown } from '../lib/chatStudy';
import { Copy, ExternalLink, ArrowLeft, MessageSquare, FileText, Clock } from 'lucide-react';

export default function ShareView() {
  const { type, token } = useParams<{ type: string; token: string }>();
  const navigate = useNavigate();

  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!type || !token) {
      setError('Invalid share link');
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setError(null);
    setLoading(true);
    setData(null);
    const fetchSharedData = async () => {
      try {
        const endpoint = type === 'conversation'
          ? `/sharing/public/conversation/${token}`
          : `/sharing/public/shared/${token}`;

        const response = await api.get(endpoint, { signal: controller.signal });
        setData(response.data);
      } catch (err: any) {
        if (controller.signal.aborted) return;
        if (err.response?.status === 404) {
          setError('This shared link has expired or does not exist');
        } else {
          setError('Failed to load shared content');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    void fetchSharedData();
    return () => controller.abort();
  }, [type, token]);

  const copyLink = () => {
    void navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    }).catch(() => {
      setCopied(false);
      window.prompt('Copy this share link', window.location.href);
    });
  };

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        padding: '20px',
        fontFamily: 'var(--font-body)',
        background: 'var(--bg-primary)',
        color: 'var(--text-primary)',
      }}>
        <div style={{
          width: '40px',
          height: '40px',
          border: '3px solid var(--border-color)',
          borderTopColor: 'var(--accent-color)',
          borderRadius: '50%',
          animation: 'spin 1s linear infinite'
        }} />
        <p style={{ marginTop: '16px', color: 'var(--text-secondary)' }}>Loading shared content...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        padding: '20px',
        fontFamily: 'var(--font-body)',
        background: 'var(--bg-primary)',
        color: 'var(--text-primary)',
        textAlign: 'center',
      }}>
        <div style={{
          width: '80px',
          height: '80px',
          borderRadius: '50%',
          background: 'var(--error-bg)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: '16px'
        }}>
          <MessageSquare style={{ width: '32px', height: '32px', color: 'var(--error-text)' }} />
        </div>
        <h1 style={{ margin: '0 0 8px 0', fontSize: '24px' }}>Unable to Load Content</h1>
        <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px 0' }}>{error}</p>
        <button className="work-button work-primary"
          onClick={() => navigate('/')}
        >
          Go to Home
        </button>
      </div>
    );
  }

  if (!data) {
    return null;
  }

  const isConversation = type === 'conversation';

  return (
    <main className="public-share-page" style={{
      maxWidth: '900px',
      margin: '0 auto',
      fontFamily: 'var(--font-body)',
      background: 'var(--bg-primary)',
      color: 'var(--text-primary)',
    }}>
      {/* Header */}
      <div className="public-share-header" style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: '24px',
        paddingBottom: '16px',
        borderBottom: '1px solid var(--border-color)',
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
            <span style={{
              fontSize: '12px',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.5px',
              color: 'var(--accent-color)',
              background: 'var(--accent-soft)',
              padding: '4px 10px',
              borderRadius: '20px',
            }}>
              Public Share
            </span>
            {isConversation && (
              <span style={{
                fontSize: '11px',
                color: 'var(--text-muted)',
                background: 'var(--bg-tertiary)',
                padding: '2px 8px',
                borderRadius: '10px',
              }}>
                Conversation
              </span>
            )}
            {!isConversation && (
              <span style={{
                fontSize: '11px',
                color: 'var(--text-muted)',
                background: 'var(--bg-tertiary)',
                padding: '2px 8px',
                borderRadius: '10px',
              }}>
                Notebook
              </span>
            )}
          </div>
          <h1 style={{ margin: '0 0 4px 0', fontSize: '28px', fontWeight: 700 }}>
            {isConversation ? data.conversation?.title : data.notebook?.name}
          </h1>
          <p style={{ margin: 0, color: 'var(--text-secondary)' }}>
            {isConversation
              ? `From notebook: ${data.conversation?.notebookName}`
              : data.notebook?.description || 'No description'}
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          <button className="work-button"
            onClick={copyLink}
            title="Copy share link"
          >
            <Copy style={{ width: '16px', height: '16px' }} />
            {copied ? 'Copied!' : 'Copy Link'}
          </button>
          <Link className="work-button work-primary"
            to={`/notebooks/${isConversation ? data.conversation?.notebookId : data.notebook?.id}`}
          >
            <ArrowLeft style={{ width: '16px', height: '16px' }} />
            Open notebook
          </Link>
        </div>
      </div>

      {/* Meta Info */}
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: '16px',
        marginBottom: '24px',
        padding: '16px',
        background: 'var(--card-bg)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <FileText style={{ width: '16px', height: '16px', color: 'var(--accent-color)' }} />
          <span>Shared by: <strong>{data.sharedBy}</strong></span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Clock style={{ width: '16px', height: '16px', color: 'var(--accent-color)' }} />
          <span>Shared: <strong>{formatDate(data.sharedAt)}</strong></span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <ExternalLink style={{ width: '16px', height: '16px', color: 'var(--accent-color)' }} />
          <span>Views: <strong>{data.accessCount}</strong></span>
        </div>
      </div>

      {/* Content */}
      {isConversation && data.messages && data.messages.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {data.messages.map((msg: any, index: number) => (
            <div
              key={msg.id || index}
              style={{
                background: 'var(--card-bg)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '16px',
              }}
            >
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                marginBottom: '12px',
                paddingBottom: '10px',
                borderBottom: '1px solid var(--border-color)',
              }}>
                <div style={{
                  width: '28px',
                  height: '28px',
                  borderRadius: '50%',
                  background: msg.role === 'user' ? 'var(--primary-fill)' : 'var(--bg-tertiary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: msg.role === 'user' ? 'var(--accent-text)' : 'var(--text-secondary)',
                  fontWeight: 600,
                  fontSize: '12px',
                }}>
                  {msg.role === 'user' ? 'U' : 'AI'}
                </div>
                <div>
                  <div style={{ fontWeight: 600, textTransform: 'capitalize' }}>
                    {msg.role === 'user' ? 'You' : 'Assistant'}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                    {formatDate(msg.created_at)}
                  </div>
                </div>
              </div>

              <div style={{
                ...(msg.role === 'user' ? { color: 'var(--text-primary)' } : {}),
              }}>
                {msg.role === 'assistant' ? (
                  <MarkdownRenderer content={studyMarkdown(msg.content)} />
                ) : (
                  <div className="public-share-message" style={{ whiteSpace: 'pre-wrap' }}>{msg.content}</div>
                )}
              </div>

              {msg.citations && msg.citations.length > 0 && (
                <div style={{ marginTop: '12px', paddingTop: '12px', borderTop: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '8px', textTransform: 'uppercase' }}>
                    Sources
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    {msg.citations.map((cit: any, idx: number) => (
                      <span
                        key={idx}
                        style={{
                          fontSize: '11px',
                          padding: '4px 8px',
                          background: 'var(--bg-tertiary)',
                          border: '1px solid var(--border-color)',
                          borderRadius: '4px',
                          color: 'var(--text-secondary)',
                        }}
                        title={cit.snippet}
                      >
                        [{idx + 1}] {cit.fileName}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : !isConversation ? (
        <div style={{
          textAlign: 'center',
          padding: '48px 24px',
          background: 'var(--card-bg)',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
        }}>
          <div style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            background: 'var(--bg-tertiary)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 16px',
            color: 'var(--text-muted)',
          }}>
            <FileText style={{ width: '28px', height: '28px' }} />
          </div>
          <h2 style={{ margin: '0 0 8px 0', fontSize: '20px' }}>Shared Notebook</h2>
          <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px 0' }}>
            Open the notebook in SourcePilot if you have access.
          </p>
          <Link className="work-button work-primary"
            to={`/notebooks/${data.notebook?.id}`}
          >
            <ArrowLeft style={{ width: '18px', height: '18px' }} />
            Open notebook
          </Link>
        </div>
      ) : (
        <div style={{
          textAlign: 'center',
          padding: '48px 24px',
          background: 'var(--card-bg)',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
        }}>
          <div style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            background: 'var(--bg-tertiary)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 16px',
            color: 'var(--text-muted)',
          }}>
            <MessageSquare style={{ width: '28px', height: '28px' }} />
          </div>
          <h2 style={{ margin: '0 0 8px 0', fontSize: '20px' }}>No Messages in Conversation</h2>
          <p style={{ color: 'var(--text-secondary)', margin: '0' }}>
            This conversation doesn't have any messages yet.
          </p>
        </div>
      )}
    </main>
  );
}
