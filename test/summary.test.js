'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../shared/formula');
const S = require('../shared/summary');

// A small sales table on Sheet1: Region, Quarter, Rep, Amount (row 5's amount is a formula).
function sales() {
  const rows = [
    ['Region', 'Quarter', 'Status', 'Amount'],
    ['East', 'Q1', 'Won', '100'],
    ['West', 'Q1', 'Won', '250'],
    ['East', 'Q2', 'Lost', '50'],
    ['east', 'Q2', 'Won', '=D2*2'],
    ['North', 'Q1', 'Won', ''],
  ];
  const cells = {};
  rows.forEach((row, i) => row.forEach((v, j) => { if (v !== '') cells[F.numToCol(j + 1) + (i + 1)] = v; }));
  return { sheets: [{ name: 'Sheet1', cells, styles: { D2: { fmt: '$#,##0' } } }] };
}
const area = { c1: 1, c2: 4, r1: 1 };
const col = (c, header) => ({ col: c, header });
function run(data, spec) {
  const wb = new F.Workbook(data);
  return S.compute(wb, data, { source: 'Sheet1', area, order: 'az', across: null, filter: null, ...spec });
}
const read = (out, a) => new F.Workbook({ sheets: [{ name: 'S', cells: out.cells }] }).getValue(0, a);

test('detects the table around the selection', () => {
  const data = sales();
  assert.deepEqual(S.detectArea(data.sheets[0], { c1: 2, c2: 2, r1: 3, r2: 3 }), { c1: 1, c2: 4, r1: 1 });
  assert.deepEqual(S.detectArea(data.sheets[0], { c1: 1, c2: 2, r1: 1, r2: 4 }), { c1: 1, c2: 2, r1: 1 });
  assert.equal(S.detectArea({ cells: {} }, { c1: 1, c2: 1, r1: 1, r2: 1 }), null);
});

test('totals a column by group, grouping text case-insensitively, with a grand total', () => {
  const out = run(sales(), { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'sum' });
  assert.equal(out.error, undefined);
  assert.equal(read(out, 'A1'), 'Total of Amount by Region');
  assert.equal(read(out, 'A2'), 'Region');
  assert.equal(read(out, 'B2'), 'Total of Amount');
  assert.deepEqual([read(out, 'A3'), read(out, 'B3')], ['East', 350]);
  assert.deepEqual([read(out, 'A4'), read(out, 'B4')], ['North', null]);
  assert.deepEqual([read(out, 'A5'), read(out, 'B5')], ['West', 250]);
  assert.deepEqual([read(out, 'A6'), read(out, 'B6')], ['Grand total', 600]);
  assert.equal(out.styles.B3.fmt, '$#,##0', 'keeps the number format of the source column');
});

test('count, average, smallest and largest', () => {
  const d = sales();
  assert.equal(read(run(d, { rows: col(1, 'Region'), value: null, calc: 'count' }), 'B3'), 3);
  assert.equal(read(run(d, { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'count' }), 'B4'), 0);
  assert.equal(read(run(d, { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'average' }), 'B6'), 150);
  assert.equal(read(run(d, { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'min' }), 'B3'), 50);
  assert.equal(read(run(d, { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'max' }), 'B6'), 250);
});

test('splits into columns with row and column totals', () => {
  const out = run(sales(), { rows: col(1, 'Region'), across: col(2, 'Quarter'), value: col(4, 'Amount'), calc: 'sum' });
  assert.deepEqual(['B2', 'C2', 'D2'].map((a) => read(out, a)), ['Q1', 'Q2', 'Total']);
  assert.deepEqual(['A3', 'B3', 'C3', 'D3'].map((a) => read(out, a)), ['East', 100, 250, 350]);
  assert.deepEqual(['A6', 'B6', 'C6', 'D6'].map((a) => read(out, a)), ['Grand total', 350, 250, 600]);
});

