import type { Image, SKRSContext2D } from '@napi-rs/canvas';
import type { Scene, VideoDirection } from './studioMediaTypes.js';

export type Canvas = SKRSContext2D;
export type Box = { x: number; y: number; w: number; h: number };
export type ObjectKind = VideoDirection['objects'][number]['kind'];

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

// These silhouettes are assembled from primitives and selected from the storyboard subject.
export function identifyObject(label: string): ObjectKind {
  if (/\b(vapor|steam|evaporat\w*)\b/i.test(label)) return 'vapor';
  if (/\b(clouds?|condens\w*)\b/i.test(label)) return 'cloud';
  if (/\b(rains?|droplets?|precipitation|surface water|rivers?|groundwater|oceans?|runoff)\b/i.test(label)) return 'water';
  if (/\b(sun|sunlit|sunlight|solar|sunshine)\b/i.test(label)) return 'sun';
  if (/\b(pods?|containers?|replicas?|packages?|cargo)\b/i.test(label)) return 'container';
  if (/\b(nodes?|servers?|kubelet|cluster|database|storage)\b/i.test(label)) return 'server';
  if (/\b(network|services?|routing|traffic|endpoint|apis?)\b/i.test(label)) return 'network';
  if (/\b(people|person|users?|workers?|operators?|founder|hosts?)\b/i.test(label)) return 'person';
  if (/\b(map|routes?|regions?|territory|geography|locations?)\b/i.test(label)) return 'map';
  if (/\b(city|cities|architecture|temple|buildings?|monument|fort)\b/i.test(label)) return 'landmark';
  if (/\b(stats|percent|chart|metrics?|numbers?|counts?|measurements?)\b/i.test(label)) return 'data';
  if (/\b(documents?|config|rules|policy|book|notes|timeline|records?)\b/i.test(label)) return 'document';
  if (/\b(scheduler|engine|controller|tools?|machines?|device|workflow)\b/i.test(label)) return 'tool';
  return 'idea';
}

export function sceneObjectKind(label: string, planned: ObjectKind): ObjectKind {
  const subject = identifyObject(label);
  return subject === 'water' || subject === 'cloud' || subject === 'sun' || subject === 'vapor' || planned === 'idea' ? subject : planned;
}

