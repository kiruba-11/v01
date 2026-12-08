export type ReportTemplate = 'custom' | 'briefing' | 'study' | 'blog' | 'architecture' | 'case' | 'primer' | 'comparative';
export const reportTemplates: Record<ReportTemplate, { name: string; description: string; structure: string; style: string; tone: string }>;

export type ReportSettings = {
  format: 'interactive' | 'document';
  template: ReportTemplate;
  topic: string;
  structure: string;
  style: string;
  depth: 'concise' | 'balanced' | 'detailed';
  tone: string;
};
export type StudioReference = { sourceId: string; chunkId?: string; name: string; excerpt: string };
export type MapNode = { label: string; detail: string; refs: number[]; parent: number };
export type MapData = { nodes: MapNode[] };
export type ReportComponent =
  | { kind: 'callout' | 'explanation'; title: string; text: string }
  | { kind: 'diagram'; title: string; nodes: string[]; edges: { from: number; to: number; label: string }[] }
  | { kind: 'chart'; title: string; points: { label: string; value: number; ref: number }[] }
  | { kind: 'check'; title: string; text: string; answer: string };
export type ReportData = { sections: { title: string; body: string; refs: number[]; components: ReportComponent[] }[] };
export type StudioArtifact = {
  id: string;
  version: string;
  createdAt: string;
  title: string;
  language: string;
  sourceIds: string[];
  topic: string;
  references: StudioReference[];
  content: string;
} & (
  | { type: 'mind-map'; data: MapData }
  | { type: 'reports'; data: ReportData; settings: ReportSettings; feedback?: 'good' | 'bad' }
);
