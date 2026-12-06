/** A small CSV reader and writer. No dependency. */

/** Reads CSV text: quoted fields, "" for a quote, commas (or ; or tab) inside quotes, CRLF or LF, a leading BOM. Returns rows of strings. */
export function parseCsv(input: string, delimiter?: string): { rows: string[][]; delimiter: string } {
  let text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const d = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  let any = false; // a row has started (so a trailing newline does not add an empty row)
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
      continue;
    }
    if (ch === '"' && field === '') { q = true; any = true; }
    else if (ch === d) { row.push(field); field = ''; any = true; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
      row = []; field = ''; any = false;
    } else { field += ch; any = true; }
  }
  if (any || field !== '' || row.length) { row.push(field); rows.push(row); }
  return { rows: rows.filter((r) => r.some((c) => c.trim() !== '')), delimiter: d };
}

/** The delimiter that appears most in the first line outside quotes: comma, semicolon or tab. */
export function detectDelimiter(text: string): string {
  const first = text.slice(0, 2000).split(/\r?\n/)[0] ?? '';
  let best = ',', n = 0;
  for (const d of [',', ';', '\t']) {
    let q = false, c = 0;
    for (const ch of first) { if (ch === '"') q = !q; else if (ch === d && !q) c++; }
    if (c > n) { n = c; best = d; }
  }
  return best;
}

/**
 * A spreadsheet runs a cell that starts with = + - @ as a formula. Text from the database (a name, a note) could be crafted to do harm, so such
 * text gets a ' in front. Numbers are written as numbers and are not touched.
 */
export function safeCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  let s = v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** UTF-8 with a byte order mark, so Excel reads names with accents correctly. Lines end with CRLF. */
export function toCsv(headers: string[], rows: unknown[][]): string {
  return '﻿' + [headers, ...rows].map((r) => r.map(safeCell).join(',')).join('\r\n') + '\r\n';
}
