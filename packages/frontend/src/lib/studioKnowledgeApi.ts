import type { ReportSettings, StudioArtifact } from '../../../shared/studioReports.js';
import { authenticatedFetch } from './api';
import { readEventStream } from './eventStream';

type Replacement = { id: string; version: string };
type GenerationBase = { language: string; sourceIds: string[]; requestId: string; replace?: Replacement };
export type KnowledgeRequest =
  | (GenerationBase & ({ type: 'reports'; settings: ReportSettings } | { type: 'mind-map'; topic: string }))
  | (Replacement & { type: 'expand'; target: number });

export async function generateKnowledge(path: string, request: KnowledgeRequest, signal: AbortSignal, onStage: (stage: string) => void) {
  const response = await authenticatedFetch(`${path}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!response.ok || !response.body) {
    const failure: unknown = await response.json().catch(() => undefined);
    const message = failure && typeof failure === 'object' && 'error' in failure ? failure.error : undefined;
    throw new Error(typeof message === 'string' ? message : 'Studio could not start generation. Try again.');
  }
  for await (const payload of readEventStream(response)) {
    const event = payload as { stage?: string; error?: string; artifact?: StudioArtifact; notice?: string };
    if (event.error) throw new Error(event.error);
    if (event.artifact) return { artifact: event.artifact, notice: event.notice };
    if (event.stage) onStage(event.stage);
  }
  throw new Error('Generation ended before Studio returned a result. Refresh history or try again.');
}
