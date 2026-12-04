import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { exportSlides } from './studioSlides.js';
import { mediaRequest, type Slide } from './studioMediaTypes.js';

it.each([5, 10, 15])('exports exactly %i slides in both the PowerPoint and PDF files', async count => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sourcepilot-deck-test-'));
  try {
    const request = mediaRequest.parse({ type: 'slide-deck', count, density: 'detailed', style: 'technical' });
    if (request.type !== 'slide-deck') throw new Error('Expected a slide deck request');
    const slides: Slide[] = Array.from({ length: count }, (_, index) => ({
      title: `Kubernetes lab, slide ${index + 1}`,
      bullets: ['The scheduler selects a worker node for an unscheduled pod.', 'A Service provides a stable endpoint for selected pods.'],
      notes: 'Explain how this component helps maintain desired state.',
      references: [1],
      diagram: ['API server', 'Scheduler', 'Worker node'],
      chart: [{ label: 'Nodes', value: 3, source: 1 }, { label: 'Pods', value: 6, source: 1 }],
    }));
    await exportSlides(slides, request, [{ id: 'source', name: 'Kubernetes lab notes' }], directory, new AbortController().signal);
    const [powerPoint, pdf] = await Promise.all([
      fs.readFile(path.join(directory, 'deck.pptx')),
      fs.readFile(path.join(directory, 'deck.pdf')),
    ]);
    // ZIP stores entry names uncompressed in both the local and central headers.
    const pptxPages = new Set(powerPoint.toString('latin1').match(/ppt\/slides\/slide\d+\.xml/g));
    expect(pptxPages.size).toBe(count);
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(count);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
