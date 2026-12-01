import { LIMITS, type EmploymentSheet } from '../store/types';
import { baseName, createSheet, normalizeGrid, parseCSV, sheetToCSV } from './sheets';
import { downloadFile } from './download';

/*
 * File I/O for Employment sheets. CSV is handled in-house; Excel (.xlsx/.xls/.ods) uses SheetJS, loaded on demand
 * so the library only downloads when someone actually imports or exports a workbook.
 */

/** Only real spreadsheet formats. The picker's `accept` is just a hint, so `checkSpreadsheet` enforces this again. */
const EXTENSIONS = ['csv', 'tsv', 'xlsx', 'xlsm', 'xls', 'ods'] as const;
type SheetExtension = (typeof EXTENSIONS)[number];

export const SHEET_ACCEPT = [
  ...EXTENSIONS.map((e) => `.${e}`),
  'text/csv',
  'text/tab-separated-values',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel.sheet.macroEnabled.12',
  'application/vnd.ms-excel',
  'application/vnd.oasis.opendocument.spreadsheet',
].join(',');

export type SheetImportResult =
  | { ok: true; sheets: EmploymentSheet[]; truncated: boolean; skipped: string[] }
  | { ok: false; error: string };

const NOT_A_SPREADSHEET = 'Only spreadsheets can be imported here: .csv, .tsv, .xlsx, .xlsm, .xls or .ods.';

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0) => signature.every((b, i) => bytes[offset + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** Finds an ASCII marker in the raw bytes (zip entry names are stored uncompressed). */
function includesAscii(bytes: Uint8Array, marker: string): boolean {
  const needle = ascii(marker);
  const first = needle[0];
  outer: for (let i = bytes.indexOf(first ?? 0); i !== -1 && i <= bytes.length - needle.length; i = bytes.indexOf(first ?? 0, i + 1)) {
    for (let j = 1; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const ZIP = [0x50, 0x4b, 0x03, 0x04];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
/** Formats that are never a CSV, whatever the file is called. */
const BINARY_SIGNATURES = [ZIP, OLE, ascii('%PDF'), [0x89, 0x50, 0x4e, 0x47], ascii('GIF8'), [0xff, 0xd8, 0xff], ascii('MZ'), [0x7f, 0x45, 0x4c, 0x46], [0x1f, 0x8b], ascii('Rar!'), [0x37, 0x7a, 0xbc, 0xaf]];

export type SpreadsheetCheck = { ok: true; kind: 'csv'; text: string } | { ok: true; kind: 'workbook' } | { ok: false; error: string };

/**
 * Safety gate run before any parsing. The extension must be a spreadsheet one, and the bytes must agree with it:
 * a workbook must really be an Excel/OpenDocument spreadsheet (a renamed .docx, PDF or image is refused), and a
 * CSV must be plain text (no binary data, no HTML/XML/SVG markup).
 */
export function checkSpreadsheet(fileName: string, bytes: Uint8Array): SpreadsheetCheck {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() as SheetExtension | undefined;
  if (!ext || !EXTENSIONS.includes(ext)) return { ok: false, error: `“${fileName}” is not a spreadsheet. ${NOT_A_SPREADSHEET}` };
  if (bytes.length === 0) return { ok: false, error: 'The file is empty.' };
  const mismatch = { ok: false, error: `“${fileName}” is named like a spreadsheet but its contents are not. ${NOT_A_SPREADSHEET}` } as const;

  if (ext === 'xlsx' || ext === 'xlsm') return startsWith(bytes, ZIP) && includesAscii(bytes, 'xl/workbook') ? { ok: true, kind: 'workbook' } : mismatch;
  if (ext === 'ods') return startsWith(bytes, ZIP) && includesAscii(bytes, 'application/vnd.oasis.opendocument.spreadsheet') ? { ok: true, kind: 'workbook' } : mismatch;
  if (ext === 'xls') return startsWith(bytes, OLE) && includesAscii(bytes, 'B\0o\0o\0k') /* "Workbook" or BIFF5 "Book" stream, UTF-16 */ ? { ok: true, kind: 'workbook' } : mismatch;

  // CSV / TSV: must be text.
  if (BINARY_SIGNATURES.some((sig) => startsWith(bytes, sig)) || bytes.subarray(0, 65_536).includes(0)) return mismatch;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Older Excel saves CSV in the Windows code page rather than UTF-8.
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  const start = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).trimStart().slice(0, 200).toLowerCase();
  if (/^<(!doctype|html|\?xml|svg|script|body|head|table)\b/.test(start)) return mismatch;
  // Control characters other than tab / newline / carriage return mean binary data that slipped past the signatures.
  const sample = text.slice(0, 65_536);
  let control = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) control++;
  }
  if (control > 0 && control / sample.length > 0.001) return mismatch;
  return { ok: true, kind: 'csv', text };
}

/** `Blob.arrayBuffer` with a FileReader fallback for older browsers (and jsdom in tests). */
function readBytes(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsArrayBuffer(file);
  });
}

