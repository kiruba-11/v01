import { useState, useEffect } from 'react';
import { FileText, Globe, Database, AlertCircle, CheckCircle, ChevronDown, ChevronUp, ExternalLink, Copy } from 'lucide-react';
import api from '../lib/api';

interface Source {
  id: string;
  file_name: string;
  file_type: string;
  file_size?: number;
  extraction_status: string;
  source_title?: string;
  source_url?: string;
  created_at?: string;
  [key: string]: any;
}

interface SourceWithRelevance extends Source {
  relevanceScore?: number;
  snippet?: string;
  matchType?: 'keyword' | 'semantic';
}

interface SourcePanelProps {
  sources: SourceWithRelevance[];
  isLoading?: boolean;
  error?: string;
}

interface SourceDetail {
  id: string;
  file_name: string;
  file_type: string;
  extraction_status: string;
  source_title?: string;
  source_url?: string;
  chunks?: Array<{
    chunk_index: number;
    content: string;
    location_metadata?: any;
  }>;
}

export default function SourcePanel({
  sources,
  isLoading = false,
  error,
}: SourcePanelProps) {
  const [detailCache, setDetailCache] = useState<Record<string, SourceDetail>>({});
  const [loadingDetails, setLoadingDetails] = useState<Record<string, boolean>>({});
  const [expandedSources, setExpandedSources] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);

  // Load source details for sources that have them
  useEffect(() => {
    const loadDetails = async () => {
      for (const source of sources) {
        if (!detailCache[source.id] && !loadingDetails[source.id]) {
          setLoadingDetails(prev => ({ ...prev, [source.id]: true }));
          try {
            const res = await api.get(`/notebooks/sources/${source.id}`);
            setDetailCache(prev => ({
              ...prev,
              [source.id]: res.data,
            }));
          } catch (err) {
            console.error(`Failed to load source ${source.id}`, err);
          } finally {
            setLoadingDetails(prev => ({ ...prev, [source.id]: false }));
          }
        }
      }
    };
    if (sources.length > 0) {
      loadDetails();
    }
  }, [sources, detailCache, loadingDetails]);

  // Toggle source expansion
  const toggleSource = (sourceId: string) => {
    setExpandedSources(prev => {
      const next = new Set(prev);
      if (next.has(sourceId)) {
        next.delete(sourceId);
      } else {
        next.add(sourceId);
      }
      return next;
    });
  };

  // Get source icon based on type
  const getSourceIcon = (fileType: string) => {
    if (!fileType) return <FileText style={{ width: '14px', height: '14px' }} />;
    if (fileType.includes('url') || fileType.includes('web') || fileType.includes('html') || fileType.includes('http')) {
      return <Globe style={{ width: '14px', height: '14px' }} />;
    }
    if (fileType.includes('pdf')) {
      return <FileText style={{ width: '14px', height: '14px' }} />;
    }
    if (fileType.includes('csv') || fileType.includes('xlsx') || fileType.includes('sheet')) {
      return <Database style={{ width: '14px', height: '14px' }} />;
    }
    return <FileText style={{ width: '14px', height: '14px' }} />;
  };

  // Get status indicator
  const getStatusIndicator = (status: string) => {
    switch (status) {
      case 'completed':
        return { Icon: CheckCircle, color: '#10b981' };
      case 'processing':
        return { Icon: AlertCircle, color: '#f59e0b' };
      case 'failed':
        return { Icon: AlertCircle, color: '#ef4444' };
      default:
        return { Icon: AlertCircle, color: '#6b7280' };
    }
  };

  // Copy snippet to clipboard
  const handleCopySnippet = (text: string, sourceId: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(sourceId);
      setTimeout(() => setCopied(null), 2000);
    });
  };

  // Render relevance score chip
  const renderRelevanceChip = (relevanceScore?: number) => {
    if (relevanceScore === undefined) return null;
    const level = relevanceScore > 0.8 ? 'high' : relevanceScore > 0.5 ? 'medium' : 'low';
    const styles = {
      high: { background: 'rgba(16, 185, 129, 0.1)', color: '#10b981', borderColor: '#10b981' },
      medium: { background: 'rgba(234, 179, 8, 0.1)', color: '#eab308', borderColor: '#eab308' },
      low: { background: 'rgba(100, 116, 139, 0.1)', color: '#64748b', borderColor: '#64748b' },
    };
    const label = level === 'high' ? 'High' : level === 'medium' ? 'Medium' : 'Low';
    const s = styles[level];
    return (
      <span
        style={{
          padding: '2px 8px',
          fontSize: '10px',
          fontWeight: 500,
          borderRadius: '9999px',
          border: `1px solid ${s.borderColor}`,
          backgroundColor: s.background,
          color: s.color,
        }}
        title={`Relevance: ${(relevanceScore * 100).toFixed(1)}%`}
      >
        {label}
      </span>
    );
  };

  if (isLoading) {
    return (
      <div style={{
        padding: '16px',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
          <AlertCircle style={{ width: '16px', height: '16px', animation: 'spin 1s linear infinite' }} />
          <span>Loading sources...</span>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{
        padding: '16px',
        backgroundColor: 'rgba(239, 68, 68, 0.05)',
        border: '1px solid rgba(239, 68, 68, 0.2)',
        borderRadius: '8px',
        color: '#ef4444',
      }}>
        {error}
      </div>
    );
  }

  if (!sources || sources.length === 0) {
    return (
      <div style={{
        padding: '24px 16px',
        textAlign: 'center',
        color: 'var(--text-muted)',
        backgroundColor: 'var(--card-bg)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
      }}>
        <div style={{
          width: '48px',
          height: '48px',
          borderRadius: '12px',
          background: 'var(--bg-tertiary)',
          border: '1px solid var(--border-color)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 12px',
        }}>
          <FileText style={{ width: '24px', height: '24px', color: 'var(--text-muted)' }} />
        </div>
        <div style={{ fontWeight: 500, marginBottom: '4px' }}>No sources used</div>
        <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
          Sources will appear here when AI responses reference them.
        </div>
      </div>
    );
  }

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      maxHeight: '400px',
      overflowY: 'auto',
    }}>
      {/* Header with count */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 4px 8px',
        borderBottom: '1px solid var(--border-color)',
        marginBottom: '8px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>Sources Used</span>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', background: 'var(--bg-tertiary)', padding: '2px 6px', borderRadius: '4px' }}>
            {sources.length}
          </span>
        </div>
      </div>

      {/* Sources List */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {sources.map((source) => {
          const detail = detailCache[source.id];
          const isLoadingDetail = loadingDetails[source.id];
          const isExpanded = expandedSources.has(source.id);
          const status = getStatusIndicator(source.extraction_status || 'completed');

          return (
            <div
              key={source.id}
              style={{
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                background: 'var(--bg-secondary)',
                overflow: 'hidden',
              }}
            >
              {/* Source Header */}
              <div
                onClick={() => isExpanded ? toggleSource(source.id) : toggleSource(source.id)}
                style={{
                  padding: '10px 12px',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  justifyContent: 'space-between',
                  borderBottom: isExpanded ? '1px solid var(--border-color)' : 'none',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flex: 1, minWidth: 0 }}>
                  <span style={{ flexShrink: 0, color: 'var(--text-muted)' }}>
                    {getSourceIcon(source.file_type)}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      fontSize: '13px',
                      fontWeight: 500,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}>
                      {source.file_name || source.source_title || 'Unknown Source'}
                    </div>
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '11px',
                      color: 'var(--text-muted)',
                    }}>
                      <span>{source.file_type || 'document'}</span>
                      <span style={{ color: status.color, display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <status.Icon style={{ width: '12px', height: '12px' }} />
                        <span>{source.extraction_status}</span>
                      </span>
                      {source.relevanceScore !== undefined && renderRelevanceChip(source.relevanceScore)}
                      {source.source_url && (
                        <Globe style={{ width: '10px', height: '10px' }} />
                      )}
                    </div>
                  </div>
                </div>
                {isExpanded ? (
                  <ChevronUp style={{ width: '14px', height: '14px', color: 'var(--text-muted)' }} />
                ) : (
                  <ChevronDown style={{ width: '14px', height: '14px', color: 'var(--text-muted)' }} />
                )}
              </div>

              {/* Expanded Details */}
              {isExpanded && (
                <div style={{
                  padding: '12px',
                  backgroundColor: 'var(--bg-tertiary)',
                  borderTop: '1px solid var(--border-color)',
                }}>
                  {source.snippet && (
                    <div style={{ marginBottom: '8px' }}>
                      <div style={{
                        fontSize: '11px',
                        fontWeight: 500,
                        color: 'var(--text-muted)',
                        marginBottom: '4px',
                      }}>
                        Match:
                      </div>
                      <pre style={{
                        fontSize: '12px',
                        lineHeight: '1.4',
                        color: 'var(--text-primary)',
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        background: 'var(--card-bg)',
                        padding: '8px',
                        borderRadius: '4px',
                        border: '1px solid var(--border-color)',
                      }}>
                        {source.snippet}
                      </pre>
                      <button
                        onClick={() => handleCopySnippet(source.snippet!, source.id)}
                        style={{
                          marginTop: '4px',
                          background: 'transparent',
                          border: 'none',
                          color: 'var(--text-muted)',
                          cursor: 'pointer',
                          fontSize: '11px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px',
                        }}
                        title="Copy snippet"
                      >
                        {copied === source.id ? 'Copied!' : (
                          <Copy style={{ width: '10px', height: '10px' }} />
                        )}
                      </button>
                    </div>
                  )}

                  {isLoadingDetail ? (
                    <div style={{
                      padding: '16px',
                      textAlign: 'center',
                      color: 'var(--text-muted)',
                      fontSize: '12px',
                    }}>
                      Loading details...
                    </div>
                  ) : detail?.chunks && detail.chunks.length > 0 ? (
                    <details style={{ marginTop: '8px' }}>
                      <summary style={{
                        fontSize: '11px',
                        fontWeight: 500,
                        color: 'var(--accent-color)',
                        cursor: 'pointer',
                        marginBottom: '4px',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                      }}>
                        <ExternalLink style={{ width: '10px', height: '10px' }} />
                        {detail.chunks.length} chunks
                      </summary>
                      <div style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                        maxHeight: '150px',
                        overflowY: 'auto',
                      }}>
                        {detail.chunks.slice(0, 3).map((chunk) => (
                          <div
                            key={chunk.chunk_index}
                            style={{
                              fontSize: '11px',
                              padding: '8px',
                              background: 'var(--bg-primary)',
                              borderRadius: '4px',
                              border: '1px solid var(--border-color)',
                            }}
                          >
                            <div style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                              color: 'var(--text-muted)',
                              marginBottom: '2px',
                            }}>
                              <span>Chunk #{chunk.chunk_index + 1}</span>
                              {chunk.location_metadata?.page && <span>Page {chunk.location_metadata.page}</span>}
                            </div>
                            <pre style={{
                              fontSize: '11px',
                              lineHeight: '1.4',
                              color: 'var(--text-primary)',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              margin: 0,
                            }}>
                              {chunk.content.slice(0, 150)}
                              {chunk.content.length > 150 ? '...' : ''}
                            </pre>
                          </div>
                        ))}
                        {detail.chunks.length > 3 && (
                          <div style={{
                            textAlign: 'center',
                            fontSize: '11px',
                            color: 'var(--text-muted)',
                            padding: '4px',
                          }}>
                            +{detail.chunks.length - 3} more chunks
                          </div>
                        )}
                      </div>
                    </details>
                  ) : detail && (
                    <div style={{
                      fontSize: '11px',
                      color: 'var(--text-muted)',
                      marginTop: '8px',
                      padding: '4px',
                    }}>
                      No chunks available
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}