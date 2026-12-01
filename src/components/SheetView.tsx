import { useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { matchesSheetRow } from '../lib/sheets';
import { cx } from '../lib/text';
import { LIMITS, type EmploymentSheet } from '../store/types';
import { Icon } from './Icon';

interface SheetViewProps {
  sheet: EmploymentSheet;
  searchRef: RefObject<HTMLInputElement | null>;
  onRename: (name: string) => void;
  onCellChange: (row: number, col: number, value: string) => void;
  onAddRow: () => void;
  onDeleteRow: (row: number) => void;
  onDelete: () => void;
  onExportCSV: () => void;
  onExportXLSX: () => void;
  leading: ReactNode;
  trailing: ReactNode;
}

const toolButton =
  'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-200/70 disabled:opacity-40 disabled:hover:bg-transparent dark:text-slate-300 dark:hover:bg-slate-800';

/** Shows an imported spreadsheet exactly as it came in: its own columns, its own order, every cell editable. */
export function SheetView({ sheet, searchRef, onRename, onCellChange, onAddRow, onDeleteRow, onDelete, onExportCSV, onExportXLSX, leading, trailing }: SheetViewProps) {
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState(false);

  // Keep each row's real index so edits land on the right row while a search filter is active.
  const visible = useMemo(
    () => sheet.rows.map((row, index) => ({ row, index })).filter(({ row }) => matchesSheetRow(row, query)),
    [sheet.rows, query],
  );

  const subtitle = `${sheet.rows.length} row${sheet.rows.length === 1 ? '' : 's'} · ${sheet.columns.length} column${sheet.columns.length === 1 ? '' : 's'}${sheet.source ? ` · from ${sheet.source}` : ''}`;

  return (
    <>
      <header className="sticky left-0 top-0 z-20 -mx-4 bg-slate-50/90 px-4 pb-3 pt-4 backdrop-blur sm:-mx-6 sm:px-6 dark:bg-slate-950/90">
        <div className="flex items-center gap-2">
          {leading}
          <div className="min-w-0 flex-1">
            {renaming ? (
              <input
                autoFocus
                aria-label="Group name"
                defaultValue={sheet.name}
                maxLength={LIMITS.sheetName}
                onBlur={(e) => {
                  onRename(e.target.value);
                  setRenaming(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') setRenaming(false);
                }}
                className="w-full rounded-lg border border-indigo-400 bg-white px-2 py-0.5 text-2xl font-semibold tracking-tight outline-none dark:bg-slate-900"
              />
            ) : (
              <h1 className="group flex items-center gap-2 text-2xl font-semibold tracking-tight">
                <span className="truncate">{sheet.name}</span>
                <button type="button" onClick={() => setRenaming(true)} aria-label="Rename group" className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200">
                  <Icon name="pencil" className="size-4" />
                </button>
              </h1>
            )}
            <p className="truncate text-sm text-slate-500 dark:text-slate-400">{subtitle}</p>
          </div>
          {trailing}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-40 flex-1">
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQuery('');
                  e.currentTarget.blur();
                }
              }}
              aria-label="Search rows"
              placeholder="Search rows (Ctrl+K)"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-500/10 dark:border-slate-800 dark:bg-slate-900"
            />
          </div>
          <button type="button" onClick={onExportCSV} className={toolButton}>
            <Icon name="download" className="size-4" /> CSV
          </button>
          <button type="button" onClick={onExportXLSX} className={toolButton}>
            <Icon name="download" className="size-4" /> Excel
          </button>
          <button type="button" onClick={onDelete} className={cx(toolButton, 'text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40')}>
            <Icon name="trash" className="size-4" /> Delete group
          </button>
        </div>
      </header>

      <div className="space-y-3">
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <table className="min-w-full border-collapse text-sm" aria-label={sheet.name}>
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950/60">
                <th scope="col" className="w-10 px-2 py-2 text-right text-xs font-medium text-slate-400">
                  <span className="sr-only">Row</span>#
                </th>
                {sheet.columns.map((column, c) => (
                  <th key={c} scope="col" className="whitespace-nowrap px-2 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    {column}
                  </th>
                ))}
                <th scope="col" className="w-10">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visible.map(({ row, index }) => (
                <tr key={index} data-testid="sheet-row" className="group align-top">
                  <td className="px-2 py-1.5 text-right text-xs tabular-nums text-slate-400">{index + 1}</td>
                  {row.map((value, c) => (
                    <td key={c} className="min-w-36 max-w-96 p-0.5">
                      <Cell value={value} label={`${sheet.columns[c] ?? `Column ${c + 1}`}, row ${index + 1}`} onCommit={(next) => onCellChange(index, c, next)} />
                    </td>
                  ))}
                  <td className="px-1 py-1">
                    <button
                      type="button"
                      onClick={() => onDeleteRow(index)}
                      aria-label={`Delete row ${index + 1}`}
                      className="rounded p-1.5 text-slate-400 opacity-0 hover:text-red-600 focus-visible:opacity-100 group-hover:opacity-100 max-sm:opacity-100"
                    >
                      <Icon name="trash" className="size-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length === 0 && (
            <p className="px-4 py-10 text-center text-sm text-slate-500 dark:text-slate-400">{query ? 'No matching rows. Try fewer words, or clear the search.' : 'No rows yet. Add one below.'}</p>
          )}
        </div>

        <button
          type="button"
          onClick={onAddRow}
          disabled={sheet.rows.length >= LIMITS.sheetRows}
          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
        >
          <Icon name="plus" className="size-4" /> Add row
        </button>
        <p className="text-xs text-slate-400">Click a cell to edit it. Enter saves, Shift+Enter adds a new line, Esc cancels. Exports keep these exact columns.</p>
      </div>
    </>
  );
}

/**
 * Uncontrolled so typing doesn't create an undo step per keystroke; the edit is committed once, on blur or Enter.
 * The `key` includes the value, so an undo or another tab's change re-renders the cell with the new text.
 */
function Cell({ value, label, onCommit }: { value: string; label: string; onCommit: (value: string) => void }) {
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.currentTarget.value = value;
      e.currentTarget.blur();
    }
  };
  return (
    <textarea
      key={value}
      defaultValue={value}
      aria-label={label}
      rows={1}
      maxLength={LIMITS.sheetCell}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        if (e.target.value !== value) onCommit(e.target.value);
      }}
      className="block max-h-40 w-full resize-none rounded-md border border-transparent bg-transparent px-1.5 py-1 outline-none [field-sizing:content] hover:border-slate-200 focus:border-indigo-400 focus:bg-white focus:ring-2 focus:ring-indigo-500/15 dark:hover:border-slate-700 dark:focus:bg-slate-950"
    />
  );
}
