import { useState } from 'react';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTheme } from '../context/ThemeContext';

export default function MarkdownCodeBlock({ code, language }: { code: string; language?: string }) {
  const { theme } = useTheme();
  const [status, setStatus] = useState('Copy code');
  return <div className="work-code">
    <div className="work-code-bar"><span>{language ?? 'Text'}</span><button className="work-button" onClick={async () => {
      try { await navigator.clipboard.writeText(code); setStatus('Copied'); } catch { setStatus('Copy failed'); }
    }}>{status}</button></div>
    <SyntaxHighlighter language={language ?? 'text'} style={theme === 'dark' ? oneDark : oneLight} customStyle={{ margin: 0, fontFamily: 'var(--font-code)', fontSize: 'var(--type-code)' }} codeTagProps={{ style: { fontFamily: 'var(--font-code)', fontSize: 'var(--type-code)' } }} wrapLongLines>{code}</SyntaxHighlighter>
  </div>;
}
