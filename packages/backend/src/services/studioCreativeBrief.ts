import { z } from 'zod';

export const studioBriefSchema = z.object({
  description: z.string().trim().max(4000).default(''),
  advanced: z.string().trim().max(3000).default(''),
  preferences: z.record(z.string().max(70), z.string().trim().max(400)).default({}),
}).refine(brief => Object.keys(brief.preferences).length <= 12);

const line = z.string().trim().min(1).max(500);
export const studioPlanSchema = z.object({
  topic: line.max(250),
  style: line,
  audience: line,
  length: line,
  structure: z.array(line).min(1).max(10),
  content: line,
  direction: line,
  narration: z.string().trim().max(500).nullish().transform(value => value || undefined),
  limitations: z.array(line).max(6).default([]),
  options: z.record(z.string(), z.union([z.string().max(80), z.number().finite(), z.boolean()])).default({}),
});

export type StudioBrief = z.infer<typeof studioBriefSchema>;
export type StudioPlan = z.infer<typeof studioPlanSchema>;
export const studioCreativeSchema = z.object({
  brief: studioBriefSchema,
  plan: studioPlanSchema,
});
export type StudioCreative = z.infer<typeof studioCreativeSchema>;

export function hasStudioBrief(brief?: StudioBrief): brief is StudioBrief {
  return !!brief && !!(brief.description || brief.advanced || Object.values(brief.preferences).some(Boolean));
}

export function studioDirection(creative?: StudioCreative, stage?: 'lesson' | 'speech' | 'visual') {
  if (!creative) return '';
  const { brief, plan } = creative;
  const content = { topic: plan.topic, audience: plan.audience, content: plan.content, structure: plan.structure };
  const guidance = stage === 'lesson' ? content : stage === 'speech' ? { ...content, narration: plan.narration }
    : { ...content, direction: plan.direction, style: plan.style, ...(stage === 'visual' ? {} : { narration: plan.narration }) };
  return `\nApproved creative plan: ${JSON.stringify(guidance)}.
Original user instructions: ${JSON.stringify(brief)}.
Apply these preferences where relevant to this stage. The evidence controls factual claims. The requested schema and resolved technical settings control the output shape.${stage === 'speech' || stage === 'lesson' ? ' Use only educational content, audience, depth, and speaking preferences. Keep production and visual directions out of the lesson and spoken words.' : ''}`;
}
