import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { ResolvedVideoRequest } from './studioMediaTypes.js';

const color = z.string().regex(/^#[\da-f]{6}$/i, 'Expected a six-digit hex color');
const tint = z.string().regex(/^#[\da-f]{6}(?:[\da-f]{2})?$/i, 'Expected a hex color with optional alpha');
const fraction = z.number().min(0).max(1);
const font = z.string().trim().min(1).max(80);
const paletteSchema = z.strictObject({ bg: color, ink: color, accent: color, alt: color, surface: color });
const wardrobe = z.strictObject({ outfit: color, skin: color, hair: color, accessory: color });
export const videoThemeName = z.string().regex(/^[a-z][a-z0-9-]{0,49}$/, 'Use a lowercase theme name such as dark-tech');
export const videoThemeSchema = z.strictObject({
  label: z.string().trim().min(1).max(60),
  palette: paletteSchema,
  fonts: z.strictObject({ title: font, body: font, mono: font, caption: font, titleSize: z.number().min(24).max(72), bodyWeight: z.number().int().min(100).max(900) }),
  background: z.strictObject({ pattern: z.enum(['scene', 'plain', 'ruled', 'grid']), grid: color,
    spacing: z.number().min(12).max(100), spacingVariation: z.number().min(0).max(40),
    dots: z.number().int().min(0).max(40), detailedDots: z.number().int().min(0).max(40), opacity: fraction,
    moods: z.strictObject({ warm: color, cool: color, earth: color, mono: color }) }),
  stroke: z.strictObject({ width: z.number().min(0.5).max(2.5), cap: z.enum(['round', 'square', 'butt']),
    join: z.enum(['round', 'bevel', 'miter']), dash: z.array(z.number().positive().max(30)).max(6),
    iconWidth: z.number().min(0.5).max(4), underline: color, underlineWidth: z.number().min(0).max(6) }),
  caption: z.strictObject({ bg: color, highContrastBg: color, text: color, highlight: color,
    fontSize: z.number().min(15).max(25), radius: z.number().min(0).max(50) }),
  transition: z.strictObject({ kind: z.enum(['scene', 'match', 'wipe', 'fade', 'slide', 'zoom']),
    seconds: z.number().min(0).max(1.5), opacity: fraction }),
  character: z.strictObject({ variant: z.enum(['scene', 'classic', 'color', 'ink']), rig: z.enum(['scene', 'stickman', 'character']),
    ink: color, inkVariant: color, inkOutfit: color, inkSkin: color, inkAccessory: color,
    head: color, shadow: color, wardrobe: z.array(wardrobe).min(1).max(12) }),
  scenery: z.strictObject({ ruling: z.enum(['none', 'ruled', 'grid']), rule: tint, margin: tint, ground: color, floor: color,
    skyStart: color, skyEnd: color, skyCloud: tint, floorFill: color, paperShadow: color,
    cinema: z.tuple([color, color, color]), terrain: z.tuple([tint, tint, tint]), spotlight: color, letterbox: color }),
});
export type VideoTheme = z.infer<typeof videoThemeSchema>;

const builtin = fileURLToPath(new URL('../../studio-themes', import.meta.url));
const themes = new Map<string, VideoTheme>();

export function parseVideoTheme(source: string, json: string): VideoTheme {
  let input: unknown;
  try { input = JSON.parse(json); }
  catch { throw new Error(`Video theme "${source}" contains invalid JSON.`); }
  const parsed = videoThemeSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues.map(issue => `${issue.path.join('.') || 'theme'}: ${issue.message}`).join('; ');
    throw new Error(`Invalid video theme "${source}": ${detail}`);
  }
  return parsed.data;
}

export function loadVideoTheme(name: string): VideoTheme {
  if (!videoThemeName.safeParse(name).success || name === 'legacy-palettes') throw new Error('Invalid video theme name.');
  const override = process.env.STUDIO_VIDEO_THEME_DIR;
  const names = override ? [path.resolve(override, name + '.json'), path.join(builtin, name + '.json')] : [path.join(builtin, name + '.json')];
  const file = names.find(candidate => themes.has(candidate) || existsSync(candidate));
  if (!file) throw new Error(`Unknown video theme "${name}". Choose an installed theme.`);
  const cached = themes.get(file);
  if (cached) return cached;
  const theme = parseVideoTheme(name, readFileSync(file, 'utf8'));
  themes.set(file, theme);
  return theme;
}

let legacy: Record<string, z.infer<typeof paletteSchema>> | undefined;
export function resolveVideoTheme(request: Pick<ResolvedVideoRequest, 'theme' | 'style' | 'accentColor'>): VideoTheme {
  const name = request.theme ?? process.env.STUDIO_VIDEO_THEME;
  const theme = loadVideoTheme(name ?? 'notebook');
  if (name && !request.accentColor) return theme;
  legacy ??= z.record(z.string(), paletteSchema).parse(JSON.parse(readFileSync(path.join(builtin, 'legacy-palettes.json'), 'utf8')));
  const palette = name ? theme.palette : legacy[request.style] ?? theme.palette;
  return { ...theme, palette: { ...palette, accent: request.accentColor ?? palette.accent } };
}

export function defaultVideoTheme() {
  return process.env.STUDIO_VIDEO_THEME ?? 'notebook';
}

export function listVideoThemes() {
  const directory = process.env.STUDIO_VIDEO_THEME_DIR;
  const folders = directory && existsSync(directory) ? [builtin, directory] : [builtin];
  const names = new Set(folders.flatMap(folder => readdirSync(folder).filter(file => file.endsWith('.json')).map(file => file.slice(0, -5))));
  names.delete('legacy-palettes');
  return [...names].flatMap(name => {
    try { return [{ name, label: loadVideoTheme(name).label }]; }
    catch { return []; }
  });
}
