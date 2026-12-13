import type { Image, SKRSContext2D } from '@napi-rs/canvas';
import type { Scene, VideoDirection } from './studioMediaTypes.js';

export type Canvas = SKRSContext2D;
export type Box = { x: number; y: number; w: number; h: number };

export const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const ease = (value: number) => 1 - (1 - clamp(value)) ** 3;

export function box(ctx: Canvas, { x, y, w, h }: Box, fill: string, radius = 0) {
  ctx.fillStyle = fill;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, radius); ctx.fill();
}

export function line(ctx: Canvas, x: number, y: number, nx: number, ny: number, color: string, width = 2) {
  ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(nx, ny); ctx.stroke();
}

export function disk(ctx: Canvas, x: number, y: number, radius: number, color: string) {
  ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fill();
}

export function cover(ctx: Canvas, image: Image, area: Box, zoom = 1, offsetX = 0) {
  const ratio = Math.max(area.w / image.width, area.h / image.height) * zoom;
  const w = image.width * ratio, h = image.height * ratio;
  ctx.save(); ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip();
  ctx.drawImage(image, area.x + (area.w - w) / 2 + offsetX, area.y + (area.h - h) / 2, w, h); ctx.restore();
}

export function sceneDirection(scene: Scene, seed: number): VideoDirection {
  if (scene.direction) return scene.direction;
  const layouts = ['split', 'sequence', 'network'] as const;
  return {
    composition: layouts[seed % layouts.length], environment: 'studio', camera: 'push', headline: 'top',
    palette: 'cool', subject: scene.labels[0] || scene.title,
    objects: scene.labels.map((label, index) => ({ label, kind: 'idea', reveal: index * 0.13, mention: label })),
  };
}
