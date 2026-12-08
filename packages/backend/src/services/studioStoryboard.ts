import { studioDirection } from './studioCreativeBrief.js';
import { z } from 'zod';
import { generateStudioPlan } from './studioPlanning.js';
import { defaultCharacterDirection } from './studioCharacters.js';
import { estimateNarrationSeconds, prepareVideoNarration, savedLesson, type LessonScene, type Narration } from './studioVideoNarration.js';
import { isCharacterVideo, sceneSchema, videoStyle, visualSchema, type Evidence, type Scene, type ResolvedVideoRequest, type VideoRequest, type VideoStyle } from './studioMediaTypes.js';

export const STYLE_BRIEFS: Record<VideoStyle, string> = {
  motion: 'Bold kinetic type, flowing paths and modular geometry. Make cause and effect visible.',
  documentary: 'Cinematic editorial framing, atmospheric depth, slow camera reveals and lower-third captions. Favor historical or geographic context when sourced.',
  infographic: 'Use an analytical hierarchy, evidence-backed quantities, timelines, step-by-step flows and clearly labeled diagrams.',
  illustrated: 'Make a layered illustrated world. Give characters or objects a purpose and reveal them through action.',
  whiteboard: 'Build annotated relationships stroke by stroke. Favor sequences and constructive diagrams.',
  '3d': 'Show how subjects relate in space. Use depth, light, exploded assemblies and rotating camera viewpoints.',
  editorial: 'Compose with feature headlines, contrasting columns, bold imagery and animated page changes.',
  reference: 'Create a brisk vertical-friendly paper collage. Use oversized kinetic headline type, layered subject cutouts, punchy accent strokes, rhythmic reveals and clean visual handoffs. Keep motifs original and grounded in the topic.',
  stickman: 'Direct expressive, hand-drawn line figures in a sketchbook. Use gestures and interactions to explain the evidence. Use speech bubbles sparingly and pose changes for emphasis.',
  character: 'Stage a cast of two original flat illustrated characters as they explore the subject. Change camera framing, scene blocking, body language, emotional reactions and interactions with meaningful props.',
  'whiteboard-story': 'Build an illustrated explanation step by step with progressive pen strokes, arrows, annotations and a write-on caption. Make every mark explain a concrete idea.',
  cinematic: 'Stage the lesson in expansive cinematic environments. Reveal a central object in layers, then let the camera track into its relationship with supporting subjects. Use atmospheric depth and motivated light.',
  educational: 'Use high-contrast editorial typography, timed visual metaphors, data graphics, and animated paths that teach concrete relationships.',
};

export async function selectVideoStyle(request: VideoRequest, evidence: Evidence[], signal: AbortSignal) {
  if (request.style !== 'auto') return undefined;
  return generateStudioPlan(z.object({ style: videoStyle, reason: z.string().trim().min(1).transform(text => text.slice(0, 180)) }),
    `Pick one rendering style for a source-grounded ${request.duration}-second video in ${request.aspect}. Topic: ${request.topic || 'the selected sources'}.
Choose based on the actual evidence. For processes and technical architectures favor educational or motion; for numerical sources consider infographic; for historical context consider cinematic or documentary; for topics learned through dialogue consider stickman or character. For written processes with explanatory sketches consider whiteboard-story.
Options: ${Object.entries(STYLE_BRIEFS).map(([id, description]) => id + ' — ' + description).join(' | ')}
Return {"style":"one exact option ID","reason":"one short sentence explaining the choice based on the topic, in ${request.language}"}.${studioDirection(request.creative, 'visual')}`, evidence, signal);
}

const brief = z.object({
  title: z.string().trim().min(1).transform(value => value.slice(0, 90)),
  focus: z.string().trim().min(1).transform(value => value.slice(0, 240)),
  keywords: z.array(z.string().trim().min(1)).max(8).default([]).transform(words => words.map(word => word.slice(0, 45))),
  references: z.array(z.number().int().positive()).max(8).default([]),
  weight: z.coerce.number().finite().transform(value => Math.max(1, Math.min(5, value))).catch(2),
});

export function storyboardDurations(total: number, weights: number[]) {
  const minimum = 3;
  const remainder = total - minimum * weights.length;
  const sum = weights.reduce((acc, value) => acc + value, 0);
  let assigned = 0;
  return weights.map((_, index) => {
    const share = weights.slice(0, index + 1).reduce((acc, value) => acc + value, 0);
    const end = index === weights.length - 1 ? total : minimum * (index + 1) + Math.round(remainder * share / sum);
    const duration = end - assigned;
    assigned = end;
    return duration;
  });
}

const plannedScene = sceneSchema.omit({ duration: true, asset: true, turns: true, lesson: true }).extend({
  visual: z.string().trim().min(1).transform(value => value.slice(0, 260)),
  labels: z.array(z.string().trim().min(1)).min(1).transform(labels => labels.slice(0, 5).map(value => value.slice(0, 40))),
  direction: visualSchema,
});
const candidateNumbers = /-?\d[\d,]*(?:\.\d+)?/g;

