import { isValidElement, lazy, Suspense, useLayoutEffect, useMemo, useRef, type ReactElement } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const CodeBlock = lazy(() => import('./MarkdownCodeBlock'));

interface MarkdownNode {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
}

function linkCitations(count: number) {
  return () => (tree: MarkdownNode) => {
    function visit(node: MarkdownNode) {
      if (!node.children || ['link', 'linkReference', 'code', 'inlineCode'].includes(node.type)) return;
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value) {
          visit(child);
          return [child];
        }
        const text = child.value;
        const fragments: MarkdownNode[] = [];
        let cursor = 0;
        for (const match of text.matchAll(/\[(\d+)\]/g)) {
          const number = Number(match[1]);
          const index = match.index ?? 0;
          if (number < 1 || number > count) continue;
          fragments.push({ type: 'text', value: text.slice(cursor, index) });
          fragments.push({ type: 'link', url: `#sp-citation-${number}`, children: [{ type: 'text', value: match[0] }] });
          cursor = index + match[0].length;
        }
        return [...fragments, { type: 'text', value: text.slice(cursor) }];
      });
    }
    visit(tree);
  };
}

export default function MarkdownRenderer({ content, citationCount = 0, onCitation }: {
  content: string;
  citationCount?: number;
  onCitation?: (number: number) => void;
}) {
  // Keep citation buttons mounted when focus changes elsewhere in Chat.
  const citationHandler = useRef(onCitation);
  useLayoutEffect(() => { citationHandler.current = onCitation; }, [onCitation]);
  const interactiveCitations = Boolean(onCitation);
  const components = useMemo<Components>(() => ({
    pre: ({ children }) => {
      if (!isValidElement(children)) return <pre>{children}</pre>;
      const { className, children: code } = (children as ReactElement<{ className?: string; children?: string }>).props;
      const source = String(code ?? '').replace(/\n$/, '');
      return <Suspense fallback={<pre><code>{source}</code></pre>}>
        <CodeBlock code={source} language={className?.replace(/^language-/, '')} />
      </Suspense>;
    },
    table: ({ children }) => <div className="work-table-scroll"><table>{children}</table></div>,
    a: ({ href, children }) => {
      const marker = href?.match(/^#sp-citation-(\d+)$/);
      if (marker && interactiveCitations) return <button type="button" className="work-citation" aria-label={`Open reference ${marker[1]}`}
        onClick={() => citationHandler.current?.(Number(marker[1]))}>{children}</button>;
      return <a href={href} target="_blank" rel="noreferrer">{children}</a>;
    },
  }), [interactiveCitations]);

  return (
    <div className="work-markdown">
      <ReactMarkdown remarkPlugins={citationCount ? [remarkGfm, linkCitations(citationCount)] : [remarkGfm]} components={components}>{content}</ReactMarkdown>
    </div>
  );
}
