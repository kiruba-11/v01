import { describe, expect, it } from 'vitest';
import { connector, layoutMap, mapSvg, NODE_HEIGHT } from './studioMap';
import type { MapData } from '../../../shared/studioReports.js';

const data: MapData = { nodes: [
  { label: 'Root <&>', detail: 'A source says "yes".', parent: -1, refs: [1] },
  { label: 'First concept', detail: 'Detail', parent: 0, refs: [1] },
  { label: 'Second concept', detail: 'Detail', parent: 0, refs: [1] },
  { label: 'Supporting concept', detail: 'Detail', parent: 1, refs: [1] },
] };

describe('mind map canvas layout and export', () => {
  it('renders visible branches without moving the root to another column', () => {
    const collapsed = layoutMap(data, new Set([0]));
    expect(collapsed.points.map(point => point.id)).toEqual([0, 1, 2]);
    const expanded = layoutMap(data, new Set([0, 1]));
    expect(expanded.points.map(point => point.id)).toEqual([0, 1, 3, 2]);
    expect(expanded.byId.get(0)?.x).toBe(collapsed.byId.get(0)?.x);
    expect(expanded.byId.get(3)!.x).toBeGreaterThan(expanded.byId.get(1)!.x);
    expect(expanded.byId.get(2)!.y - expanded.byId.get(1)!.y).toBeGreaterThan(NODE_HEIGHT);
    expect(connector(expanded.byId.get(0)!, expanded.byId.get(1)!)).toMatch(/^M .* C /);
  });

  it('exports the full tree as bounded, standalone SVG with escaped text', () => {
    const svg = mapSvg(data, 'Example & map', 128);
    expect(svg).toContain('width="128"');
    expect(svg).toContain('<title>Example &amp; map</title>');
    expect(svg).toContain('Root &lt;&amp;&gt;');
    expect(svg).toContain('Supporting concept');
    expect(svg).toContain('&quot;yes&quot;');
    expect(svg.match(/<path /g)).toHaveLength(3);
  });

  it('lays out a 400-node map within the same deterministic coordinates', () => {
    const large = { nodes: Array.from({ length: 400 }, (_, id) => ({ ...data.nodes[0], parent: id === 0 ? -1 : Math.floor((id - 1) / 5) })) };
    const graph = layoutMap(large);
    expect(graph.points).toHaveLength(400);
    expect(graph.width).toBeLessThan(1500);
    expect(new Set(graph.points.map(point => `${point.x},${point.y}`)).size).toBe(400);
  });
});