test('filters to one value and orders biggest first', () => {
  const out = run(sales(), { rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'sum', filter: { ...col(3, 'Status'), value: 'Won' }, order: 'big' });
  assert.equal(read(out, 'A1'), 'Total of Amount by Region, only where Status is Won');
  assert.deepEqual([read(out, 'A3'), read(out, 'B3')], ['East', 300]);
  assert.deepEqual([read(out, 'A4'), read(out, 'B4')], ['West', 250]);
  assert.deepEqual([read(out, 'A5'), read(out, 'B5')], ['North', null], 'a group with nothing to add up goes last');
  assert.equal(read(out, 'B6'), 550);
});

test('finds columns by header after they move, and says when one is gone', () => {
  const d = sales();
  const spec = { source: 'Sheet1', area, rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'sum', order: 'az' };
  // swap Region and Quarter
  const c = d.sheets[0].cells;
  for (let r = 1; r <= 6; r++) { const a = c['A' + r], b = c['B' + r]; if (b === undefined) delete c['A' + r]; else c['A' + r] = b; if (a === undefined) delete c['B' + r]; else c['B' + r] = a; }
  const out = S.compute(new F.Workbook(d), d, spec);
  assert.deepEqual([read(out, 'A3'), read(out, 'B3')], ['East', 350]);
  c.D1 = 'Revenue';
  assert.match(S.compute(new F.Workbook(d), d, spec).error, /Amount/);
});

test('labels that look like numbers or formulas stay as text', () => {
  const d = { sheets: [{ name: 'Sheet1', cells: { A1: 'Code', B1: 'N', A2: '="007"', B2: '1', A3: '="=x"', B3: '2', A4: '="TRUE"', B4: '3' } }] };
  const out = S.compute(new F.Workbook(d), d, { source: 'Sheet1', area: { c1: 1, c2: 2, r1: 1 }, rows: col(1, 'Code'), value: col(2, 'N'), calc: 'sum' });
  assert.deepEqual(['A3', 'A4', 'A5'].map((a) => read(out, a)).sort(), ['007', '=x', 'TRUE'].sort());
});

test('refreshAll updates summaries when the source changes and follows a renamed source', () => {
  const d = sales();
  d.sheets.push({ name: 'Summary', cells: {}, styles: {}, summary: { source: 'Sheet1', area, rows: col(1, 'Region'), value: col(4, 'Amount'), calc: 'sum', order: 'az' } });
  assert.equal(S.refreshAll(d, new F.Workbook(d)), true);
  assert.equal(S.refreshAll(d, new F.Workbook(d)), false, 'nothing changed the second time');
  d.sheets[0].cells.A7 = 'South'; d.sheets[0].cells.D7 = '40';
  assert.equal(S.refreshAll(d, new F.Workbook(d)), true);
  assert.equal(new F.Workbook(d).getValue(1, 'B7'), 640);
  d.sheets[0].name = 'Deals'; S.renameSource(d, 'Sheet1', 'Deals');
  assert.equal(d.sheets[1].summary.source, 'Deals');
  assert.equal(S.refreshAll(d, new F.Workbook(d)), false);
  d.sheets.splice(0, 1);
  S.refreshAll(d, new F.Workbook(d));
  assert.match(d.sheets[0].summaryError, /gone/);
  assert.equal(d.sheets[0].cells.A1 !== undefined, true, 'keeps its last cells');
});

test('caps the size to what a sheet shows', () => {
  const cells = { A1: 'K', B1: 'V' };
  for (let i = 0; i < 30; i++) { cells['A' + (i + 2)] = 'k' + i; cells['B' + (i + 2)] = '1'; }
  const d = { sheets: [{ name: 'Sheet1', cells }] };
  const out = S.compute(new F.Workbook(d), d, { source: 'Sheet1', area: { c1: 1, c2: 2, r1: 1 }, rows: col(1, 'K'), value: col(2, 'V'), calc: 'sum' }, { rows: 13, cols: 40 });
  assert.equal(out.rows, 10);
  assert.match(out.note, /first 10 of 30/);
  assert.equal(read(out, 'B13'), 30, 'the grand total still counts every row');
});
