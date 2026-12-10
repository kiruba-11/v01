import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as xlsx from 'xlsx';
import { parseDocument } from './documentParser.js';

it('extracts XLSX tables on their own pages and respects the table option', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sourcepilot-spreadsheet-'));
  try {
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['Name', 'Count'], ['A', 0]]), 'First');
    xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['Name', 'Count'], ['B']]), 'Second');
    const file = join(directory, 'fixture.xlsx');
    await writeFile(file, xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer);

    const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const parsed = await parseDocument(file, mimeType);
    expect(parsed.metadata.tablesCount).toBe(2);
    expect(parsed.pages.map(page => page.tables)).toEqual([
      [{ pageNumber: 1, headers: ['Name', 'Count'], rows: [['A', '0']] }],
      [{ pageNumber: 2, headers: ['Name', 'Count'], rows: [['B', '']] }],
    ]);
    const withoutTables = await parseDocument(file, mimeType, { extractTables: false });
    expect(withoutTables.metadata.tablesCount).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('extracts CSV tables', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sourcepilot-spreadsheet-'));
  try {
    const file = join(directory, 'fixture.csv');
    await writeFile(file, 'Name,Count\nC,2\n');
    expect((await parseDocument(file, 'text/csv')).pages[0].tables).toEqual([
      { pageNumber: 1, headers: ['Name', 'Count'], rows: [['C', '2']] },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