function groundedChart(scene: Pick<Scene, 'labels' | 'values' | 'references'>, evidence: Evidence[]) {
  const excerpts = scene.references.map(ref => evidence[ref - 1]?.text).filter(Boolean);
  return scene.values.length === scene.labels.length && scene.values.every((value, index) => {
    const terms: string[] = scene.labels[index].toLowerCase().match(/\p{L}{3,}/gu) ?? [];
    return excerpts.some(passage => {
      const tokens = [...passage.toLowerCase().matchAll(/-?\d[\d,]*(?:\.\d+)?|\p{L}+/gu)].map(match => match[0]);
      return tokens.some((token, position) => {
        if (!terms.includes(token)) return false;
        const nearby = [tokens[position - 1], tokens[position + 1], tokens[position - 2], tokens[position + 2], tokens[position - 3]];
        const closest = nearby.find(part => part?.match(candidateNumbers));
        return closest !== undefined && Number(closest.replace(/,/g, '')) === value;
      });
    });
  });
}

export async function planVideoStoryboard(request: ResolvedVideoRequest, evidence: Evidence[], signal: AbortSignal,
  progress: (percent: number, label: string) => Promise<void>, index?: number, existing: Scene[] = [], revision?: string): Promise<Scene[]> {
  const style = STYLE_BRIEFS[request.style];
  const characters = isCharacterVideo(request.style);
  const seed = request.seed ?? 0;
  let parts: LessonScene[];
  if (index === undefined) {
    await progress(10, 'Planning the lesson from notebook sources');
    if (request.sceneCount && request.sceneCount * 3 > request.duration) throw new Error('Allow at least three seconds for each scene.');
    const maximum = request.sceneCount ?? Math.min(40, Math.max(2, Math.floor(request.duration / 4)));
    const target = request.style === 'reference' ? 11 : 16;
    const minimum = request.sceneCount ?? Math.min(maximum, Math.max(2, Math.ceil(request.duration / target)));
    const plan = await generateStudioPlan(z.object({ outline: z.array(brief).min(minimum).max(maximum) }),
      `Plan the educational content for a ${request.duration}-second lesson. ${minimum === maximum ? `Write exactly ${minimum} parts.` : `Choose between ${minimum} and ${maximum} parts based on the evidence and the learning sequence.`}
Topic: ${request.topic || 'the supplied evidence'}. Language: ${request.language}. Audience: ${request.audience || 'general'}. Generation seed: ${seed}.
${request.introOutro ? 'State the subject directly to open. A final takeaway should add a useful synthesis.' : 'Begin with the first substantive concept and stop after the final finding.'}
Return {"outline":[{"title":"educational concept","focus":"specific learning objective and sourced concept to teach","keywords":["key source term"],"references":[1],"weight":2}]}.
Use weights 1–5 to distribute time according to the difficulty of each distinct concept. Give important terms, how it works, practical source-supported examples and logical relationships where appropriate. Keep each objective focused and factual. Leave any directions about visuals or media production out of the educational outline.${studioDirection(request.creative, 'lesson')}`, evidence, signal);
    const durations = storyboardDurations(request.duration, plan.outline.map(part => part.weight));
    parts = plan.outline.map((part, n) => ({
      number: n + 1, duration: durations[n],
      lesson: { topic: part.title, objective: part.focus, keywords: part.keywords },
      references: part.references.filter(ref => ref <= evidence.length),
    }));
  } else {
    parts = [savedLesson(existing[index], request, index)];
  }

  let spoken: Narration[];
  if (index !== undefined) {
    spoken = [{ number: index + 1, turns: existing[index].turns, references: [] }];
  } else if (request.narrationEnabled === false) {
    spoken = parts.map(part => ({ number: part.number, turns: [{ speaker: 0, text: part.lesson.objective }], references: [] }));
  } else {
    await progress(16, 'Writing and checking the educational voiceover');
    spoken = await prepareVideoNarration(parts, evidence, request, signal);
  }

  const output: Scene[] = [];
  const batchSize = request.creative ? 1 : 2;
  for (let offset = 0; offset < parts.length; offset += batchSize) {
    const group = parts.slice(offset, offset + batchSize);
    const budget = group.map(part => part.duration);
    const first = group[0].number;
    await progress(27 + Math.floor(offset / parts.length * 19), `Directing scene ${first} of ${index === undefined ? parts.length : existing.length}`);
    const schema = z.object({ scenes: z.array(plannedScene).length(group.length) });
    const plan = await generateStudioPlan(schema,
      `Direct exactly ${group.length} scene(s) using these lesson sections and locked spoken words: ${JSON.stringify(group.map((part, n) => ({ lesson: part.lesson, words: spoken[offset + n].turns.map(turn => turn.text).join(' ') })))}. Include one visual scene object per supplied lesson, in the same order. The speech is timing context only. Do not write or change it. Scene durations in seconds: ${budget.join(', ')}. Storyboard phase starts at scene ${first}.
Visual style: ${style} Generation seed: ${seed}. Complexity: ${request.complexity}. Language: ${request.language}.
${index === undefined ? `Previous visual directions: ${output.slice(-3).map(scene => scene.direction?.composition + '/' + scene.direction?.environment + '/' + scene.direction?.camera).join(', ')}. Vary the shot plan while keeping recurring subjects visually consistent.` : `Revise just this scene with a different composition or moving illustration and preserve its source topic. Variation marker: ${revision}.`}
Return {"scenes":[{"title":"under 90 chars","visual":"describe the scene-specific subject and action, under 260 chars","labels":["actual source label"],"animation":"flow","values":[],"transition":"match","references":[1],"direction":{"composition":"split","environment":"studio","camera":"push","headline":"top","palette":"warm","subject":"main specific subject","objects":[{"label":"concrete supporting subject","kind":"container","reveal":0.35,"mention":"matching words from narration"}]}}]}.
Allowed animation: flow, orbit, build, chart, timeline, map. Chart requires numeric values paired with labels in the evidence. Use timeline only for sourced chronology, map for schematic relationships or places, never invented geography. References are the supplied excerpt indices.
${request.creative ? `For a deliberate hybrid style you may assign "renderStyle" inside direction for individual scenes. Omit it when the base renderer is appropriate. Use one of ${videoStyle.options.join(', ')} for a specific requested technique. Treat prior scenes as continuity context only. Keep color and recurring motifs consistent across styles.` : ''}
Allowed composition: hero, split, journey, network, stack, sequence. Environment: paper, grid, studio, landscape, archive, space. Camera: push, pull, pan, track, orbit, hold. Headline: top, side, bottom. Palette: warm, cool, earth, mono. Transition: wipe, zoom, fade, slide, match. Stick to 2–3 transition techniques in the full video.
Objects are source-specific, in reveal order, with a fraction of the shot between 0 and 0.92. Keep labels within 40 characters. Main subject within 72. Kinds: server, container, network, person, document, landmark, map, tool, data, idea, water, cloud, sun, vapor. Describe concrete components or objects, and use matching words from the narration to time their entrances.
${characters ? 'For each direction add "characters":[{"role":"guide","position":"left","beats":[{"action":"point","expression":"focused","reveal":0.2,"mention":"words from narration","bubble":"optional question under 72 chars"}]}]. Use only guide and learner, once each per scene. Positions left, center, right. Actions walk, point, explain, listen, think, celebrate, hand-off. Expressions curious, focused, happy, surprised. Use 1–3 meaningful beats per character; if including both, give them distinct positions and let one react to the other. Reuse the same roles across scenes. Use centered, wide or closer compositions as appropriate.' : ''}
${request.narrationEnabled === false ? 'This video is silent. Make the visible objects and headlines tell the story.' :
  'Use short matching phrases from the locked voiceover as visual cues when useful.'}${studioDirection(request.creative, 'visual')}`, evidence, signal);
    for (const [n, scene] of plan.scenes.entries()) {
      const chart = scene.animation === 'chart' && groundedChart(scene, evidence);
      const objects = scene.direction.objects.slice(0, request.complexity === 'simple' ? 3 : 5);
      const renderStyle = request.creative ? scene.direction.renderStyle : undefined;
      const usesCharacters = isCharacterVideo(renderStyle ?? request.style);
      const cast = usesCharacters ? scene.direction.characters?.filter((actor, index, all) => all.findIndex(item => item.role === actor.role) === index) : undefined;
      const direction = { ...scene.direction, renderStyle, objects, characters: usesCharacters ? (cast?.length ? cast : defaultCharacterDirection(scene)) : undefined };
      const narration = spoken[offset + n], lesson = group[n].lesson;
      const references = [...new Set([...(group[n].references ?? []), ...narration.references, ...scene.references.filter(ref => ref <= evidence.length)])].slice(0, 8);
      output.push({ ...scene, transition: request.transitionStyle ?? scene.transition, duration: budget[n], direction, references, turns: narration.turns,
        lesson: { ...lesson, estimatedNarrationSeconds: request.narrationEnabled === false ? undefined : estimateNarrationSeconds(narration.turns, request.speed) },
        animation: scene.animation === 'chart' && !chart ? 'flow' : scene.animation,
        values: chart ? scene.values : [] });
    }
  }
  if (index === undefined && request.introOutro) {
    if (request.openingTitle) output[0].title = request.openingTitle;
    if (request.closingTitle) output[output.length - 1].title = request.closingTitle;
  }
  return output;
}
