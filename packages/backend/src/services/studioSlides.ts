import PptxGenJS from 'pptxgenjs';
import PDFDocument from 'pdfkit';
import { createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import type { Slide, SlideRequest, StudioMedia } from './studioMediaTypes.js';

const styles: Record<SlideRequest['style'], [string, string, string]> = {
  professional: ['172239', '244d6b', 'F5F8FC'],
  educational: ['18392D', '258468', 'F1F8F3'],
  technical: ['142941', '087E98', 'F0F8FB'],
  minimal: ['22272B', '4A5963', 'FFFFFF'],
  modern: ['281F42', '7954B5', 'F7F3FF'],
  academic: ['3B2632', '9D5A51', 'FCF7EF'],
};

export async function exportSlides(slides: Slide[], request: SlideRequest, sources: NonNullable<StudioMedia['content']['sources']>,
  dir: string, signal: AbortSignal) {
  const deck = new PptxGenJS();
  deck.layout = request.aspect === '16:9' ? 'LAYOUT_WIDE' : 'LAYOUT_4X3';
  deck.subject = 'SourcePilot Studio presentation';
  const width = request.aspect === '16:9' ? 13.333 : 10;
  const height = 7.5;
  const [defaultInk, defaultAccent, defaultBackground] = styles[request.style];
  const accent = request.accentColor?.slice(1) ?? defaultAccent;
  const background = request.slideBackground?.slice(1) ?? defaultBackground;
  const brightness = [0.299, 0.587, 0.114].reduce((sum, weight, index) =>
    sum + weight * Number.parseInt(background.slice(index * 2, index * 2 + 2), 16), 0);
  const ink = request.slideBackground ? (brightness < 145 ? 'FFFFFF' : '182236') : defaultInk;
  const fonts = {
    sans: { deck: 'Arial', pdf: 'Helvetica' }, serif: { deck: 'Times New Roman', pdf: 'Times-Roman' },
    mono: { deck: 'Courier New', pdf: 'Courier' },
  };
  const font = request.slideFont ? fonts[request.slideFont] : undefined;
  const pdf = new PDFDocument({ autoFirstPage: false, margin: 0, compress: true });
  const out = createWriteStream(path.join(dir, 'deck.pdf'));
  const completed = finished(out);
  void completed.catch(() => {});
  pdf.pipe(out);

  try {
    for (const [index, slide] of slides.entries()) {
      signal.throwIfAborted();
      const page = deck.addSlide();
      page.background = { color: background };
      const data = slide.chart.length > 1;
      const diagram = !data && slide.diagram.length > 1;
      const hasVisual = data || diagram;
      const textWidth = hasVisual ? width * 0.46 : width - 1.4;
      const leftVisual = hasVisual && request.slideLayout === 'visual-left';
      const visualWidth = width * 0.45 - 0.6;
      const xVisual = leftVisual ? 0.65 : width * 0.55;
      const xBody = leftVisual ? width * 0.5 : 0.65;
      const bodyFont = request.density === 'detailed' ? 15 : request.density === 'concise' ? 22 : 18;
      const references = slide.references.map(ref => sources[ref - 1] ? `[${ref}] ${sources[ref - 1].name}` : '').filter(Boolean);
      for (const point of slide.chart) if (sources[point.source - 1]) references.push(`[${point.source}] ${sources[point.source - 1].name}`);
      const footnote = [...new Set(references)].join('  ·  ');
      page.addShape(deck.ShapeType.rect, { x: 0, y: 0, w: width, h: 0.13, line: { color: accent }, fill: { color: accent } });
      page.addText(slide.title, { x: 0.62, y: 0.52, w: width - 1.24, h: 1.05, color: ink,
        fontFace: font?.deck ?? 'Inter', fontSize: 29, bold: true, valign: 'middle', fit: 'shrink' });
      page.addText(slide.bullets.map(bullet => ({ text: bullet, options: { bullet: true, breakLine: true } })),
        { x: xBody, y: 1.86, w: textWidth, h: 4.62, margin: 5, color: ink,
          fontFace: font?.deck ?? 'Inter', fontSize: bodyFont, breakLine: false, valign: 'top', fit: 'shrink' });
      if (data) {
        page.addChart(deck.ChartType.bar, [{ name: 'Source data', labels: slide.chart.map(point => point.label), values: slide.chart.map(point => point.value) }],
          { x: xVisual, y: 2, w: visualWidth, h: 3.9, showLegend: false, showValue: true, chartColors: [accent] });
      } else if (diagram) {
        slide.diagram.forEach((label, step) => {
          const y = 1.95 + step * 0.83;
          page.addShape(deck.ShapeType.roundRect, { x: xVisual, y, w: visualWidth, h: 0.55, rectRadius: 0.1,
            line: { color: accent }, fill: { color: background } });
          page.addText(label, { x: xVisual + 0.12, y: y + 0.05, w: visualWidth - 0.24, h: 0.43, fontSize: 14, color: ink, align: 'center', fit: 'shrink' });
          if (step < slide.diagram.length - 1) page.addShape(deck.ShapeType.line, {
            x: xVisual + visualWidth / 2, y: y + 0.56, w: 0, h: 0.26, line: { color: accent, endArrowType: 'triangle' },
          });
        });
      }
      if (request.notes && slide.notes) page.addNotes(slide.notes);
      page.addText(footnote, { x: 0.65, y: 6.77, w: width - 1.52, h: 0.38, fontSize: 8, color: ink, fit: 'shrink' });
      page.addText(String(index + 1), { x: width - 0.85, y: 6.82, w: 0.4, h: 0.3, fontSize: 10, color: accent, align: 'right' });

      pdf.addPage({ size: [width * 72, height * 72], margin: 0 });
      if (font || process.env.STUDIO_PDF_FONT) pdf.font(font?.pdf ?? process.env.STUDIO_PDF_FONT!);
      pdf.rect(0, 0, width * 72, height * 72).fill('#' + background);
      pdf.rect(0, 0, width * 72, 9).fill('#' + accent);
      pdf.fillColor('#' + ink).fontSize(28).text(slide.title, 47, 42, { width: (width - 1.3) * 72, height: 74, ellipsis: true });
      pdf.fontSize(bodyFont).list(slide.bullets, xBody * 72, 135, { width: textWidth * 72 - 15, height: 330, lineGap: 5 });
      if (data) {
        const max = Math.max(1, ...slide.chart.map(point => Math.abs(point.value)));
        const y = 160, x = xVisual * 72, w = visualWidth * 72, step = 41;
        slide.chart.forEach((point, n) => {
          pdf.fillColor('#' + ink).fontSize(10).text(point.label + ' · ' + point.value, x, y + n * step, { width: w, lineBreak: false });
          const span = Math.abs(point.value) / max * (w / 2 - 6);
          pdf.rect(x + w / 2 + (point.value < 0 ? -span : 0), y + n * step + 16, span, 8).fill('#' + accent);
        });
      } else if (diagram) {
        slide.diagram.forEach((label, step) => {
          const x = xVisual * 72, y = 146 + step * 57, w = visualWidth * 72;
          pdf.roundedRect(x, y, w, 36, 5).stroke('#' + accent);
          pdf.fillColor('#' + ink).fontSize(13).text(label, x + 8, y + 10, { width: w - 16, align: 'center', height: 25 });
          if (step < slide.diagram.length - 1) pdf.moveTo(x + w / 2, y + 37).lineTo(x + w / 2, y + 56).stroke('#' + accent);
        });
      }
      pdf.fillColor('#' + ink).fontSize(8).text(footnote, 47, 488, { width: (width - 1.5) * 72, height: 31, ellipsis: true });
      pdf.fillColor('#' + accent).fontSize(10).text(String(index + 1), width * 72 - 60, 494, { width: 25, align: 'right', lineBreak: false });
    }
    pdf.end();
    await completed;
    signal.throwIfAborted();
    await deck.writeFile({ fileName: path.join(dir, 'deck.pptx'), compression: true });
  } catch (error) {
    out.destroy();
    await completed.catch(() => {});
    throw error;
  }
}