export function illustration(ctx: Canvas, kind: ObjectKind, x: number, y: number, size: number, fill: string, accent: string, time = 0, outline = false) {
  ctx.save(); ctx.translate(x, y); ctx.scale(size / 100, size / 100);
  const panel = (x: number, y: number, w: number, h: number, r = 4) => {
    if (!outline) box(ctx, { x, y, w, h }, fill, r);
    else { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.strokeStyle = fill; ctx.lineWidth = 3; ctx.stroke(); }
  };
  const dot = (x: number, y: number, r: number) => disk(ctx, x, y, r, accent);
  switch (kind) {
    case 'server':
      for (const n of [-26, -8, 10]) {
        panel(-40, n, 80, 15);
        dot(-29, n + 7, 3); dot(-20, n + 7, 2);
        line(ctx, 13, n + 7, 29, n + 7, accent, 2);
      }
      line(ctx, 0, 25, 0, 38, accent, 3); line(ctx, -19, 38, 19, 38, accent, 3);
      break;
    case 'container':
      panel(-40, -23, 80, 51, 6);
      for (let n = -26; n < 30; n += 13) line(ctx, n, -12, n, 17, accent, 2);
      line(ctx, -30, 35, 30, 35, accent, 3);
      break;
    case 'network': {
      const nodes = [[-35, -28], [32, -30], [-27, 30], [34, 24]];
      for (const [nx, ny] of nodes) {
        line(ctx, 0, 0, nx, ny, fill, 4);
        dot(nx, ny, 8); dot(nx * (time % 1), ny * (time % 1), 4);
      }
      disk(ctx, 0, 0, 13, fill); dot(0, 0, 5);
      break;
    }
    case 'person':
      disk(ctx, 0, -24, 17, fill); panel(-24, -1, 48, 39, 16);
      line(ctx, -17, 10, -36, 23 + Math.sin(time * 2) * 6, fill, 9);
      line(ctx, 17, 10, 36, 18 - Math.sin(time * 2) * 8, fill, 9);
      dot(-5, -24, 2); dot(5, -24, 2);
      line(ctx, -9, 13, 9, 13, accent, 3);
      break;
    case 'document':
      panel(-28, -39, 56, 78, 5);
      for (const yy of [-17, -3, 11]) line(ctx, -16, yy, yy === 11 ? 6 : 16, yy, accent, 3);
      break;
    case 'landmark':
      ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(-43, -13); ctx.lineTo(0, -39); ctx.lineTo(43, -13); ctx.closePath(); ctx.fill();
      for (const xx of [-30, -13, 4, 21]) panel(xx, -6, 8, 32, 1);
      line(ctx, -41, 32, 41, 32, accent, 5); line(ctx, -33, 39, 33, 39, accent, 3);
      break;
    case 'map':
      for (const n of [-31, -10, 11, 32]) line(ctx, n, -33, n + 8, 32, fill, 2);
      line(ctx, -35, 25, -5, -18, fill, 3); line(ctx, -5, -18, 33, 13, fill, 3);
      dot(-35, 25, 6); dot(-5, -18, 7); dot(33, 13, 6);
      break;
    case 'tool':
      ctx.save(); ctx.rotate(time * 0.4);
      for (let n = 0; n < 8; n++) { panel(-5, -35, 10, 15, 2); ctx.rotate(Math.PI / 4); }
      disk(ctx, 0, 0, 27, fill); dot(0, 0, 12); ctx.restore();
      break;
    case 'data':
      line(ctx, -36, 34, 38, 34, accent, 2);
      for (let n = 0; n < 4; n++) {
        const h = [24, 46, 34, 57][n] * (0.83 + 0.17 * Math.sin(time + n));
        panel(n * 18 - 31, 28 - h, 12, h);
      }
      break;
    case 'sun':
      disk(ctx, 0, 0, 20, fill);
      for (let n = 0; n < 8; n++) {
        const angle = n * Math.PI / 4 + time * 0.12;
        line(ctx, 28 * Math.cos(angle), 28 * Math.sin(angle), 38 * Math.cos(angle), 38 * Math.sin(angle), outline ? fill : accent, 3.5);
      }
      break;
    case 'water':
      ctx.fillStyle = fill; ctx.strokeStyle = fill; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(0, -40);
      ctx.bezierCurveTo(8, -23, 27, -11, 27, 8); ctx.bezierCurveTo(27, 41, -27, 41, -27, 8);
      ctx.bezierCurveTo(-27, -11, -8, -23, 0, -40); ctx.closePath();
      if (outline) ctx.stroke(); else ctx.fill();
      line(ctx, -10, 21, 8, 21 + 2 * Math.sin(time * 3), outline ? fill : accent, 3);
      break;
    case 'cloud': {
      const offset = 3 * Math.sin(time);
      for (const [cx, cy, r] of [[-21, 0, 15], [-6, -9, 22], [15, -5, 18], [27, 2, 13]]) {
        disk(ctx, cx + offset, cy, r, fill);
      }
      if (!outline) for (const x of [-17, 3, 22]) line(ctx, x + offset, 13, x + offset - 4, 25, accent, 2.5);
      break;
    }
    case 'vapor':
      for (const n of [-1, 0, 1]) {
        const x = n * 19;
        const drift = Math.sin(time * 2 + n) * 5;
        ctx.strokeStyle = fill; ctx.lineWidth = 4; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x, 37); ctx.bezierCurveTo(x - 19 + drift, 13, x + 22 + drift, -4, x, -36); ctx.stroke();
      }
      break;
    case 'idea':
      disk(ctx, 0, -8, 23, fill); panel(-10, 10, 20, 22, 5);
      line(ctx, -8, 39, 8, 39, accent, 3);
      for (let n = 0; n < 5; n++) {
        const a = (n + 1) * Math.PI / 4;
        line(ctx, Math.cos(a) * 29, -8 - Math.sin(a) * 29, Math.cos(a) * 38, -8 - Math.sin(a) * 38, accent, 3);
      }
      break;
  }
  ctx.restore();
}

export function sceneDirection(scene: Scene, seed: number): VideoDirection {
  if (scene.direction) return scene.direction;
  const layouts = ['split', 'sequence', 'network'] as const;
  return {
    composition: layouts[seed % layouts.length], environment: 'studio', camera: 'push', headline: 'top',
    palette: 'cool', subject: scene.labels[0] || scene.title,
    objects: scene.labels.map((label, index) => ({ label, kind: identifyObject(label), reveal: index * 0.13, mention: label })),
  };
}
