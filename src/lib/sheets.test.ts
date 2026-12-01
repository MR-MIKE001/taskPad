import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { createInitialData, reducer } from '../store/reducer';
import { sanitize } from '../store/persistence';
import { mergeData } from './exportData';
import { checkSpreadsheet, readSpreadsheetFile } from './sheetFiles';
import { baseName, createSheet, normalizeGrid, parseCSV, sanitizeSheets, sheetToCSV } from './sheets';

const sheet = (id = 'S1') => createSheet({ name: 'Jobs', source: 'jobs.csv', columns: ['Company', 'Role'], rows: [['Acme', 'Engineer']] }, 1000, id);

describe('parseCSV', () => {
  it('handles quotes, escaped quotes, embedded commas and newlines, CRLF and a BOM', () => {
    const text = '\uFEFFCompany,Description\r\n"Acme, Inc.","Says ""hi""\nsecond line"\r\nBeta,plain\r\n';
    expect(parseCSV(text)).toEqual([
      ['Company', 'Description'],
      ['Acme, Inc.', 'Says "hi"\nsecond line'],
      ['Beta', 'plain'],
    ]);
  });

  it('detects semicolon and tab delimiters', () => {
    expect(parseCSV('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCSV('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('normalizeGrid', () => {
  it('keeps the file’s own columns and order, skips blank rows and empty columns, names unnamed ones', () => {
    const result = normalizeGrid([
      ['', '', ''],
      ['Job title', 'Employer', '', 'Pay', ''],
      ['Designer', 'Acme', 'x', '£40k', ''],
      ['', '', '', '', ''],
      ['PM', 'Beta'],
    ]);
    expect(result).toEqual({
      ok: true,
      columns: ['Job title', 'Employer', 'Column 3', 'Pay'],
      rows: [
        ['Designer', 'Acme', 'x', '£40k'],
        ['PM', 'Beta', '', ''],
      ],
      truncated: false,
    });
  });

  it('adds nothing: a sheet without status or date columns stays without them', () => {
    const result = normalizeGrid([['Company'], ['Acme']]);
    expect(result.ok && result.columns).toEqual(['Company']);
  });

  it('rejects an empty grid', () => {
    expect(normalizeGrid([[''], []]).ok).toBe(false);
  });
});

describe('sheetToCSV', () => {
  it('round-trips through parseCSV unchanged', () => {
    const s = createSheet({ name: 'x', source: '', columns: ['A', 'B, with comma'], rows: [['line1\nline2', 'say "hi"'], ['-5', '']] });
    const [header, ...rows] = parseCSV(sheetToCSV(s));
    expect(header).toEqual(s.columns);
    expect(rows).toEqual(s.rows);
  });

  it('neutralises formulas but leaves plain negative numbers and phone numbers alone', () => {
    const s = createSheet({ name: 'x', source: '', columns: ['A'], rows: [['=HYPERLINK("x")'], ['-12.5'], ['+44 20 7946 0000'], ['@cmd']] });
    expect(sheetToCSV(s)).toBe('A\r\n"\'=HYPERLINK(""x"")"\r\n-12.5\r\n+44 20 7946 0000\r\n\'@cmd\r\n');
  });
});

describe('sheet reducer actions', () => {
  it('adds, edits cells, adds and deletes rows, renames and deletes', () => {
    let state = reducer(createInitialData(), { type: 'sheet/add', sheets: [sheet()] });
    state = reducer(state, { type: 'sheet/setCell', id: 'S1', row: 0, col: 1, value: 'Lead', now: 2 });
    expect(state.sheets[0]?.rows).toEqual([['Acme', 'Lead']]);
    state = reducer(state, { type: 'sheet/addRow', id: 'S1', now: 3 });
    expect(state.sheets[0]?.rows).toEqual([['Acme', 'Lead'], ['', '']]);
    state = reducer(state, { type: 'sheet/deleteRow', id: 'S1', row: 0, now: 4 });
    expect(state.sheets[0]?.rows).toEqual([['', '']]);
    state = reducer(state, { type: 'sheet/rename', id: 'S1', name: '  2026   search ', now: 5 });
    expect(state.sheets[0]?.name).toBe('2026 search');
    expect(reducer(state, { type: 'sheet/delete', id: 'S1' }).sheets).toEqual([]);
  });

  it('returns the same state for no-op edits, so they add no undo step', () => {
    const state = reducer(createInitialData(), { type: 'sheet/add', sheets: [sheet()] });
    expect(reducer(state, { type: 'sheet/setCell', id: 'S1', row: 0, col: 0, value: 'Acme', now: 9 })).toBe(state);
    expect(reducer(state, { type: 'sheet/setCell', id: 'S1', row: 5, col: 0, value: 'x', now: 9 })).toBe(state);
    expect(reducer(state, { type: 'sheet/setCell', id: 'nope', row: 0, col: 0, value: 'x', now: 9 })).toBe(state);
  });
});

describe('sheet storage', () => {
  it('loads old data without sheets as an empty list', () => {
    expect(sanitize({ version: 1, lists: [], tasks: [], jobs: [] }).sheets).toEqual([]);
  });

  it('repairs malformed sheets: pads short rows, drops non-strings, drops unusable sheets and duplicates', () => {
    const sheets = sanitizeSheets([
      { id: 'A', name: 'Ok', columns: ['X', 'Y'], rows: [['1'], ['1', 2, 'extra']] },
      { id: 'A', name: 'Dup', columns: ['X'] },
      { id: '', columns: ['X'] },
      { id: 'B', columns: [] },
      'junk',
    ]);
    expect(sheets).toHaveLength(1);
    expect(sheets[0]?.rows).toEqual([['1', ''], ['1', '']]);
  });

  it('merges sheets by id on JSON import', () => {
    const current = { ...createInitialData(), sheets: [sheet('A')] };
    const incoming = { ...createInitialData(), sheets: [{ ...sheet('A'), name: 'Renamed' }, sheet('B')] };
    expect(mergeData(current, incoming).sheets.map((s) => `${s.id}:${s.name}`)).toEqual(['A:Renamed', 'B:Jobs']);
  });

  it('baseName strips folders and extension', () => {
    expect(baseName('C:\\docs\\My jobs 2026.xlsx')).toBe('My jobs 2026');
  });
});

describe('readSpreadsheetFile', () => {
  it('imports an Excel workbook, one group per non-empty sheet, values as shown', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Company', 'Role', 'Salary'], ['Acme', 'Engineer', 90000], ['Beta', 'Designer', '']]), 'Applied');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([]), 'Empty');
    const bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    const result = await readSpreadsheetFile(new File([bytes], 'search.xlsx'), 1);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.skipped).toEqual(['Empty']);
    expect(result.sheets).toHaveLength(1);
    expect(result.sheets[0]).toMatchObject({
      name: 'search – Applied',
      source: 'search.xlsx',
      columns: ['Company', 'Role', 'Salary'],
      rows: [
        ['Acme', 'Engineer', '90000'],
        ['Beta', 'Designer', ''],
      ],
    });
  });

  it('imports a CSV file named after the file', async () => {
    const result = await readSpreadsheetFile(new File(['Employer,Notes\nAcme,"call back"\n'], 'leads.csv', { type: 'text/csv' }));
    expect(result.ok && result.sheets[0]).toMatchObject({ name: 'leads', columns: ['Employer', 'Notes'], rows: [['Acme', 'call back']] });
  });

  it('rejects files that are not spreadsheets', async () => {
    const result = await readSpreadsheetFile(new File(['%PDF-1.7 garbage'], 'cv.pdf'));
    expect(result).toEqual({ ok: false, error: expect.stringContaining('is not a spreadsheet') });
  });
});

describe('checkSpreadsheet (import safety gate)', () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  const xlsxBytes = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['A'], ['1']]), 'S');
    return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
  };

  it('accepts real CSV, TSV and Excel files', () => {
    expect(checkSpreadsheet('a.csv', enc('Company,Role\nAcme,Dev\n'))).toMatchObject({ ok: true, kind: 'csv' });
    expect(checkSpreadsheet('a.TSV', enc('A\tB\n1\t2'))).toMatchObject({ ok: true, kind: 'csv' });
    expect(checkSpreadsheet('a.xlsx', xlsxBytes())).toEqual({ ok: true, kind: 'workbook' });
  });

  it('accepts a Windows-1252 CSV from older Excel', () => {
    const check = checkSpreadsheet('a.csv', new Uint8Array([0x50, 0x61, 0x79, 0x0a, 0xa3, 0x34, 0x30]));
    expect(check).toMatchObject({ ok: true, text: 'Pay\n£40' });
  });

  it('rejects other file types by extension', () => {
    for (const name of ['cv.docx', 'cv.pdf', 'photo.png', 'notes.txt', 'page.html', 'script.js', 'noextension']) {
      expect(checkSpreadsheet(name, enc('a,b')).ok).toBe(false);
    }
  });

  it('rejects files renamed to look like spreadsheets', () => {
    const docxLike = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...enc('word/document.xml')]);
    expect(checkSpreadsheet('cv.xlsx', docxLike).ok).toBe(false);
    expect(checkSpreadsheet('cv.xlsx', enc('Company,Role')).ok).toBe(false);
    expect(checkSpreadsheet('cv.csv', xlsxBytes()).ok).toBe(false);
    expect(checkSpreadsheet('cv.csv', enc('%PDF-1.7 ...')).ok).toBe(false);
    expect(checkSpreadsheet('img.csv', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toMatchObject({ ok: false });
    expect(checkSpreadsheet('page.csv', enc('<!DOCTYPE html><html><script>alert(1)</script>')).ok).toBe(false);
    expect(checkSpreadsheet('pic.csv', enc('  <svg xmlns="http://www.w3.org/2000/svg"></svg>')).ok).toBe(false);
    expect(checkSpreadsheet('bin.csv', new Uint8Array([0x41, 0x00, 0x42])).ok).toBe(false);
    expect(checkSpreadsheet('old.xls', enc('not ole')).ok).toBe(false);
  });

  it('rejects empty files', () => {
    expect(checkSpreadsheet('a.csv', new Uint8Array())).toEqual({ ok: false, error: 'The file is empty.' });
  });
});
