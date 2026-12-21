'use strict';
// Deck: how slides draw (safe colors, shapes, charts) and what a .pptx export keeps.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const JSZip = require('jszip');
const { deckToPptx } = require('../server/convert/pptx');

function node(tag, attrs) {
  const n = { tag, attrs: { ...(attrs || {}) }, kids: [], style: {}, textContent: '', classList: { add() {} } };
  if (attrs && attrs.style) Object.assign(n.style, attrs.style);
  n.append = (...k) => { for (const x of k.flat(Infinity)) if (x !== null && x !== undefined && x !== false) n.kids.push(typeof x === 'object' ? x : String(x)); return n; };
  n.setAttribute = (k, v) => { n.attrs[k] = v; };
  n.addEventListener = () => {};
  return n;
}
function loadDeck() {
  const Nexa = {
    h: (tag, attrs, ...kids) => node(tag, attrs).append(...kids), $: () => null, $$: () => [], clear: (x) => x, toast() {}, menu() {}, readAsDataURL() {}, pickFile() {}, uid: (p) => p + Math.random().toString(36).slice(2, 8),
    icon: (name) => node('svg', { 'data-icon': name }), ICONS: { deck: 'M0 0', sparkle: 'M1 1' }, Router: { add() {} },
  };
  const ctx = { window: { NexaThemes: require('../shared/themes') }, document: { createElementNS: (ns, tag) => node(tag) }, Nexa, console };
  ctx.window.Nexa = Nexa;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/deck.js'), 'utf8'), ctx);
  return Nexa;
}
const walk = (n, out = []) => { if (n && typeof n === 'object') { out.push(n); n.kids.forEach((k) => walk(k, out)); } return out; };

test('slides draw gradients, new shapes, icons and charts, and refuse anything but colors in styles', () => {
  const Nexa = loadDeck();
  const ok = Nexa.renderSlide({ bg: 'linear-gradient(135deg, #112233, #445566)', elements: [
    { id: 'a', type: 'shape', x: 0, y: 0, w: 100, h: 100, style: { shape: 'star', fill: '#ff0000', fill2: '#0000ff', angle: 90, opacity: 0.5 } },
    { id: 'b', type: 'icon', name: 'deck', x: 0, y: 0, w: 60, h: 60 },
    { id: 'c', type: 'chart', x: 0, y: 0, w: 400, h: 300, chart: { kind: 'bar', labels: ['Q1', '<b>Q2</b>'], values: [3, 5] } },
  ] }, 'aurora');
  assert.equal(ok.style.background, 'linear-gradient(135deg, #112233, #445566)');
  const [star, ic, chart] = ok.kids;
  assert.match(star.style.clipPath, /^polygon/);
  assert.equal(star.style.background, 'linear-gradient(90deg, #ff0000, #0000ff)');
  assert.equal(star.style.opacity, '0.5');
  assert.equal(ic.kids[0].attrs['data-icon'], 'deck');
  const texts = walk(chart).filter((n) => n.tag === 'text').map((n) => n.textContent);
  assert.ok(texts.includes('<b>Q2</b>'), 'chart labels go in as plain text');
  assert.equal(walk(chart).filter((n) => n.tag === 'rect').length, 2);

  const bad = Nexa.renderSlide({ bg: 'url(https://example.com/x.png)', elements: [{ id: 'd', type: 'text', x: 0, y: 0, w: 10, h: 10, text: 'Hi', style: { color: 'red;background:url(x)', fill: 'url(x)' } }] }, 'daybreak');
  assert.equal(bad.style.background, '#FFFFFF');
  assert.equal(bad.kids[0].style.color, '#141A33');
  assert.equal(bad.kids[0].style.background, '');
  assert.equal(Nexa.deckOptions.TRANSITIONS.join(), 'none,fade,slide,zoom,flip');
});

test('a .pptx export keeps new shapes, charts and see-through fills', async () => {
  const buf = await deckToPptx({ theme: 'aurora', slides: [{ bg: 'linear-gradient(135deg, #112233, #445566)', elements: [
    { type: 'shape', x: 10, y: 10, w: 100, h: 100, style: { shape: 'star', opacity: 0.5, shadow: true, fill: '#ff0000' } },
    { type: 'shape', x: 10, y: 200, w: 300, h: 20, style: { shape: 'line' } },
    { type: 'chart', x: 400, y: 100, w: 400, h: 300, chart: { kind: 'donut', labels: ['A', 'B'], values: [3, 4] } },
  ] }] });
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('ppt/slides/slide1.xml').async('string');
  assert.match(xml, /prst="star5"/);
  assert.match(xml, /prst="line"/);
  assert.match(xml, /<a:alpha val="50000"\/>/);
  assert.match(xml, /112233/);
  assert.ok(Object.keys(zip.files).some((f) => /ppt\/charts\/chart\d+\.xml$/.test(f)), 'the chart is a real chart');
});

test('a .pptx export keeps icons as pictures in their color', async () => {
  const buf = await deckToPptx({ theme: 'aurora', slides: [{ elements: [
    { type: 'icon', name: 'star', x: 100, y: 100, w: 120, h: 80, style: { color: '#FFC145' } },
    { type: 'icon', name: 'not-a-real-icon', x: 300, y: 100, w: 60, h: 60 },
  ] }] });
  const zip = await JSZip.loadAsync(buf);
  const svgs = Object.keys(zip.files).filter((f) => /ppt\/media\/.*\.svg$/.test(f));
  assert.equal(svgs.length, 2, 'both icons export, an unknown name as the default icon');
  const all = (await Promise.all(svgs.map((f) => zip.file(f).async('string')))).join('');
  assert.match(all, /stroke="#FFC145"/);
  assert.match(all, /stroke="#7C5CFF"/, 'an icon with no color uses the theme accent');
  assert.doesNotMatch(all, /<script/);
});
