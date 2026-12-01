import { cleanTitle, newId } from './text';
import { LIMITS, type EmploymentSheet } from '../store/types';

/*
 * Employment sheets: spreadsheets imported as-is. The rule is "keep what the file has": the columns are the file's
 * own header row, values stay strings exactly as they appeared, and nothing (status, dates, ids) is added. That is
 * what lets a sheet export back in the same shape it came in.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

// --- CSV ---------------------------------------------------------------------------------------------------------

/** Picks the delimiter that appears most on the first line outside quotes: comma, semicolon (European Excel) or tab. */
function detectDelimiter(text: string): string {
  let firstLine = '';
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    if (!quoted) firstLine += ch;
  }
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] > 0 ? best[0] : ',';
}

/** RFC 4180 parser: quoted fields, doubled quotes, newlines inside quotes, CRLF or LF, optional BOM. */
export function parseCSV(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * Spreadsheet apps run cells starting with = + - @ as formulas, so those get a leading apostrophe on CSV export.
 * Plain numbers such as `-5` or `+44 20 7946 0000`-style phone numbers made only of digits are left alone.
 */
function guardFormula(value: string): string {
  if (/^[=@\t\r]/.test(value)) return `'${value}`;
  if (/^[+-]/.test(value) && !/^[+-]?[\d\s().,]+$/.test(value)) return `'${value}`;
  return value;
}

function csvField(value: string): string {
  const guarded = guardFormula(value);
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function sheetToCSV(sheet: Pick<EmploymentSheet, 'columns' | 'rows'>): string {
  return [sheet.columns, ...sheet.rows].map((row) => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}

// --- building a sheet from a grid ---------------------------------------------------------------------------------

const cellText = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.slice(0, LIMITS.sheetCell);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  return '';
};

const isBlankRow = (row: readonly string[]) => row.every((c) => c.trim() === '');

export type GridResult = { ok: true; columns: string[]; rows: string[][]; truncated: boolean } | { ok: false; error: string };

/**
 * Turns a raw grid (first non-empty row = header) into columns and rows. Blank rows are skipped, columns that
 * are completely empty (no header, no values) are dropped, and an unnamed column with data becomes "Column N".
 */
export function normalizeGrid(grid: readonly (readonly unknown[])[]): GridResult {
  const text = grid.map((row) => (Array.isArray(row) ? row.map(cellText) : []));
  const headerIndex = text.findIndex((row) => !isBlankRow(row));
  if (headerIndex === -1) return { ok: false, error: 'The spreadsheet is empty.' };

  const header = text[headerIndex] ?? [];
  let body = text.slice(headerIndex + 1).filter((row) => !isBlankRow(row));
  const truncated = body.length > LIMITS.sheetRows;
  body = body.slice(0, LIMITS.sheetRows);

  const width = Math.min(Math.max(header.length, ...body.map((r) => r.length)), LIMITS.sheetColumns);
  const keep: number[] = [];
  for (let c = 0; c < width; c++) {
    if ((header[c] ?? '').trim() !== '' || body.some((r) => (r[c] ?? '').trim() !== '')) keep.push(c);
  }
  if (keep.length === 0) return { ok: false, error: 'The spreadsheet has no columns.' };

  const columns = keep.map((c, i) => cleanTitle(header[c] ?? '', LIMITS.sheetName) || `Column ${i + 1}`);
  const rows = body.map((r) => keep.map((c) => r[c] ?? ''));
  return { ok: true, columns, rows, truncated };
}

export function createSheet(input: { name: string; source: string; columns: string[]; rows: string[][] }, now = Date.now(), id = newId()): EmploymentSheet {
  return {
    id,
    name: cleanTitle(input.name, LIMITS.sheetName) || 'Imported sheet',
    source: cleanTitle(input.source, LIMITS.sheetName),
    columns: input.columns,
    rows: input.rows,
    createdAt: now,
    updatedAt: now,
  };
}

/** A file name without its extension, used as the group name: `My jobs 2026.xlsx` → `My jobs 2026`. */
export function baseName(fileName: string): string {
  return fileName.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || fileName;
}

// --- edits (pure, used by the reducer) ----------------------------------------------------------------------------

export function setCell(sheet: EmploymentSheet, row: number, col: number, value: string, now: number): EmploymentSheet {
  const current = sheet.rows[row];
  if (!current || col < 0 || col >= sheet.columns.length) return sheet;
  const next = value.slice(0, LIMITS.sheetCell);
  if (current[col] === next) return sheet;
  const rows = sheet.rows.slice();
  rows[row] = current.map((c, i) => (i === col ? next : c));
  return { ...sheet, rows, updatedAt: now };
}

export function addRow(sheet: EmploymentSheet, now: number): EmploymentSheet {
  if (sheet.rows.length >= LIMITS.sheetRows) return sheet;
  return { ...sheet, rows: [...sheet.rows, sheet.columns.map(() => '')], updatedAt: now };
}

export function deleteRow(sheet: EmploymentSheet, row: number, now: number): EmploymentSheet {
  if (row < 0 || row >= sheet.rows.length) return sheet;
  return { ...sheet, rows: sheet.rows.filter((_, i) => i !== row), updatedAt: now };
}

export function matchesSheetRow(row: readonly string[], query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = row.join('\n').toLowerCase();
  return words.every((w) => haystack.includes(w));
}

// --- storage / import boundary ------------------------------------------------------------------------------------

function sanitizeSheet(raw: unknown, now: number): EmploymentSheet | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id || !Array.isArray(raw.columns)) return null;
  const columns = raw.columns
    .slice(0, LIMITS.sheetColumns)
    .map((c, i) => cleanTitle(typeof c === 'string' ? c : '', LIMITS.sheetName) || `Column ${i + 1}`);
  if (columns.length === 0) return null;
  const rows = (Array.isArray(raw.rows) ? raw.rows : [])
    .filter(Array.isArray)
    .slice(0, LIMITS.sheetRows)
    .map((r: unknown[]) => columns.map((_, i) => (typeof r[i] === 'string' ? (r[i] as string).slice(0, LIMITS.sheetCell) : '')));
  const createdAt = finite(raw.createdAt, now);
  return {
    id: raw.id,
    name: cleanTitle(typeof raw.name === 'string' ? raw.name : '', LIMITS.sheetName) || 'Imported sheet',
    source: cleanTitle(typeof raw.source === 'string' ? raw.source : '', LIMITS.sheetName),
    columns,
    rows,
    createdAt,
    updatedAt: finite(raw.updatedAt, createdAt),
  };
}

/** Data saved before sheets existed has none; anything malformed is repaired or dropped. */
export function sanitizeSheets(raw: unknown, now = Date.now()): EmploymentSheet[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: EmploymentSheet[] = [];
  for (const item of raw) {
    const sheet = sanitizeSheet(item, now);
    if (!sheet || seen.has(sheet.id)) continue;
    seen.add(sheet.id);
    out.push(sheet);
    if (out.length >= LIMITS.sheets) break;
  }
  return out;
}
