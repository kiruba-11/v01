import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createContactSheet, fixtureCoordinate, fixtureGeometry, fixtureNames, renderStyleFixture, videoStyleFixtures }
  from '../src/services/__fixtures__/studioVideoContactFixtures.js';
import { lintVideoFrame } from '../src/services/studioVideoLint.js';
import { studioStyleIds, studioStyleRegistry } from '../src/services/studioStyleRegistry.js';

const { values } = parseArgs({ options: {
  output: { type: 'string', default: 'generated/studio/contact-sheet.png' },
  'report-only': { type: 'boolean' },
  fallback: { type: 'boolean' },
} });
const output = path.resolve(values.output);
const sheet = createContactSheet();
const ctx = sheet.getContext('2d');
ctx.fillStyle = '#101827';
ctx.fillRect(0, 0, sheet.width, sheet.height);
const reports = [];
for (const [index, style] of studioStyleIds.entries()) {
  const definition = studioStyleRegistry[style];
  for (const [fixtureIndex, scene] of videoStyleFixtures.entries()) {
    const fixture = fixtureNames[fixtureIndex];
    const { frame, trace, prepared } = renderStyleFixture(style, scene, !values.fallback, true);
    const issues = lintVideoFrame(trace!);
    const deduplicated = [...new Map(issues.map(issue => [JSON.stringify(issue), issue])).values()];
    reports.push({ style, fixture, renderedStyle: prepared.pack.id, issues: deduplicated });
    const { x, y } = fixtureCoordinate(index, fixtureIndex);
    ctx.fillStyle = '#ffffff';
    ctx.font = '14px sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${definition.name} / ${fixture}`, x + 8, y + fixtureGeometry.header / 2, fixtureGeometry.width - 16);
    ctx.drawImage(frame, x, y + fixtureGeometry.header);
    const suffix = prepared.pack.id !== style ? ` → ${prepared.pack.id}` : '';
    console.log(`${style}${suffix} / ${fixture}: ${deduplicated.length ? `${deduplicated.length} issue(s)` : 'PASS'}`);
    for (const issue of deduplicated) console.log(`  [${issue.rule}] ${issue.element} — ${issue.message}`);
  }
}
await fs.mkdir(path.dirname(output), { recursive: true });
await fs.writeFile(output, await sheet.encode('png'));
await fs.writeFile(output + '.lint.json', JSON.stringify(reports, null, 2) + '\n');
console.log(`Saved ${output} and ${output}.lint.json`);
if (!values['report-only'] && reports.some(report => report.issues.length)) process.exitCode = 1;
