'use client';
import { xlsxBlob } from '@/lib/xlsx';

export type Cell = string | number | null | undefined;
const save = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  URL.revokeObjectURL(url);
};
const plain = (v: Cell) => (v === null || v === undefined ? '' : String(v));

/** CSV, Excel and print (Save as PDF from the print dialog) for any table of rows. */
export function ExportBar({ name, header, rows, disabled }: { name: string; header: string[]; rows: Cell[][]; disabled?: boolean }) {
  const csv = () => {
    // A leading quote stops spreadsheet programs from running cell text as a formula.
    const q = (v: Cell) => `"${plain(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
    save(new Blob(['﻿' + [header, ...rows].map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv' }), `${name}.csv`);
  };
  const excel = () => save(xlsxBlob(name, header, rows.map((r) => r.map((v) => (typeof v === 'number' ? v : plain(v))))), `${name}.xlsx`);
  const b = 'btn-quiet';
  return (
    <span className="flex flex-wrap gap-2 print:hidden">
      <button type="button" className={b} disabled={disabled} onClick={excel}>Excel</button>
      <button type="button" className={b} disabled={disabled} onClick={csv}>CSV</button>
      <button type="button" className={b} disabled={disabled} onClick={() => window.print()}>PDF / Print</button>
    </span>
  );
}
