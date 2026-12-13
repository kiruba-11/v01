import { z } from 'zod';
import { shortSceneTitle, spokenTurns, type Scene, type VideoDirection } from './studioMediaTypes.js';

const key = z.string().trim().min(1).max(60);
const node = z.strictObject({ id: key, label: z.string().trim().min(1).max(90), icon_query: z.string().trim().min(1).max(100) });
const edge = z.strictObject({ from: key, to: key });
const chart = z.strictObject({
  kind: z.enum(['bar', 'line', 'donut', 'progress']),
  alt: z.string().min(1).max(450).optional(),
  bars: z.array(z.strictObject({ label: z.string().trim().min(1).max(90), value: z.number().finite() })).min(1).max(6),
});
const speaker = z.strictObject({ id: z.number().int().min(0).max(2), name: z.string().trim().min(1).max(60).optional() });

export const videoSceneSchema = z.strictObject({
  title: z.string().trim().min(1).max(90),
  short_title: z.string().trim().min(1).max(160).transform(shortSceneTitle),
  nodes: z.array(node).max(6),
  edges: z.array(edge).max(20),
  relationship: z.enum(['flow', 'compare', 'list']).default('flow'),
  narration: spokenTurns,
  chart: chart.optional(),
  speakers: z.array(speaker).min(1).max(3).optional(),
  requires_3d: z.boolean().optional(),
}).superRefine((scene, ctx) => {
  const ids = new Set<string>();
  scene.nodes.forEach((entry, i) => {
    if (ids.has(entry.id)) ctx.addIssue({ code: 'custom', path: ['nodes', i, 'id'], message: 'Duplicate node ID' });
    ids.add(entry.id);
  });
  scene.edges.forEach((entry, i) => {
    for (const end of ['from', 'to'] as const) {
      if (!ids.has(entry[end])) ctx.addIssue({ code: 'custom', path: ['edges', i, end], message: 'Unknown node ID' });
    }
  });
  if (scene.speakers) {
    const speakers = new Set(scene.speakers.map(speaker => speaker.id));
    if (speakers.size !== scene.speakers.length) ctx.addIssue({ code: 'custom', path: ['speakers'], message: 'Duplicate speaker ID' });
    scene.narration.forEach((turn, i) => {
      if (!speakers.has(turn.speaker)) ctx.addIssue({ code: 'custom', path: ['narration', i, 'speaker'], message: 'Unknown speaker ID' });
    });
  }
});

export type VideoScene = z.infer<typeof videoSceneSchema>;

// Older notebooks store timing and layout hints alongside the semantic scene. Keep that storage format.
export function normalizeVideoScene(scene: Scene, direction: VideoDirection): VideoScene {
  const kind = scene.chartType === 'donut' && (!scene.values.some(value => value > 0) || scene.values.some(value => value < 0))
    || scene.chartType === 'progress' && scene.values.some(value => value < 0 || value > 100) ? 'bar' : scene.chartType ?? 'bar';
  const nodes = direction.objects.map((object, index) => ({
    id: `node-${index + 1}`, label: object.label, icon_query: object.icon_description ?? object.label,
  }));
  return videoSceneSchema.parse({
    relationship: scene.relationship ?? (direction.composition === 'split' ? 'compare' : direction.composition === 'stack' ? 'list' : 'flow'),
    title: scene.title, short_title: scene.short_title || shortSceneTitle(scene.title), nodes,
    edges: nodes.slice(1).map((entry, index) => ({ from: nodes[direction.composition === 'network' || scene.animation === 'orbit' ? 0 : index].id, to: entry.id })),
    narration: scene.turns,
    chart: scene.animation === 'chart' && scene.values.length && scene.values.length === scene.labels.length
      ? { kind, alt: scene.chartAlt || scene.labels.map((label, index) => label + ': ' + scene.values[index]).join('; '), bars: scene.labels.map((label, index) => ({ label, value: scene.values[index] })) } : undefined,
    speakers: [...new Set(scene.turns.map(turn => turn.speaker))].map(id => ({ id })),
    requires_3d: scene.requires_3d,
  });
}

const numberWords = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');

export function chartMatchesNarration(labels: string[], values: number[], script: string) {
  if (labels.length !== values.length || !values.length) return false;
  const tokenize = (text: string) => text.toLowerCase().match(/-?\d[\d,]*(?:\.\d+)?|[.!?;。！？；]|\p{L}+/gu) ?? [];
  const tokens = tokenize(script);
  const names = labels.map(label => tokenize(label));
  const matches = (name: string[], at: number) => name.length > 0 && name.every((part, index) => tokens[at + index] === part);
  const positions = new Map<number, { end: number; label: number }>();
  tokens.forEach((_, at) => {
    names.forEach((name, label) => {
      if (matches(name, at) && (!positions.has(at) || name.length > positions.get(at)!.end - at)) {
        positions.set(at, { end: at + name.length, label });
      }
    });
  });
  const verified = new Set<number>();
  for (const [start, { end, label }] of positions) {
    const nearby: string[] = [];
    for (const direction of [1, -1]) {
      for (let offset = 0; offset < 4; offset++) {
        const at = direction > 0 ? end + offset : start - 1 - offset;
        const item = tokens[at];
        if (!item || /^[.!?;。！？；]$/u.test(item) ||
            [...positions].some(([from, range]) => from !== start && at >= from && at < range.end)) break;
        nearby.push(item);
      }
    }
    const claim = nearby.find(token => /^-?\d/.test(token) || numberWords.includes(token));
    if (claim === undefined) continue;
    const value = numberWords.includes(claim) ? numberWords.indexOf(claim) : Number(claim.replace(/,/g, ''));
    if (value !== values[label]) return false;
    verified.add(label);
  }
  return verified.size === labels.length;
}
