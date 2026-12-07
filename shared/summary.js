/*
 * Astute Nexa Grid summary tables.
 * Original implementation (no third-party code). Runs in the browser and in Node.
 *
 * A summary sheet carries a `summary` spec and its cells are written from the source sheet:
 *   { source: 'Sheet1', area: { c1, c2, r1 },          // table columns and its header row (rows below grow with the data)
 *     rows: { col, header },                          // group rows by this column
 *     across: { col, header } | null,                 // optional: split into columns by this one
 *     value: { col, header } | null,                  // the column to calculate (none = count rows)
 *     calc: 'sum' | 'count' | 'average' | 'min' | 'max',
 *     filter: { col, header, value } | null,          // optional: only rows where this column shows this value
 *     order: 'az' | 'big' }
 * Columns are found by their header text first, so moving a column doesn't break a summary.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./formula'));
  else root.NexaSummary = factory(root.NexaFormula);
})(typeof self !== 'undefined' ? self : this, function (F) {
  'use strict';

  const CALCS = [['sum', 'Total'], ['count', 'Count'], ['average', 'Average'], ['min', 'Smallest'], ['max', 'Largest']];
  const CALC_LABEL = Object.fromEntries(CALCS);
  const BLANK = '(blank)';
  const HEAD_STYLE = { b: 1, bg: '#EDE9FF' };

  const A = (c, r) => F.numToCol(c) + r;
  const rowOf = (a) => +a.match(/\d+/)[0];
  const colOf = (a) => F.colToNum(a.match(/^[A-Z]+/)[0]);
  const clean = (v) => String(v === null || v === undefined ? '' : v).trim().toLowerCase();

  // The value a cell shows, formula results included; errors count as empty.
  function val(wb, si, a) {
    const v = wb.getValue(si, a);
    if (v === null || v === undefined || v === '' || F.isErr(v)) return null;
    return Array.isArray(v) ? null : v;
  }

  // The table to summarize, from a selection. A single cell or a whole column picks the block of
  // filled columns around it, starting at its first filled row (the header row).
  function detectArea(sheet, sel) {
    const keys = Object.keys(sheet.cells || {}).filter((a) => /^[A-Z]+\d+$/.test(a) && sheet.cells[a] !== '');
    if (!keys.length) return null;
    const multiCol = sel && sel.c2 > sel.c1;
    const multiRow = sel && sel.r2 > sel.r1 && !(sel.r1 === 1 && sel.r2 >= 150);
    if (multiCol && multiRow) return { c1: sel.c1, c2: sel.c2, r1: sel.r1 };
    const filledCols = new Set(keys.map(colOf));
    let c1, c2;
    if (multiCol) { c1 = sel.c1; c2 = sel.c2; } else {
      const start = sel && filledCols.has(sel.c1) ? sel.c1 : Math.min(...filledCols);
      c1 = start; c2 = start;
      while (filledCols.has(c1 - 1)) c1--;
      while (filledCols.has(c2 + 1)) c2++;
    }
    const inCols = keys.filter((a) => { const c = colOf(a); return c >= c1 && c <= c2; });
    if (!inCols.length) return null;
    return { c1, c2, r1: Math.min(...inCols.map(rowOf)) };
  }

  // The columns of a table: [{ col, header }]. A column with no header is called by its letter.
  function columns(wb, si, area) {
    const out = [];
    for (let c = area.c1; c <= area.c2; c++) {
      const v = val(wb, si, A(c, area.r1));
      out.push({ col: c, header: v === null ? `Column ${F.numToCol(c)}` : String(v) });
    }
    return out;
  }

  function lastRow(sheet, area) {
    let last = area.r1;
    for (const a of Object.keys(sheet.cells || {})) {
      if (!/^[A-Z]+\d+$/.test(a)) continue;
      const c = colOf(a);
      if (c >= area.c1 && c <= area.c2 && sheet.cells[a] !== '') last = Math.max(last, rowOf(a));
    }
    return last;
  }

  // Does this column hold mostly numbers? Used to pick sensible defaults.
  function isNumeric(wb, si, area, col, sheet) {
    const end = Math.min(lastRow(sheet, area), area.r1 + 60);
    let n = 0, num = 0;
    for (let r = area.r1 + 1; r <= end; r++) { const v = val(wb, si, A(col, r)); if (v === null) continue; n++; if (typeof v === 'number') num++; }
    return n > 0 && num / n >= 0.6;
  }

  // The distinct values a column shows (for the filter picker), A to Z.
  function distinct(wb, si, area, col, sheet, max = 200) {
    const seen = new Map();
    for (let r = area.r1 + 1, end = lastRow(sheet, area); r <= end && seen.size < max; r++) {
      const v = val(wb, si, A(col, r));
      const k = v === null ? BLANK : String(v);
      if (!seen.has(k)) seen.set(k, v);
    }
    return [...seen.entries()].sort((x, y) => cmp(x[1], y[1])).map(([k]) => k);
  }

  function cmp(a, b) {
    if (a === null) return b === null ? 0 : 1;
    if (b === null) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (typeof a === 'number') return -1;
    if (typeof b === 'number') return 1;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  }

  // Find a column of the spec inside the table: by header first, then by its old position.
  function resolve(cols, ref) {
    if (!ref) return null;
    const byHead = cols.filter((c) => clean(c.header) === clean(ref.header));
    if (byHead.length === 1) return byHead[0];
    if (byHead.length > 1) return byHead.find((c) => c.col === ref.col) || byHead[0];
    return cols.find((c) => c.col === ref.col && /^Column [A-Z]+$/.test(c.header) && /^Column [A-Z]+$/.test(ref.header)) || null;
  }

  // Store a value as a raw cell so it reads back exactly the same.
  function raw(v) {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'number') return String(Number(v.toPrecision(15)));
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    const s = String(v);
    const back = F.parseLiteral(s);
    if (back === s && !s.startsWith('=')) return s;
    return '="' + s.replace(/"/g, '""') + '"';
  }

  function describe(spec) {
    const what = spec.calc === 'count' ? (spec.value ? `Count of ${spec.value.header}` : 'Number of rows') : `${CALC_LABEL[spec.calc] || 'Total'} of ${spec.value ? spec.value.header : '?'}`;
    let t = `${what} by ${spec.rows ? spec.rows.header : '?'}`;
    if (spec.across) t += ` and ${spec.across.header}`;
    if (spec.filter) t += `, only where ${spec.filter.header} is ${spec.filter.value}`;
    return t;
  }

  const acc = () => ({ sum: 0, n: 0, count: 0, min: Infinity, max: -Infinity });
  function add(o, v, counted) {
    if (counted) o.count++;
    if (typeof v === 'number') { o.sum += v; o.n++; if (v < o.min) o.min = v; if (v > o.max) o.max = v; }
  }
  function result(o, calc) {
    if (!o) return calc === 'count' ? 0 : null;
    if (calc === 'count') return o.count;
    if (!o.n) return null;
    if (calc === 'sum') return o.sum;
    if (calc === 'average') return o.sum / o.n;
    if (calc === 'min') return o.min;
    return o.max;
  }

  /*
   * Build the summary's cells. `data` is the workbook content ({ sheets }), `wb` a NexaFormula.Workbook of it.
   * Returns { cells, styles, colWidths, note } or { error } when the source can't be read.
   */
  function compute(wb, data, spec, limits = {}) {
    const maxRows = limits.rows || 200, maxCols = limits.cols || 40;
    const si = data.sheets.findIndex((s) => s.name.toLowerCase() === String(spec.source || '').toLowerCase());
    if (si < 0 || data.sheets[si].summary) return { error: `The sheet “${spec.source}” this summary reads from is gone.` };
    const sheet = data.sheets[si];
    const area = spec.area;
    if (!area || !(area.c2 >= area.c1)) return { error: 'This summary has no table to read.' };
    const cols = columns(wb, si, area);
    const rowsCol = resolve(cols, spec.rows);
    if (!rowsCol) return { error: `The column “${spec.rows ? spec.rows.header : ''}” is gone from ${spec.source}.` };
    const acrossCol = spec.across ? resolve(cols, spec.across) : null;
    if (spec.across && !acrossCol) return { error: `The column “${spec.across.header}” is gone from ${spec.source}.` };
    const valueCol = spec.value ? resolve(cols, spec.value) : null;
    if (spec.value && !valueCol) return { error: `The column “${spec.value.header}” is gone from ${spec.source}.` };
    if (!valueCol && spec.calc !== 'count') return { error: 'Pick a column to calculate.' };
    const filterCol = spec.filter ? resolve(cols, spec.filter) : null;
    if (spec.filter && !filterCol) return { error: `The column “${spec.filter.header}” is gone from ${spec.source}.` };

    const groups = new Map(), across = new Map();
    const cell = new Map(), rowTot = new Map(), colTot = new Map(), grand = acc();
    const keyOf = (v) => (v === null ? '\u0000blank' : typeof v + ':' + (typeof v === 'string' ? v.trim().toLowerCase() : v));
    const end = lastRow(sheet, area);
    for (let r = area.r1 + 1; r <= end; r++) {
      let empty = true;
      for (let c = area.c1; c <= area.c2; c++) if (val(wb, si, A(c, r)) !== null) { empty = false; break; }
      if (empty) continue;
      if (filterCol) {
        const fv = val(wb, si, A(filterCol.col, r));
        if ((fv === null ? BLANK : String(fv)) !== String(spec.filter.value)) continue;
      }
      const g = val(wb, si, A(rowsCol.col, r));
      const gk = keyOf(g);
      if (!groups.has(gk)) groups.set(gk, g);
      let ak = '';
      if (acrossCol) { const x = val(wb, si, A(acrossCol.col, r)); ak = keyOf(x); if (!across.has(ak)) across.set(ak, x); }
      const v = valueCol ? val(wb, si, A(valueCol.col, r)) : null;
      const counted = valueCol ? v !== null : true;
      const ck = gk + '\u0001' + ak;
      for (const [m, k] of [[cell, ck], [rowTot, gk], [colTot, ak]]) { if (!m.has(k)) m.set(k, acc()); add(m.get(k), v, counted); }
      add(grand, v, counted);
    }

    const calc = spec.calc || 'sum';
    let gKeys = [...groups.keys()];
    if (spec.order === 'big') gKeys.sort((x, y) => { const a = result(rowTot.get(x), calc), b = result(rowTot.get(y), calc); return (b === null ? -Infinity : b) - (a === null ? -Infinity : a) || cmp(groups.get(x), groups.get(y)); });
    else gKeys.sort((x, y) => cmp(groups.get(x), groups.get(y)));
    let aKeys = acrossCol ? [...across.keys()].sort((x, y) => cmp(across.get(x), across.get(y))) : [];

    const notes = [];
    const roomRows = maxRows - 3; // title, header and total rows
    if (gKeys.length > roomRows) { notes.push(`Showing the first ${roomRows} of ${gKeys.length} groups.`); gKeys = gKeys.slice(0, roomRows); }
    const roomCols = maxCols - 2; // labels and total columns
    if (aKeys.length > roomCols) { notes.push(`Showing the first ${roomCols} of ${aKeys.length} columns.`); aKeys = aKeys.slice(0, roomCols); }

    const cells = {}, styles = {};
    const put = (a, v, st) => { const x = raw(v); if (x !== undefined) cells[a] = x; if (st) styles[a] = { ...st }; };
    const srcStyle = (col) => { for (let r = area.r1 + 1; r <= Math.min(end, area.r1 + 20); r++) { const s = sheet.styles && sheet.styles[A(col, r)]; if (s && s.fmt) return s.fmt; } return undefined; };
    const labelFmt = srcStyle(rowsCol.col), acrossFmt = acrossCol ? srcStyle(acrossCol.col) : undefined;
    const valueFmt = calc !== 'count' && valueCol ? srcStyle(valueCol.col) : undefined;
    const label = (v) => (v === null ? BLANK : v);
    const numSt = (extra) => (valueFmt || extra ? { ...(valueFmt ? { fmt: valueFmt } : {}), ...(extra || {}) } : null);

    put('A1', describe(spec), { b: 1, size: 14 });
    put('A2', rowsCol.header, HEAD_STYLE);
    const totalCol = acrossCol ? aKeys.length + 2 : 2;
    if (acrossCol) {
      aKeys.forEach((k, i) => put(A(i + 2, 2), label(across.get(k)), acrossFmt && across.get(k) !== null ? { ...HEAD_STYLE, fmt: acrossFmt, align: 'right' } : { ...HEAD_STYLE, align: 'right' }));
      put(A(totalCol, 2), 'Total', { ...HEAD_STYLE, align: 'right' });
    } else put('B2', calc === 'count' && !valueCol ? 'Rows' : `${CALC_LABEL[calc]} of ${valueCol ? valueCol.header : ''}`, { ...HEAD_STYLE, align: 'right' });

    gKeys.forEach((gk, i) => {
      const r = i + 3;
      const g = groups.get(gk);
      put(A(1, r), label(g), labelFmt && g !== null ? { fmt: labelFmt } : null);
      if (acrossCol) aKeys.forEach((ak, j) => put(A(j + 2, r), result(cell.get(gk + '\u0001' + ak), calc), numSt()));
      put(A(totalCol, r), result(rowTot.get(gk), calc), numSt(acrossCol ? { b: 1 } : null));
    });
    const tr = gKeys.length + 3;
    put(A(1, tr), 'Grand total', { b: 1 });
    if (acrossCol) aKeys.forEach((ak, j) => put(A(j + 2, tr), result(colTot.get(ak), calc), numSt({ b: 1 })));
    put(A(totalCol, tr), result(grand, calc), numSt({ b: 1 }));

    let longest = 10;
    for (const g of gKeys) longest = Math.max(longest, String(label(groups.get(g))).length);
    const colWidths = { A: Math.min(280, Math.max(120, longest * 8 + 24)) };
    if (!acrossCol) colWidths.B = 150;
    return { cells, styles, colWidths, note: notes.join(' '), rows: gKeys.length };
  }

  // Rewrite every summary sheet from its source. Returns true if any cell changed.
  // A sheet whose source can't be read keeps its last cells and gets `summaryError`.
  function refreshAll(data, wb, limits) {
    let any = false;
    for (const s of data.sheets) {
      if (!s.summary) continue;
      const out = compute(wb, data, s.summary, limits);
      if (out.error) { s.summaryError = out.error; continue; }
      delete s.summaryError;
      s.summaryNote = out.note || undefined;
      if (JSON.stringify(s.cells) !== JSON.stringify(out.cells) || JSON.stringify(s.styles || {}) !== JSON.stringify(out.styles)) {
        s.cells = out.cells; s.styles = out.styles; any = true;
      }
    }
    return any;
  }

  // Keep summaries pointing at a sheet after it's renamed.
  function renameSource(data, from, to) {
    for (const s of data.sheets) if (s.summary && String(s.summary.source).toLowerCase() === String(from).toLowerCase()) s.summary.source = to;
  }

  return { CALCS, describe, detectArea, columns, isNumeric, distinct, compute, refreshAll, renameSource, BLANK };
});