/** Builds one group per non-empty sheet. A workbook with one sheet is named after the file; otherwise `File – Sheet`. */
export async function readSpreadsheetFile(file: File, now = Date.now()): Promise<SheetImportResult> {
  if (file.size > LIMITS.sheetFileBytes) {
    return { ok: false, error: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Spreadsheets up to ${LIMITS.sheetFileBytes / 1024 / 1024} MB can be imported.` };
  }
  const name = baseName(file.name);
  try {
    const bytes = new Uint8Array(await readBytes(file));
    const check = checkSpreadsheet(file.name, bytes);
    if (!check.ok) return check;

    if (check.kind === 'csv') {
      const grid = normalizeGrid(parseCSV(check.text));
      if (!grid.ok) return grid;
      return { ok: true, sheets: [createSheet({ name, source: file.name, columns: grid.columns, rows: grid.rows }, now)], truncated: grid.truncated, skipped: [] };
    }

    const XLSX = await import('xlsx');
    // `dense` keeps memory low; no formulas are evaluated or kept, only the values the file shows.
    const workbook = XLSX.read(bytes, { type: 'array', dense: true, cellFormula: false, cellHTML: false });
    const sheets: EmploymentSheet[] = [];
    const skipped: string[] = [];
    let truncated = false;
    const many = workbook.SheetNames.length > 1;
    for (const sheetName of workbook.SheetNames) {
      const ws = workbook.Sheets[sheetName];
      if (!ws) continue;
      // raw: false → each value as formatted in the file (dates, currency, percentages look the same as in Excel).
      const grid = normalizeGrid(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '', blankrows: false }));
      if (!grid.ok) {
        skipped.push(sheetName);
        continue;
      }
      truncated ||= grid.truncated;
      sheets.push(createSheet({ name: many ? `${name} – ${sheetName}` : name, source: file.name, columns: grid.columns, rows: grid.rows }, now));
    }
    if (sheets.length === 0) return { ok: false, error: 'No data found in that workbook.' };
    return { ok: true, sheets, truncated, skipped };
  } catch {
    return { ok: false, error: 'That file could not be read. Import a .csv or Excel (.xlsx) file.' };
  }
}

const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'sheet';

export function exportSheetCSV(sheet: EmploymentSheet): void {
  downloadFile(`${safeFileName(sheet.name)}.csv`, sheetToCSV(sheet), 'text/csv');
}

/** Numbers stay numbers in Excel (no "number stored as text" warnings) unless that would change how they read, e.g. `007`. */
const asCell = (value: string): string | number => {
  if (value.trim() === '' || !/^-?\d+(\.\d+)?$/.test(value)) return value;
  const n = Number(value);
  return Number.isFinite(n) && String(n) === value ? n : value;
};

export async function exportSheetXLSX(sheet: EmploymentSheet): Promise<void> {
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet([sheet.columns, ...sheet.rows.map((r) => r.map(asCell))]);
  ws['!cols'] = sheet.columns.map((c, i) => ({ wch: Math.min(60, Math.max(c.length, ...sheet.rows.slice(0, 200).map((r) => (r[i] ?? '').length), 8) + 2) }));
  const wb = XLSX.utils.book_new();
  // Excel sheet names: max 31 chars, none of : \ / ? * [ ]
  XLSX.utils.book_append_sheet(wb, ws, sheet.name.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31) || 'Sheet1');
  XLSX.writeFile(wb, `${safeFileName(sheet.name)}.xlsx`, { compression: true });
}
