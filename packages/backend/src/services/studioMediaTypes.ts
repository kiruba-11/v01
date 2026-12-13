import { z } from 'zod';
import { studioCreativeSchema } from './studioCreativeBrief.js';
import { studioStyleIds, studioStyleRegistry } from './studioStyleRegistry.js';
import { videoThemeName } from './studioVideoThemes.js';
import { speechProviderIds } from './speechProviders.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().max(max).nullable().transform(value => value || undefined).optional();
const hex = z.string().regex(/^#[0-9a-f]{6}$/i);
const common = { creative: studioCreativeSchema.optional(), language: text(50).default('English'), topic: z.string().trim().max(500).default(''), sourceIds: z.array(z.string().uuid()).max(100).default([]) };
const narration = {
  speakers: z.number().int().min(1).max(3).default(1),
  voices: z.array(text(50)).max(3).default([]),
  speechProvider: z.enum(speechProviderIds).optional(),
  speed: z.number().min(0.75).max(1.5).default(1),
  music: z.boolean().default(false),
  introOutro: z.boolean().default(true),
  references: z.boolean().default(true),
};
export const videoStyle = z.enum(studioStyleIds);
export type VideoStyle = z.infer<typeof videoStyle>;
export const videoStyleSelection = z.enum(['auto', ...videoStyle.options]);
export const characterStyle = z.enum(['classic', 'color', 'ink']);
export const characterRole = z.enum(['guide', 'learner']);
export const characterAction = z.enum(['walk', 'point', 'explain', 'listen', 'think', 'celebrate', 'hand-off']);
export const characterDirection = z.object({
  role: characterRole,
  position: z.enum(['left', 'center', 'right']),
  beats: z.array(z.object({
    action: characterAction, expression: z.enum(['curious', 'focused', 'happy', 'surprised']),
    reveal: z.number().min(0).max(0.92), mention: optionalText(45), bubble: optionalText(72),
  })).min(1).max(4),
});
export type CharacterDirection = z.infer<typeof characterDirection>;
export function isCharacterVideo(style: VideoStyle | 'auto') { return style !== 'auto' && studioStyleRegistry[style].capabilities.supports_characters; }
export const videoSeed = z.number().int().min(0).max(0xffffffff);
export const visualSchema = z.object({
  renderStyle: videoStyle.optional(),
  composition: z.enum(['hero', 'split', 'journey', 'network', 'stack', 'sequence']),
  environment: z.enum(['paper', 'grid', 'studio', 'landscape', 'archive', 'space']),
  camera: z.enum(['push', 'pull', 'pan', 'track', 'orbit', 'hold']),
  headline: z.enum(['top', 'side', 'bottom']),
  palette: z.enum(['warm', 'cool', 'earth', 'mono']),
  subject: text(72),
  objects: z.array(z.object({
    label: text(40),
    icon_description: optionalText(100),
    kind: z.enum(['server', 'container', 'network', 'person', 'document', 'landmark', 'map', 'tool', 'data', 'idea',
      'water', 'cloud', 'sun', 'vapor']),
    reveal: z.number().min(0).max(0.92),
    mention: optionalText(45),
  })).min(1).max(6),
  characters: z.array(characterDirection).max(2).optional(),
});
export const videoFrameRates = [24, 25, 30, 48, 50, 60] as const;
export const mediaRequest = z.discriminatedUnion('type', [
  z.object({ ...common, ...narration, type: z.literal('audio-overview'), duration: z.number().int().min(30).max(1800),
    format: z.enum(['mp3', 'wav']).default('mp3'),
    style: z.enum(['educational', 'conversational', 'deep-research', 'debate', 'interview', 'storytelling', 'podcast', 'technical', 'lecture']),
    introduction: z.boolean().optional(), conclusion: z.boolean().optional(), autoTitle: z.boolean().default(false),
    speakerPause: z.number().min(0).max(1.5).default(0.35),
    examples: z.boolean().default(true) }),
  z.object({ ...common, type: z.literal('slide-deck'), count: z.number().int().min(1).max(30),
    density: z.enum(['concise', 'balanced', 'detailed']), style: z.enum(['professional', 'educational', 'technical', 'minimal', 'modern', 'academic']),
    notes: z.boolean().default(true), diagrams: z.boolean().default(true), charts: z.boolean().default(true),
    definitions: z.boolean().default(true), references: z.boolean().default(true), introOutro: z.boolean().default(true),
    aspect: z.enum(['16:9', '4:3']).default('16:9'), slideFont: z.enum(['sans', 'serif', 'mono']).optional(),
    slideLayout: z.enum(['visual-right', 'visual-left']).optional(), accentColor: hex.optional(), slideBackground: hex.optional() }),
  z.object({ ...common, ...narration, type: z.literal('video-overview'), duration: z.number().int().min(15).max(600),
    theme: videoThemeName.optional(), motion: z.enum(['off', 'subtle', 'expressive']).optional(), animateOnTwos: z.boolean().optional(),
    style: videoStyleSelection, aspect: z.enum(['16:9', '9:16', '1:1']),
    sceneCount: z.number().int().min(1).max(40).optional(), characterStyle: characterStyle.default('classic'),
    seed: videoSeed.optional(), complexity: z.enum(['simple', 'balanced', 'detailed']).default('balanced'),
    audience: z.enum(['beginner', 'general', 'advanced']).default('general'),
    narrationEnabled: z.boolean().default(true), reviewStoryboard: z.boolean().default(true),
    openingTitle: text(90).optional(), closingTitle: text(90).optional(),
    letterbox: z.boolean().optional(),
    resolution: z.enum(['540p', '720p', '1080p']).default('1080p'),
    fps: z.number().int().refine(value => videoFrameRates.some(rate => rate === value), 'Use 24, 25, 30, 48, 50, or 60 fps.').default(24),
    crf: z.number().int().min(1).max(51).default(18),
    kokoroVoice: text(50).optional(), subtitles: z.boolean().default(true),
    accentColor: hex.optional(), subtitleStyle: z.enum(['boxed', 'minimal', 'high-contrast']).optional(),
    transitionStyle: z.enum(['wipe', 'zoom', 'fade', 'slide', 'match']).optional(),
    effects: z.boolean().default(false), animatedText: z.boolean().default(true), intensity: z.enum(['low', 'medium', 'high']).default('medium') }),
]);
export type MediaRequest = z.infer<typeof mediaRequest>;
export type NarrationRequest = Exclude<MediaRequest, { type: 'slide-deck' }>;
export type SlideRequest = Extract<MediaRequest, { type: 'slide-deck' }>;
export type VideoRequest = Extract<MediaRequest, { type: 'video-overview' }>;
export type ResolvedVideoRequest = Omit<VideoRequest, 'style'> & { style: VideoStyle };

export function resolveVideoRequest(request: VideoRequest, resolvedStyle?: VideoStyle): ResolvedVideoRequest {
  const style = request.style === 'auto' ? resolvedStyle : request.style;
  if (!style) throw new Error('Studio is still choosing a visual style.');
  return { ...request, style };
}

const references = z.array(z.number().int().positive()).max(8).default([]);
export const spokenTurns = z.array(z.object({ speaker: z.number().int().min(0).max(2), text: text(3800) })).min(1).max(12);
export const videoLessonSchema = z.object({
  topic: text(90), objective: text(240), keywords: z.array(text(45)).max(8).default([]),
  estimatedNarrationSeconds: z.number().nonnegative().optional(),
});
export type VideoLesson = z.infer<typeof videoLessonSchema>;
export const slideSchema = z.object({
  title: text(100), bullets: z.array(text(250)).min(1).max(7), notes: z.string().max(2500).default(''),
  references, diagram: z.array(text(36)).max(5).default([]),
  chart: z.array(z.object({ label: text(28), value: z.number().finite(), source: z.number().int().positive() })).max(6).default([]),
});
export const shortSceneTitle = (value: string) => value.trim().split(/\s+/u).slice(0, 6).join(' ');

export const sceneSchema = z.object({
  requires_3d: z.boolean().optional(),
  relationship: z.enum(['flow', 'compare', 'list']).optional(),
  short_title: z.string().trim().min(1).transform(shortSceneTitle).optional(),
  title: text(90), visual: text(260), labels: z.array(text(40)).min(1).max(6),
  animation: z.enum(['flow', 'orbit', 'build', 'chart', 'timeline', 'map']).default('flow'),
  values: z.array(z.number().finite()).max(6).default([]),
  chartType: z.enum(['bar', 'line', 'donut', 'progress']).optional(),
  chartAlt: text(260).optional(),
  transition: z.enum(['wipe', 'zoom', 'fade', 'slide', 'match']).default('wipe'),
  duration: z.number().int().min(3).max(180),
  turns: spokenTurns,
  references,
  asset: z.string().uuid().optional(),
  direction: visualSchema.optional(),
  lesson: videoLessonSchema.optional(),
});
export type VideoDirection = z.infer<typeof visualSchema>;
export type Slide = z.infer<typeof slideSchema>;
export type Scene = z.infer<typeof sceneSchema>;
export type Evidence = { sourceId: string; chunkId?: string; name: string; text: string };
export type StudioStatus = 'pending' | 'processing' | 'draft' | 'completed' | 'failed' | 'cancelled';

export type StudioMedia = {
  id: string;
  title: string;
  type: MediaRequest['type'];
  status: StudioStatus;
  createdAt: string;
  updatedAt: string;
  content: {
    request: MediaRequest;
    digest: string;
    run: string;
    queueId?: string;
    task: 'generate' | 'render' | 'slide' | 'scene';
    index?: number;
    progress?: number;
    stage?: string;
    error?: string;
    slides?: Slide[];
    scenes?: Scene[];
    narrationDigest?: string;
    styleChoice?: { style: VideoStyle; reason: string } | null;
    sources?: { id: string; name: string }[];
    output?: { run: string; formats: string[]; duration?: number };
  };
};
