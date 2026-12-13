import type { StudioIconMode } from './studioVideoIcons.js';
import { resolveVideoTheme, type VideoTheme } from './studioVideoThemes.js';

export const studioStyleIds = ["motion", "documentary", "infographic", "illustrated", "whiteboard", "3d", "editorial", "reference", "stickman", "character", "whiteboard-story", "cinematic", "educational"] as const;
export type StudioStyleId = typeof studioStyleIds[number];
export type SceneCapability = 'characters' | 'chart' | '3d';

const define = (name: string, brief: string, capabilities: SceneCapability[]) => ({
  name, brief, capabilities: {
    supports_characters: capabilities.includes('characters'),
    supports_chart: true, // All styles share the chart layout.
    supports_3d: capabilities.includes('3d'),
  },
});

export const studioStyleRegistry = {
  "motion": define("Animated Motion Graphics", "Bold kinetic type, flowing paths and modular geometry. Make cause and effect visible.", []),
  "documentary": define("Cinematic Documentary", "Cinematic editorial framing, atmospheric depth, slow camera reveals and lower-third captions. Favor historical or geographic context when sourced.", []),
  "infographic": define("Animated Infographic", "Use an analytical hierarchy, evidence-backed quantities, timelines, step-by-step flows and clearly labeled diagrams.", []),
  "illustrated": define("2D Illustrated Explainer", "Make a layered illustrated world. Give characters or objects a purpose and reveal them through action.", []),
  "whiteboard": define("Whiteboard Animation", "Build annotated relationships stroke by stroke. Favor sequences and constructive diagrams.", []),
  "3d": define("3D Visual Explainer", "Show how subjects relate in space. Use depth, light, exploded assemblies and rotating camera viewpoints.", ["3d"]),
  "editorial": define("Editorial Style", "Compose with feature headlines, contrasting columns, bold imagery and animated page changes.", []),
  "reference": define("Reference-inspired Explainer", "Create a brisk vertical-friendly paper collage. Use oversized kinetic headline type, layered subject cutouts, punchy accent strokes, rhythmic reveals and clean visual handoffs. Keep motifs original and grounded in the topic.", []),
  "stickman": define("Stickman Animation", "Direct expressive, hand-drawn line figures in a sketchbook. Use gestures and interactions to explain the evidence. Use speech bubbles sparingly and pose changes for emphasis.", ["characters"]),
  "character": define("2D Character Storytelling", "Stage a cast of two original flat illustrated characters as they explore the subject. Change camera framing, scene blocking, body language, emotional reactions and interactions with meaningful props.", ["characters"]),
  "whiteboard-story": define("Whiteboard Storytelling", "Give each board a single concept and sequence the boards from setup through resolution.", []),
  "cinematic": define("Cinematic Animated Explainer", "Stage the lesson in expansive cinematic environments. Reveal a central object in layers, then let the camera track into its relationship with supporting subjects. Use atmospheric depth and motivated light.", []),
  "educational": define("Educational Motion Graphics", "Use high-contrast editorial typography, timed visual metaphors, data graphics, and animated paths that teach concrete relationships.", []),
} satisfies Record<StudioStyleId, ReturnType<typeof define>>;

export interface StylePack {
  id: StudioStyleId;
  name: string;
  tokens: Pick<VideoTheme, 'palette' | 'fonts' | 'stroke'>;
  layoutTemplates: { panel: 'paper' | 'film' | 'grid' | 'editorial' };
  iconRenderMode: StudioIconMode;
  board?: 'story' | 'drawing';
  motionPreset: 'off' | 'subtle' | 'expressive';
  captionStyle: VideoTheme['caption'];
  background: VideoTheme['background'];
  transitions: VideoTheme['transition'];
  capabilities: ReturnType<typeof define>['capabilities'];
  theme: VideoTheme;
}

const treatments = {
  motion: ['flat-color', 'grid'], documentary: ['duotone', 'film'], infographic: ['filled', 'grid'],
  illustrated: ['flat-color', 'paper'], whiteboard: ['outline', 'paper'], '3d': ['isometric', 'grid'],
  editorial: ['filled', 'editorial'], reference: ['duotone', 'editorial'], stickman: ['outline', 'paper'],
  character: ['flat-color', 'paper'], 'whiteboard-story': ['outline', 'paper'],
  cinematic: ['duotone', 'film'], educational: ['filled', 'grid'],
} as const satisfies Record<StudioStyleId, readonly [StudioIconMode, StylePack['layoutTemplates']['panel']]>;

export function stylePack(id: StudioStyleId, settings: { theme?: string; accentColor?: string; motion?: StylePack['motionPreset'] }): StylePack {
  const definition = studioStyleRegistry[id];
  const theme = resolveVideoTheme({ style: id, theme: settings.theme, accentColor: settings.accentColor });
  return {
    id, name: definition.name, capabilities: definition.capabilities, theme,
    tokens: { palette: theme.palette, fonts: id === 'educational' ? { ...theme.fonts, caption: 'monospace' } : theme.fonts, stroke: theme.stroke },
    layoutTemplates: { panel: treatments[id][1] },
    iconRenderMode: treatments[id][0],
    board: id === 'whiteboard-story' ? 'story' : id === 'whiteboard' ? 'drawing' : undefined,
    motionPreset: settings.motion ?? 'subtle', captionStyle: theme.caption,
    background: theme.background, transitions: theme.transition,
  };
}

const preferred: Record<SceneCapability, StudioStyleId[]> = {
  chart: ['infographic', 'educational', 'motion', 'whiteboard', 'whiteboard-story'],
  characters: ['stickman', 'character'],
  '3d': ['3d'],
};

export function selectCompatibleStyle(requested: StudioStyleId, needs: readonly SceneCapability[]) {
  const missing = (id: StudioStyleId) => needs.filter(need => !studioStyleRegistry[id].capabilities[`supports_${need}`]);
  const unsupported = missing(requested);
  if (!unsupported.length) return { id: requested, unsupported, unresolved: unsupported };
  const fallback = [...new Set([...needs.flatMap(need => preferred[need]), ...studioStyleIds])];
  // Prefer complete coverage. When no native layout can combine the needs, retain the most capabilities.
  const id = fallback.reduce((best, candidate) => missing(candidate).length < missing(best).length ? candidate : best, fallback[0]);
  return { id, unsupported, unresolved: missing(id) };
}
