import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Expand, Focus, Maximize, Minus, Plus, RotateCcw, Sparkles } from 'lucide-react';
import type { MapData, StudioReference } from '../../../shared/studioReports.js';
import { connector, exportMap, labelLines, layoutMap, mapColor, NODE_HEIGHT, NODE_WIDTH } from '../lib/studioMap';
import { StudioKnowledgeDialog } from './StudioKnowledgeDialog';

type View = { x: number; y: number; scale: number };
const initialView = { x: 12, y: 12, scale: 1 };

export default function StudioMindMap({ title, data, references, busy, status, error, onClose, onExpand, onRegenerate, onOpenSource }: {
  title: string; data: MapData; references: StudioReference[]; busy?: boolean; status?: string; error?: string;
  onClose: () => void; onExpand?: (index: number) => void; onOpenSource?: (id: string) => void; onRegenerate: () => void;
}) {
  const [open, setOpen] = useState(() => new Set([0, ...data.nodes.flatMap((item, i) => item.parent === 0 ? [i] : [])]));
  const [selected, setSelected] = useState(0);
  const [exportError, setExportError] = useState('');
  const [wide, setWide] = useState(false);
  const canvas = useRef<SVGSVGElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<SVGGElement>(null);
  const view = useRef<View>(initialView);
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean }>();
  const reduce = useReducedMotion();
  const layout = useMemo(() => layoutMap(data, open), [data, open]);
  const { points, children, byId, width, height } = layout;
  const active = data.nodes[selected] ?? data.nodes[0];

  const move = useCallback((next: View) => {
    view.current = next;
    viewport.current?.setAttribute('transform', `translate(${next.x} ${next.y}) scale(${next.scale})`);
  }, []);
  const fit = useCallback(() => {
    const bounds = canvas.current?.getBoundingClientRect();
    if (!bounds || bounds.width <= 20 || bounds.height <= 20) return;
    const scale = Math.min(1.25, (bounds.width - 20) / width, (bounds.height - 20) / height);
    move({ x: (bounds.width - width * scale) / 2, y: (bounds.height - height * scale) / 2, scale });
  }, [height, move, width]);
  const initialFit = useRef(false);
  useEffect(() => {
    if (initialFit.current) return;
    const frame = requestAnimationFrame(() => { fit(); initialFit.current = true; });
    return () => cancelAnimationFrame(frame);
  }, [fit]);

  const zoom = useCallback((factor: number, x?: number, y?: number) => {
    const bounds = canvas.current?.getBoundingClientRect();
    if (!bounds) return;
    const current = view.current;
    const atX = x ?? bounds.width / 2;
    const atY = y ?? bounds.height / 2;
    const scale = Math.max(Math.min(0.04, current.scale), Math.min(3, current.scale * factor));
    const ratio = scale / current.scale;
    move({ x: atX - (atX - current.x) * ratio, y: atY - (atY - current.y) * ratio, scale });
  }, [move]);
  useEffect(() => {
    const element = canvas.current;
    function wheel(event: WheelEvent) {
      event.preventDefault();
      const bounds = element!.getBoundingClientRect();
      zoom(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) * 0.004), event.clientX - bounds.left, event.clientY - bounds.top);
    }
    element?.addEventListener('wheel', wheel, { passive: false });
    return () => element?.removeEventListener('wheel', wheel);
  }, [zoom]);

  function reset() {
    const height = canvas.current?.clientHeight ?? 0;
    move({ x: initialView.x, y: height / 2 - points[0].y - NODE_HEIGHT / 2, scale: 1 });
  }

  function panStart(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  }

  function panMove(event: PointerEvent<SVGSVGElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x, dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    if (!current.moved) event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: true };
    move({ ...view.current, x: view.current.x + dx, y: view.current.y + dy });
  }

  function select(id: number) {
    setSelected(id);
    if (!children[id].length) return;
    setOpen(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function fullscreen() {
    if (document.fullscreenElement === frame.current) await document.exitFullscreen();
    else if (frame.current?.requestFullscreen && document.fullscreenEnabled) {
      try { await frame.current.requestFullscreen(); } catch { setWide(value => !value); }
    } else setWide(value => !value);
  }

  async function download(format: 'svg' | 'png') {
    setExportError('');
    try { await exportMap(data, title, format); }
    catch { setExportError(`Could not export ${format.toUpperCase()}. Try another format.`); }
  }

  return <StudioKnowledgeDialog title={title} onClose={onClose} className={`knowledge-map-dialog${wide ? ' knowledge-map-wide' : ''}`}
    actions={<button className="work-button" disabled={busy} onClick={onRegenerate}><RotateCcw size={15} /> Regenerate</button>}>
    <div className="knowledge-map-frame" ref={frame}>
      <div className="knowledge-map-toolbar work-actions" role="group" aria-label="Map controls">
        <button className="work-button" title="Zoom out" aria-label="Zoom out" onClick={() => zoom(0.8)}><Minus size={16} /></button>
        <button className="work-button" title="Zoom in" aria-label="Zoom in" onClick={() => zoom(1.25)}><Plus size={16} /></button>
        <button className="work-button" onClick={fit}><Focus size={16} /> Fit</button>
        <button className="work-button" onClick={reset}><RotateCcw size={15} /> Reset view</button>
        <button className="work-button" onClick={() => void fullscreen()} aria-pressed={wide}><Maximize size={15} /> Fullscreen</button>
        <button className="work-button" onClick={() => void download('png')}>PNG</button>
        <button className="work-button" onClick={() => void download('svg')}>SVG</button>
      </div>
      {exportError && <p className="knowledge-map-status" role="alert">{exportError}</p>}
      <div className="knowledge-map-grid">
        <svg ref={canvas} className="knowledge-map-canvas" aria-label="Interactive mind map" tabIndex={0}
          onPointerDown={panStart} onPointerMove={panMove} onPointerUp={() => { drag.current = undefined; }} onPointerCancel={() => { drag.current = undefined; }}
          onPointerLeave={() => { if (!drag.current?.moved) drag.current = undefined; }}
          onKeyDown={event => {
            if (event.target !== event.currentTarget) return;
            const shifts: Record<string, [number, number]> = { ArrowLeft: [48, 0], ArrowRight: [-48, 0], ArrowUp: [0, 48], ArrowDown: [0, -48] };
            if (shifts[event.key]) {
              event.preventDefault();
              const [x, y] = shifts[event.key];
              move({ ...view.current, x: view.current.x + x, y: view.current.y + y });
            }
          }}>
          <g ref={viewport}>
            <AnimatePresence initial={!reduce}>
              {points.slice(1).map(point => <motion.path key={point.id} className="knowledge-map-link" d={connector(byId.get(data.nodes[point.id].parent)!, point)}
                initial={reduce ? false : { pathLength: 0, opacity: 0 }}
                animate={{ d: connector(byId.get(data.nodes[point.id].parent)!, point), pathLength: 1, opacity: 1 }}
                exit={{ opacity: 0 }} transition={{ duration: reduce ? 0 : 0.26 }} />)}
            </AnimatePresence>
            <AnimatePresence initial={!reduce}>
              {points.map(point => {
                const { id, x, y, depth } = point;
                const lines = labelLines(data.nodes[id].label);
                return <motion.g className="knowledge-map-node" key={id} role="button" tabIndex={0}
                  aria-label={data.nodes[id].label} aria-expanded={children[id].length ? open.has(id) : undefined}
                  aria-pressed={id === selected} onClick={() => select(id)}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); select(id); } }}
                  initial={reduce ? false : { opacity: 0, x: x - 12, y }}
                  animate={{ opacity: 1, x, y }} exit={{ opacity: 0, x: x - 12 }}
                  transition={{ duration: reduce ? 0 : 0.23, opacity: { duration: reduce ? 0 : 0.2, delay: reduce ? 0 : Math.min(depth * 0.045, 0.2) } }}>
                  <rect width={NODE_WIDTH} height={NODE_HEIGHT} rx={12} fill={mapColor(depth)} />
                  <text x={NODE_WIDTH / 2} textAnchor="middle">{lines.map((line, i) =>
                    <tspan key={i} x={NODE_WIDTH / 2} y={35 + (i - (lines.length - 1) / 2) * 16}>{line}</tspan>)}</text>
                  {!!children[id].length && <text className="knowledge-map-node-indicator" x={NODE_WIDTH - 10} y={15} textAnchor="end">{open.has(id) ? '−' : '+'}</text>}
                </motion.g>;
              })}
            </AnimatePresence>
          </g>
        </svg>
        <aside className="knowledge-map-detail" aria-label="Selected concept">
          <h3>{active.label}</h3>
          {active.detail && <p>{active.detail}</p>}
          {active.refs.map(ref => references[ref - 1] && <details key={ref}>
            <summary>[{ref}] {references[ref - 1].name}</summary><p>{references[ref - 1].excerpt}</p>
            {onOpenSource && <button className="work-button" onClick={() => onOpenSource(references[ref - 1].sourceId)}>Open notebook source</button>}
          </details>)}
          {onExpand && <button className="work-button" disabled={busy || data.nodes.length >= 400} onClick={() => {
            setOpen(previous => new Set([...previous, selected]));
            onExpand(selected);
          }}><Sparkles size={15} /> Expand topic</button>}
          {status && <p role="status">{status}</p>}
          {error && <p role="alert" className="knowledge-map-error">{error}</p>}
        </aside>
      </div>
    </div>
    <footer className="knowledge-map-hint"><Expand size={14} /> Drag to pan · Scroll to zoom · Select a concept to explore it</footer>
  </StudioKnowledgeDialog>;
}
