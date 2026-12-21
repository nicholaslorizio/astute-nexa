'use strict';
// Decks for AI assistants: what read_file shows of a deck, and the suggested-edit operations that change one.
// An assistant sees every element (text, shapes, icons, charts, pictures) with its place, size and look, and can
// suggest changes to any of them, add or remove elements, restyle a slide or the whole deck, and build new slides
// element by element. Nothing applies until a person who can edit the deck accepts it (server/mcp.js).
// Every value is checked here: colors are plain hex (or the two-color gradients slides already use), numbers are
// kept in range, and names come from fixed lists, so a suggestion can't load outside pictures or markup.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { THEMES } = require('../shared/themes.js');

const W = 960, H = 540;
const TYPES = ['text', 'shape', 'icon', 'chart'];
const SHAPES = ['rect', 'round', 'ellipse', 'triangle', 'diamond', 'hexagon', 'star', 'arrow', 'chevron', 'bubble', 'line'];
const CHARTS = ['bar', 'line', 'pie', 'donut'];
const ANIMS = ['fade', 'rise', 'zoom', 'wipe', 'pop'];
const TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'flip'];
const FILTERS = ['gray', 'sepia', 'bright', 'muted', 'blur'];
const HEX = /^#[0-9a-f]{3,8}$/i;
const GRAD = /^linear-gradient\((\d{1,3})deg, (#[0-9a-f]{3,8}), (#[0-9a-f]{3,8})\)$/i;

// the icon names the app can draw, read from the browser code so the two lists can't drift apart
const ICON_PATHS = (() => {
  try {
    const src = fs.readFileSync(path.join(__dirname, '../public/js/core.js'), 'utf8');
    const block = src.slice(src.indexOf('const ICONS = {'), src.indexOf('\n};', src.indexOf('const ICONS = {')));
    return Object.fromEntries([...block.matchAll(/^ {2}([a-zA-Z0-9]+): '([^']*)'/gm)].map((m) => [m[1], m[2]]));
  } catch { return {}; }
})();
const ICONS = Object.keys(ICON_PATHS);

const uid = (p) => p + crypto.randomBytes(4).toString('hex');
const num = (v, lo, hi, what) => {
  const n = +v;
  if (!Number.isFinite(n)) throw new Error(`${what} must be a number.`);
  return Math.max(lo, Math.min(hi, Math.round(n * 10) / 10));
};
const pick = (v, list, what) => {
  if (!list.includes(v)) throw new Error(`${what} must be one of: ${list.join(', ')}. "${v}" isn't.`);
  return v;
};
const hex = (v, what) => {
  if (typeof v !== 'string' || !HEX.test(v)) throw new Error(`${what} must be a hex color like #7C5CFF.`);
  return v;
};
const bool = (v) => v === true || v === 'true';

// style keys an assistant may set, with the check for each; anything else is refused by name
const STYLE = {
  size: (v) => num(v, 6, 200, 'size'), bold: bool, italic: bool, underline: bool, bullets: bool, glow: bool, shadow: bool, cover: bool, lock: bool,
  color: (v) => hex(v, 'color'), fill: (v) => hex(v, 'fill'), fill2: (v) => hex(v, 'fill2'), stroke: (v) => hex(v, 'stroke'), outline: (v) => hex(v, 'outline'),
  angle: (v) => num(v, 0, 360, 'angle'), strokeWidth: (v) => num(v, 1, 40, 'strokeWidth'), opacity: (v) => num(v, 0.05, 1, 'opacity'),
  radius: (v) => num(v, 0, 400, 'radius'), spacing: (v) => num(v, -5, 30, 'spacing'),
  align: (v) => pick(v, ['left', 'center', 'right'], 'align'), valign: (v) => pick(v, ['top', 'middle', 'bottom'], 'valign'),
  shape: (v) => pick(v, SHAPES, 'shape'), filter: (v) => pick(v, FILTERS, 'filter'),
  font: (v) => { if (typeof v !== 'string' || !/^[\w .'-]{1,60}$/.test(v)) throw new Error('font must be a font name.'); return v; },
};
function mergeStyle(into, style) {
  if (style === undefined) return into;
  if (!style || typeof style !== 'object' || Array.isArray(style)) throw new Error('style must be an object, like {"fill":"#7C5CFF"}.');
  const out = { ...(into || {}) };
  for (const [k, v] of Object.entries(style)) {
    if (!STYLE[k]) throw new Error(`"${k}" isn't a style a slide element takes. Styles: ${Object.keys(STYLE).join(', ')}.`);
    if (v === null || v === '') delete out[k]; else out[k] = STYLE[k](v);
  }
  return out;
}
function cleanChart(c, before) {
  if (!c || typeof c !== 'object') throw new Error('chart must be {"kind":"bar","labels":[...],"values":[...]}.');
  const prev = before || {};
  const labels = (Array.isArray(c.labels) ? c.labels : prev.labels || []).slice(0, 12).map((x) => String(x == null ? '' : x).slice(0, 40));
  const raw = Array.isArray(c.values) ? c.values : prev.values || [];
  const values = labels.map((_, i) => { const n = +raw[i]; if (raw[i] !== undefined && !Number.isFinite(n)) throw new Error('chart values must be numbers.'); return Number.isFinite(n) ? Math.max(0, n) : 0; });
  if (!labels.length) throw new Error('A chart needs at least one label.');
  return { kind: c.kind === undefined ? prev.kind || 'bar' : pick(c.kind, CHARTS, 'chart kind'), labels, values };
}
const paint = (v, what) => {
  if (typeof v === 'string' && (HEX.test(v) || GRAD.test(v))) return v;
  throw new Error(`${what} must be a hex color, or "linear-gradient(135deg, #112233, #445566)".`);
};

// one element from an assistant's description, or changes to an existing one
function applyElement(e, a, { creating } = {}) {
  if (creating) {
    e.type = pick(a.type, TYPES, 'type');
    e.id = uid('e');
  }
  const box = { x: [-W, 2 * W], y: [-H, 2 * H], w: [4, 2 * W], h: [4, 2 * H], r: [-360, 360] };
  for (const k of Object.keys(box)) if (a[k] !== undefined) e[k] = num(a[k], box[k][0], box[k][1], k);
  if (creating) Object.assign(e, { x: e.x ?? 80, y: e.y ?? 80, w: e.w ?? (e.type === 'icon' ? 96 : 400), h: e.h ?? (e.type === 'icon' ? 96 : e.type === 'chart' ? 280 : 120) });
  if (a.text !== undefined) {
    if (!['text', 'shape'].includes(e.type)) throw new Error(`A ${e.type} has no text.`);
    e.text = String(a.text).slice(0, 5000);
  }
  if (a.icon !== undefined || a.name !== undefined) {
    if (e.type !== 'icon') throw new Error('Only icons take an icon name.');
    const n = String(a.icon ?? a.name);
    if (ICONS.length && !ICONS.includes(n)) throw new Error(`"${n}" isn't an icon Nexa has. Some it has: ${ICONS.slice(0, 40).join(', ')}.`);
    e.name = n;
  }
  if (creating && e.type === 'icon' && !e.name) throw new Error('An icon needs an icon name, like "star".');
  if (a.chart !== undefined) {
    if (e.type !== 'chart') throw new Error('Only charts take chart data.');
    e.chart = cleanChart(a.chart, e.chart);
  }
  if (creating && e.type === 'chart' && !e.chart) throw new Error('A chart needs chart data: {"kind":"bar","labels":[...],"values":[...]}.');
  if (a.animation !== undefined || a.anim !== undefined) {
    const v = a.animation ?? a.anim;
    if (v === null || v === '' || v === 'none') delete e.anim; else e.anim = pick(v, ANIMS, 'animation');
  }
  e.style = mergeStyle(e.style || {}, a.style);
  if (creating && e.type === 'text' && e.text === undefined) e.text = '';
  return e;
}

function describeElement(e) {
  const st = e.style || {};
  const bits = [`[${e.id}] ${e.type}${e.type === 'shape' ? ' ' + (st.shape || 'rect') : ''}`, `at ${Math.round(e.x)},${Math.round(e.y)} size ${Math.round(e.w)}x${Math.round(e.h)}${e.r ? ' rotated ' + e.r : ''}`];
  if (e.type === 'icon') bits.push(`icon ${e.name || 'sparkle'}`);
  if (e.type === 'chart' && e.chart) bits.push(`${e.chart.kind || 'bar'} chart ${(e.chart.labels || []).map((l, i) => `${l}=${(e.chart.values || [])[i] ?? 0}`).join(', ')}`);
  if (e.type === 'image') bits.push(e.brand ? 'picture (brand logo)' : 'picture');
  const look = Object.entries(st).filter(([k]) => k !== 'shape').map(([k, v]) => `${k} ${v}`);
  if (look.length) bits.push('style ' + look.join(', '));
  if (e.anim) bits.push('animation ' + e.anim);
  const line = '  ' + bits.join('; ');
  return e.text !== undefined && e.text !== '' ? `${line}\n    text: ${String(e.text).replace(/\n/g, ' / ')}` : line;
}

function deckText(content) {
  const theme = THEMES[content.theme] ? content.theme : 'aurora';
  const t = THEMES[theme];
  const head = `Theme ${theme} (background ${t.bg}, text ${t.text}, accent ${t.accent}, second accent ${t.accent2}). Slides are ${W}x${H}; x and y are from the top left. Elements later in a slide's list sit on top.`;
  return head + '\n\n' + (content.slides || []).map((s, i) => {
    const extra = [s.bg ? 'background ' + s.bg : null, s.transition ? 'transition ' + s.transition : null].filter(Boolean).join(', ');
    const els = (s.elements || []).map(describeElement);
    return `## Slide ${i + 1}${extra ? ` (${extra})` : ''}\n${els.join('\n') || '  (empty)'}${s.notes ? `\n  notes: ${s.notes}` : ''}`;
  }).join('\n\n');
}

function newSlide(i, { title, body, notes, elements, background, transition }) {
  const els = [];
  if (title) els.push({ id: uid('c'), type: 'text', x: 70, y: 50, w: 820, h: 80, text: String(title), style: { size: 40, bold: true } });
  if (body) els.push({ id: uid('c'), type: 'text', x: 70, y: 150, w: 820, h: 340, text: Array.isArray(body) ? body.map((b) => '• ' + b).join('\n') : String(body), style: { size: 24 } });
  if (elements !== undefined) {
    if (!Array.isArray(elements)) throw new Error('elements must be a list.');
    for (const a of elements.slice(0, 60)) els.push(applyElement({}, a || {}, { creating: true }));
  }
  const s = { id: uid('s'), elements: els };
  if (notes) s.notes = String(notes);
  if (background !== undefined) s.bg = paint(background, 'background');
  if (transition !== undefined) s.transition = pick(transition, TRANSITIONS, 'transition');
  return s;
}

const short = (e) => `${e.type}${e.text ? ' "' + String(e.text).slice(0, 40) + '"' : ''}`;
function applyDeckOps(c, ops, preview) {
  c.slides = Array.isArray(c.slides) ? c.slides : [];
  const slideAt = (n) => { const s = c.slides[(+n || 0) - 1]; if (!s) throw new Error(`There's no slide ${n}.`); s.elements = s.elements || []; return s; };
  const elementAt = (op) => {
    const s = slideAt(op.slide);
    const e = s.elements.find((x) => x.id === op.element_id);
    if (!e) throw new Error(`Slide ${op.slide} has no element "${op.element_id}".`);
    return { s, e };
  };
  for (const op of ops) {
    if (op.op === 'set_text') {
      const { e } = elementAt(op);
      if (!['text', 'shape'].includes(e.type)) throw new Error(`Slide ${op.slide} has no text box "${op.element_id}".`);
      preview.push({ what: `Slide ${op.slide} text`, before: String(e.text || ''), after: String(op.text ?? '') });
      e.text = String(op.text ?? '');
    } else if (op.op === 'set_notes') {
      const s = slideAt(op.slide);
      preview.push({ what: `Slide ${op.slide} notes`, before: String(s.notes || ''), after: String(op.notes ?? '') });
      s.notes = String(op.notes ?? '');
    } else if (op.op === 'add_slide') {
      const after = op.after === undefined ? c.slides.length : Math.max(0, Math.min(c.slides.length, +op.after || 0));
      const s = newSlide(after, op);
      c.slides.splice(after, 0, s);
      preview.push({ what: `New slide after slide ${after}`, before: '', after: [op.title, Array.isArray(op.body) ? op.body.join(' / ') : op.body].filter(Boolean).join(': ') || `${s.elements.length} element${s.elements.length === 1 ? '' : 's'}: ${s.elements.map(short).join(', ')}` });
    } else if (op.op === 'delete_slide') {
      const s = slideAt(op.slide);
      preview.push({ what: `Remove slide ${op.slide}`, before: s.elements.map((e) => e.text || '').filter(Boolean).join(' / ') || `${s.elements.length} elements`, after: '' });
      c.slides.splice(+op.slide - 1, 1);
    } else if (op.op === 'move_slide') {
      const s = slideAt(op.slide);
      const to = Math.max(1, Math.min(c.slides.length, Math.round(+op.to || 0)));
      c.slides.splice(+op.slide - 1, 1); c.slides.splice(to - 1, 0, s);
      preview.push({ what: `Move slide ${op.slide}`, before: `Slide ${op.slide}`, after: `Slide ${to}` });
    } else if (op.op === 'set_slide') {
      const s = slideAt(op.slide);
      const before = [s.bg && 'background ' + s.bg, s.transition && 'transition ' + s.transition].filter(Boolean).join(', ');
      if (op.background !== undefined) { if (op.background === null || op.background === '') delete s.bg; else s.bg = paint(op.background, 'background'); }
      if (op.transition !== undefined) s.transition = pick(op.transition, TRANSITIONS, 'transition');
      preview.push({ what: `Slide ${op.slide} look`, before, after: [s.bg && 'background ' + s.bg, s.transition && 'transition ' + s.transition].filter(Boolean).join(', ') });
    } else if (op.op === 'set_theme') {
      const before = c.theme || 'aurora';
      c.theme = pick(op.theme, Object.keys(THEMES), 'theme');
      preview.push({ what: 'Deck theme', before, after: c.theme });
    } else if (op.op === 'add_element') {
      const s = slideAt(op.slide);
      const e = applyElement({}, op, { creating: true });
      s.elements.push(e);
      preview.push({ what: `Slide ${op.slide}: add ${e.type}`, before: '', after: describeElement(e).trim() });
    } else if (op.op === 'set_element') {
      const { e } = elementAt(op);
      const before = describeElement(e).trim();
      if (op.type !== undefined && op.type !== e.type) throw new Error(`An element can't change type. Remove "${op.element_id}" and add a ${op.type} instead.`);
      applyElement(e, op);
      preview.push({ what: `Slide ${op.slide}: change ${e.type} ${e.id}`, before, after: describeElement(e).trim() });
    } else if (op.op === 'delete_element') {
      const { s, e } = elementAt(op);
      s.elements = s.elements.filter((x) => x !== e);
      preview.push({ what: `Slide ${op.slide}: remove ${e.type}`, before: describeElement(e).trim(), after: '' });
    } else if (op.op === 'arrange') {
      const { s, e } = elementAt(op);
      const to = pick(op.to, ['front', 'back'], 'to');
      s.elements = s.elements.filter((x) => x !== e);
      if (to === 'front') s.elements.push(e); else s.elements.unshift(e);
      preview.push({ what: `Slide ${op.slide}: bring ${e.type} ${e.id} to the ${to}`, before: '', after: to });
    } else {
      throw new Error(`Decks take "set_text", "set_notes", "add_slide", "delete_slide", "move_slide", "set_slide", "set_theme", "add_element", "set_element", "delete_element" or "arrange", not "${op.op}".`);
    }
  }
}

// the deck part of suggest_edit's description
const SUGGEST_HELP = 'Decks (slide numbers from 1, element ids from read_file; slides are 960x540, x and y from the top left): '
  + '{"op":"set_text","slide":2,"element_id":"e1","text":"..."}, {"op":"set_notes","slide":2,"notes":"..."}, '
  + '{"op":"add_slide","after":2,"title":"...","body":["point","point"],"notes":"...","background":"#0B1020","transition":"fade","elements":[element, ...]}, '
  + '{"op":"delete_slide","slide":3}, {"op":"move_slide","slide":5,"to":2}, {"op":"set_slide","slide":2,"background":"#0B1020 or linear-gradient(135deg, #112233, #445566)","transition":"none|fade|slide|zoom|flip"}, '
  + `{"op":"set_theme","theme":"${Object.keys(THEMES).join('|')}"}, {"op":"add_element","slide":2, ...element}, {"op":"set_element","slide":2,"element_id":"e4", ...only what changes}, `
  + '{"op":"delete_element","slide":2,"element_id":"e4"}, {"op":"arrange","slide":2,"element_id":"e4","to":"front|back"}. '
  + 'An element is {"type":"text|shape|icon|chart","x":80,"y":80,"w":400,"h":120,"r":0,"text":"for text and shapes","icon":"star (icons)",'
  + '"chart":{"kind":"bar|line|pie|donut","labels":["Q1","Q2"],"values":[3,5]},"animation":"fade|rise|zoom|wipe|pop|none",'
  + `"style":{"shape":"${SHAPES.join('|')}","fill":"#hex","fill2":"#hex for a gradient","angle":135,"color":"#hex","size":24,"bold":true,"italic":true,"underline":true,"bullets":true,"align":"left|center|right","valign":"top|middle|bottom","font":"name","stroke":"#hex","strokeWidth":2,"opacity":0.8,"radius":16,"shadow":true,"glow":true,"outline":"#hex","spacing":2,"filter":"${FILTERS.join('|')} (pictures)","lock":true}}. `
  + 'A style key set to null clears it. Pictures can be moved, resized, styled or removed, not added.';

module.exports = { deckText, newSlide, applyDeckOps, SUGGEST_HELP, ICONS, ICON_PATHS };
