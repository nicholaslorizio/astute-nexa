/* Deck: presentations with themes, drag and resize, speaker notes and present mode. */
'use strict';
(function () {
  const { h, $, $$, clear, icon, toast, menu, readAsDataURL, pickFile, uid } = Nexa;
  const THEMES = window.NexaThemes.THEMES;
  const W = 960, H = 540;
  const TRANSITIONS = ['none', 'fade', 'slide', 'zoom', 'flip'];
  const ANIMS = ['fade', 'rise', 'zoom', 'wipe', 'pop'];

  // Only plain hex colors and simple two-stop linear gradients reach a style, so a deck can't load outside pictures.
  const HEX = /^#[0-9a-f]{3,8}$/i;
  const GRAD = /^linear-gradient\((\d{1,3})deg, (#[0-9a-f]{3,8}), (#[0-9a-f]{3,8})\)$/i;
  const color = (v, dflt) => (typeof v === 'string' && HEX.test(v) ? v : dflt);
  const paint = (v, dflt) => (typeof v === 'string' && (HEX.test(v) || GRAD.test(v)) ? v : dflt);
  const gradient = (a, b, angle) => `linear-gradient(${Math.max(0, Math.min(360, Math.round(+angle || 0)))}deg, ${a}, ${b})`;
  // shapes past the first three are drawn with a clip path
  const CLIPS = {
    triangle: 'polygon(50% 0, 100% 100%, 0 100%)',
    diamond: 'polygon(50% 0, 100% 50%, 50% 100%, 0 50%)',
    hexagon: 'polygon(25% 0, 75% 0, 100% 50%, 75% 100%, 25% 100%, 0 50%)',
    star: 'polygon(50% 0, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
    arrow: 'polygon(0 30%, 62% 30%, 62% 0, 100% 50%, 62% 100%, 62% 70%, 0 70%)',
    chevron: 'polygon(0 0, 75% 0, 100% 50%, 75% 100%, 0 100%, 25% 50%)',
    bubble: 'polygon(0 0, 100% 0, 100% 78%, 38% 78%, 18% 100%, 22% 78%, 0 78%)',
  };
  const FILTERS = { gray: 'grayscale(1)', sepia: 'sepia(.8)', bright: 'brightness(1.2) saturate(1.15)', muted: 'saturate(.55) brightness(.95)', blur: 'blur(3px)' };
  const SVGNS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs) { const n = document.createElementNS(SVGNS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); return n; }

  /** A chart drawn as SVG: bar, line, pie or donut, from labels and numbers. Labels go in as text, never as markup. */
  function renderChart(c, w, hh, t, st) {
    const kind = ['bar', 'line', 'pie', 'donut'].includes(c && c.kind) ? c.kind : 'bar';
    const labels = (Array.isArray(c && c.labels) ? c.labels : []).slice(0, 12).map((x) => String(x == null ? '' : x).slice(0, 40));
    const values = labels.map((_, i) => Math.max(0, +((c.values || [])[i]) || 0));
    const palette = [color(st.color, t.accent), t.accent2 || t.accent, t.muted || '#999', t.text];
    const s = svgEl('svg', { viewBox: `0 0 ${w} ${hh}`, width: '100%', height: '100%' });
    const txt = (x, y, str, attrs = {}) => { const n = svgEl('text', { x, y, fill: t.text, 'font-size': 13, 'text-anchor': 'middle', ...attrs }); n.textContent = str; s.append(n); };
    if (!labels.length) return s;
    if (kind === 'pie' || kind === 'donut') {
      const total = values.reduce((a, b) => a + b, 0) || 1;
      const r = Math.min(w, hh) / 2 - 24, cx = Math.min(w, hh) / 2, cy = hh / 2;
      let a0 = -Math.PI / 2;
      values.forEach((v, i) => {
        const a1 = a0 + (v / total) * Math.PI * 2;
        const big = a1 - a0 > Math.PI ? 1 : 0;
        const p = v >= total ? `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`
          : `M${cx},${cy}L${cx + r * Math.cos(a0)},${cy + r * Math.sin(a0)}A${r},${r} 0 ${big} 1 ${cx + r * Math.cos(a1)},${cy + r * Math.sin(a1)}Z`;
        s.append(svgEl('path', { d: p, fill: palette[i % palette.length], opacity: 1 - Math.floor(i / palette.length) * 0.3, stroke: t.bg, 'stroke-width': 2 }));
        a0 = a1;
      });
      if (kind === 'donut') s.append(svgEl('circle', { cx, cy, r: r * 0.55, fill: t.bg }));
      labels.forEach((l, i) => {
        const y = 24 + i * 22;
        s.append(svgEl('rect', { x: cx * 2 + 8, y: y - 11, width: 12, height: 12, rx: 3, fill: palette[i % palette.length], opacity: 1 - Math.floor(i / palette.length) * 0.3 }));
        txt(cx * 2 + 26, y, `${l} (${Math.round((values[i] / total) * 100)}%)`, { 'text-anchor': 'start' });
      });
      return s;
    }
    const max = Math.max(...values, 1), left = 12, bottom = hh - 28, top = 20, span = w - left * 2;
    s.append(svgEl('line', { x1: left, y1: bottom, x2: w - left, y2: bottom, stroke: t.muted || t.text, 'stroke-width': 1, opacity: 0.6 }));
    const step = span / labels.length;
    const pts = values.map((v, i) => [left + step * i + step / 2, bottom - ((bottom - top) * v) / max]);
    if (kind === 'bar') pts.forEach(([x, y], i) => s.append(svgEl('rect', { x: x - step * 0.32, y, width: step * 0.64, height: Math.max(0, bottom - y), rx: 4, fill: palette[0] })));
    else {
      s.append(svgEl('polyline', { points: pts.map((p) => p.join(',')).join(' '), fill: 'none', stroke: palette[0], 'stroke-width': 4, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      pts.forEach(([x, y]) => s.append(svgEl('circle', { cx: x, cy: y, r: 5, fill: palette[0] })));
    }
    pts.forEach(([x, y], i) => { txt(x, hh - 8, labels[i]); txt(x, Math.max(14, y - 6), String(values[i]), { 'font-size': 12, opacity: 0.8 }); });
    return s;
  }

  function renderSlide(slide, theme, { edit, sel, onSelect } = {}) {
    const t = THEMES[theme] || THEMES.aurora;
    const el = h('div', { class: 'slide' + (edit ? ' edit-mode' : ''), style: { background: paint(slide.bg, t.bg), color: t.text, fontFamily: t.font } });
    for (const e of slide.elements) {
      const st = e.style || {};
      const shape = e.type === 'shape' ? (st.shape || 'rect') : '';
      const node = h('div', { class: 'el ' + e.type + (shape ? ' ' + shape : '') + (st.bullets ? ' bullets' : '') + (sel === e.id ? ' selected' : '') + (st.lock ? ' locked' : ''), 'data-id': e.id,
        style: { left: e.x + 'px', top: e.y + 'px', width: e.w + 'px', height: e.h + 'px', transform: e.r ? `rotate(${e.r}deg)` : '' } });
      const fill = st.fill && st.fill2 && HEX.test(st.fill) && HEX.test(st.fill2) ? gradient(st.fill, st.fill2, st.angle) : color(st.fill, '');
      if (e.type === 'text') {
        Object.assign(node.style, { fontSize: (st.size || 24) + 'px', fontWeight: st.bold ? '700' : '400', fontStyle: st.italic ? 'italic' : '', textDecoration: st.underline ? 'underline' : '', color: color(st.color, t.text), textAlign: st.align || 'left', background: fill, fontFamily: st.font === 'mono' ? 'var(--mono)' : (window.NexaFonts && window.NexaFonts.byName(st.font) ? window.NexaFonts.byName(st.font).css : '') });
        if (st.spacing) node.style.letterSpacing = Math.max(-5, Math.min(30, +st.spacing || 0)) / 100 + 'em';
        if (st.outline && HEX.test(st.outline)) node.style.webkitTextStroke = `1.5px ${st.outline}`;
        if (st.glow) node.style.textShadow = `0 2px 18px ${color(st.color, t.accent)}`;
        if (fill) node.style.padding = '8px 12px';
        if (st.bullets) (e.text || '').split('\n').forEach((line) => node.append(h('div', { class: 'li' }, line || '​')));
        else node.textContent = e.text || '';
      } else if (e.type === 'shape') {
        Object.assign(node.style, { background: fill || t.accent, border: st.stroke && HEX.test(st.stroke) ? `${Math.max(1, Math.min(20, +st.strokeWidth || 2))}px solid ${st.stroke}` : '', display: 'grid', placeItems: 'center', color: color(st.color, '#fff'), fontSize: (st.size || 24) + 'px', fontWeight: st.bold ? '700' : '', textAlign: 'center' });
        if (CLIPS[shape]) node.style.clipPath = CLIPS[shape];
        if (shape === 'line') { node.style.background = 'transparent'; node.style.border = ''; node.append(h('i', { class: 'line-bar', style: { background: fill || t.accent, height: Math.max(1, Math.min(40, +st.strokeWidth || 4)) + 'px' } })); }
        else if (e.text) node.textContent = e.text;
      } else if (e.type === 'image') node.append(h('img', { src: e.src || '', alt: '', style: { borderRadius: st.radius ? Math.min(400, +st.radius) + 'px' : '', objectFit: st.cover ? 'cover' : '', filter: FILTERS[st.filter] || '' } }));
      else if (e.type === 'icon') {
        const ic = Nexa.ICONS && Nexa.ICONS[e.name] ? e.name : 'sparkle';
        const s = icon(ic, Math.min(e.w, e.h), { 'stroke-width': Math.max(0.6, Math.min(4, +st.strokeWidth || 1.6)) });
        node.style.color = color(st.color, t.accent);
        node.style.display = 'grid'; node.style.placeItems = 'center';
        node.append(s);
      } else if (e.type === 'chart') node.append(renderChart(e.chart || {}, e.w, e.h, t, st));
      if (st.opacity != null && +st.opacity < 1) node.style.opacity = String(Math.max(0.05, +st.opacity));
      if (st.shadow) { if (e.type === 'icon') node.style.filter = 'drop-shadow(0 10px 18px rgba(0,0,0,.35))'; else if (!CLIPS[shape] && shape !== 'line') node.style.boxShadow = '0 14px 36px rgba(0,0,0,.35)'; }
      if (st.radius && (e.type === 'shape' && (shape === 'rect' || shape === 'round') || e.type === 'text')) node.style.borderRadius = Math.min(400, +st.radius) + 'px';
      if (edit && sel === e.id && !st.lock) node.append(h('span', { class: 'handle', 'data-handle': '1' }));
      if (onSelect) node.addEventListener('mousedown', (ev) => onSelect(ev, e, node));
      el.append(node);
    }
    return el;
  }
  Nexa.renderChart = renderChart;
  Nexa.deckOptions = { TRANSITIONS, ANIMS, CLIPS, FILTERS };
  Nexa.renderSlide = renderSlide;

  Nexa.Router.add('/deck/:id', ({ id, query }) => Nexa.openEditor({
    id, appId: 'deck',
    exportFormats: [{ label: 'Presentation (.pptx)', fmt: 'pptx' }],
    build({ body, content, canEdit, changed }) {
      const deck = content && content.slides ? content : { theme: 'aurora', slides: [{ id: 's1', elements: [] }] };
      let idx = 0, sel = null;
      const undo = [], redo = [];
      const snap = () => { undo.push(JSON.stringify(deck)); if (undo.length > 80) undo.shift(); redo.length = 0; };
      const restore = (s) => { const d = JSON.parse(s); deck.theme = d.theme; deck.slides = d.slides; idx = Math.min(idx, deck.slides.length - 1); sel = null; draw(); changed(); };
      const slide = () => deck.slides[idx];
      const elById = (eid) => slide().elements.find((e) => e.id === eid);

      const thumbs = h('div', { class: 'thumbs' });
      const stageArea = h('div', { class: 'stage-area' });
      const notes = h('textarea', { class: 'notes', placeholder: 'Speaker notes', readOnly: !canEdit });
      const inspector = h('aside', { class: 'inspector' });
      const proSlot = h('span', { class: 'deck-pro-tools', style: { display: 'contents' } });
      const extInspectors = [], extSlideInspectors = [];
      const tb = (ic, label, fn) => h('button', { class: 'btn', type: 'button', title: label, onclick: fn }, icon(ic, 16), h('span', {}, label));
      const toolbar = h('div', { class: 'toolbar' },
        canEdit ? [tb('plus', 'Slide', () => addSlide()), h('span', { class: 'sep' }), tb('text', 'Text', () => addEl('text')), tb('list', 'Bullets', () => addEl('bullets')), tb('shape', 'Shape', (e) => shapeMenu(e.currentTarget)), tb('image', 'Image', addImage), tb('image', 'Stock', addStock), tb('sparkle', 'Claude', askClaude), proSlot, h('span', { class: 'sep' }),
          h('button', { class: 'btn', title: 'Undo', onclick: () => { if (undo.length) { redo.push(JSON.stringify(deck)); restore(undo.pop()); } } }, icon('undo', 16)),
          h('button', { class: 'btn', title: 'Redo', onclick: () => { if (redo.length) { undo.push(JSON.stringify(deck)); restore(redo.pop()); } } }, icon('redo', 16))] : null,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn primary sm', onclick: () => present(idx) }, icon('play', 14), 'Present'));
      body.append(toolbar, h('div', { class: 'deck-body' }, thumbs, h('div', { class: 'stage-wrap' }, stageArea, notes), inspector));

      function fit(node) { const r = stageArea.getBoundingClientRect(); const s = Math.min((r.width - 48) / W, (r.height - 48) / H, 1.4); node.style.transform = `scale(${Math.max(0.2, s)})`; }
      let stageNode = null;
      const ro = new ResizeObserver(() => stageNode && fit(stageNode));
      ro.observe(stageArea);

      function drawThumbs() {
        clear(thumbs);
        deck.slides.forEach((s, i) => {
          const mini = renderSlide(s, deck.theme); mini.classList.add('mini');
          const t = h('div', { class: 'thumb' + (i === idx ? ' on' : ''), draggable: canEdit, onclick: () => { idx = i; sel = null; draw(); } }, h('span', { class: 'n' }, i + 1), mini);
          requestAnimationFrame(() => { mini.style.transform = `scale(${t.clientWidth / W})`; });
          if (canEdit) {
            t.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e, [
              { label: 'Duplicate slide', icon: 'copy', onClick: () => { snap(); const c = JSON.parse(JSON.stringify(s)); c.id = uid('s'); c.elements.forEach((x) => { x.id = uid('e'); }); deck.slides.splice(i + 1, 0, c); idx = i + 1; draw(); changed(); } },
              deck.slides.length > 1 && { label: 'Delete slide', icon: 'trash', danger: true, onClick: () => { snap(); deck.slides.splice(i, 1); idx = Math.max(0, Math.min(idx, deck.slides.length - 1)); draw(); changed(); } },
            ]); });
            t.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/slide', String(i)));
            t.addEventListener('dragover', (e) => e.preventDefault());
            t.addEventListener('drop', (e) => { e.preventDefault(); const from = +e.dataTransfer.getData('text/slide'); if (Number.isNaN(from) || from === i) return; snap(); const [m] = deck.slides.splice(from, 1); deck.slides.splice(i, 0, m); idx = i; draw(); changed(); });
          }
          thumbs.append(t);
        });
      }
      function drawStage() {
        clear(stageArea);
        const scaler = h('div', { class: 'stage-scale' });
        stageNode = scaler;
        const node = renderSlide(slide(), deck.theme, { edit: canEdit, sel, onSelect: canEdit ? startDrag : null });
        node.addEventListener('mousedown', (e) => { if (e.target === node) { sel = null; drawStage(); drawInspector(); } });
        node.addEventListener('dblclick', (e) => { const n = e.target.closest('.el.text,.el.shape'); if (n && canEdit) editText(n); });
        scaler.append(node); stageArea.append(scaler); fit(scaler);
        notes.value = slide().notes || '';
      }
      function draw() { drawThumbs(); drawStage(); drawInspector(); }

      function drawInspector() {
        clear(inspector);
        inspector.append(h('h4', {}, 'Theme'), h('div', { class: 'theme-swatches' }, Object.entries(THEMES).map(([k, t]) => h('button', { type: 'button', class: deck.theme === k ? 'on' : '', title: t.name, disabled: !canEdit, style: { background: t.bg, color: t.text, borderColor: deck.theme === k ? '' : t.accent }, onclick: () => { snap(); deck.theme = k; draw(); changed(); } }, t.name))));
        inspector.append(h('h4', {}, 'Slide'), h('label', { class: 'field' }, 'Background', colorInput(slide().bg || (THEMES[deck.theme] || THEMES.aurora).bg, (v) => { slide().bg = v; drawStage(); drawThumbs(); })));
        for (const f of extSlideInspectors) { try { inspector.append(f()); } catch (err) { console.error(err); } }
        const e = sel && elById(sel);
        if (!e || !canEdit) { inspector.append(h('p', { class: 'muted small' }, canEdit ? 'Click something on the slide to style it. Double-click text to edit it. Arrow keys nudge, Delete removes.' : 'View only')); return; }
        const st = e.style = e.style || {};
        const set = (k, v) => { snap(); if (v === undefined || v === '' || v === false) delete st[k]; else st[k] = v; drawStage(); drawThumbs(); changed(); };
        inspector.append(h('h4', {}, { text: 'Text', shape: 'Shape', image: 'Image', icon: 'Icon', chart: 'Chart' }[e.type] || 'Element'));
        if (e.type === 'icon') inspector.append(h('label', { class: 'field' }, 'Color', colorInput(st.color || (THEMES[deck.theme] || THEMES.aurora).accent, (v) => set('color', v))));
        if (e.type === 'text' || e.type === 'shape') {
          const size = h('input', { class: 'input', type: 'number', min: '8', max: '200', value: st.size || 24 });
          size.addEventListener('change', () => set('size', Math.max(8, Math.min(200, +size.value || 24))));
          inspector.append(h('div', { class: 'row' }, h('label', { class: 'field grow' }, 'Size', size), h('label', { class: 'field' }, 'Color', colorInput(st.color || (e.type === 'shape' ? '#ffffff' : (THEMES[deck.theme] || THEMES.aurora).text), (v) => set('color', v)))),
            h('div', { class: 'row' }, ['bold', 'italic', 'underline'].map((k) => h('button', { class: 'btn sm' + (st[k] ? ' on' : ''), type: 'button', onclick: () => set(k, !st[k]) }, icon(k, 14))),
              ['left', 'center', 'right'].map((a) => h('button', { class: 'btn sm' + ((st.align || 'left') === a ? ' on' : ''), type: 'button', onclick: () => set('align', a) }, icon(a === 'left' ? 'alignL' : a === 'center' ? 'alignC' : 'alignR', 14)))));
          if (e.type === 'text') {
            const fs = Nexa.pro.fontSelect((css, f) => set('font', f ? f.name : undefined), st.font);
            inspector.append(h('label', { class: 'field' }, 'Font', fs));
          }
          if (e.type === 'text') inspector.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!st.bullets, onchange: (ev) => set('bullets', ev.target.checked) }), 'Bullet list'));
        }
        if (e.type === 'shape') {
          inspector.append(h('label', { class: 'field' }, 'Fill', colorInput(st.fill || (THEMES[deck.theme] || THEMES.aurora).accent, (v) => set('fill', v))),
            h('div', { class: 'seg' }, [['rect', 'Square'], ['round', 'Rounded'], ['ellipse', 'Circle']].map(([k, l]) => h('button', { type: 'button', class: (st.shape || 'rect') === k ? 'on' : '', onclick: () => set('shape', k) }, l))));
        }
        for (const f of extInspectors) { try { inspector.append(f(e, set)); } catch (err) { console.error(err); } }
        const num = (k, label) => { const i = h('input', { class: 'input', type: 'number', value: Math.round(e[k] || 0) }); i.addEventListener('change', () => { snap(); e[k] = +i.value || 0; drawStage(); changed(); }); return h('label', { class: 'field' }, label, i); };
        inspector.append(h('h4', {}, 'Position'), h('div', { class: 'row' }, num('x', 'X'), num('y', 'Y')), h('div', { class: 'row' }, num('w', 'Width'), num('h', 'Height')), num('r', 'Rotate (degrees)'),
          h('div', { class: 'row' },
            h('button', { class: 'btn sm', type: 'button', onclick: () => { snap(); const a = slide().elements; a.push(a.splice(a.indexOf(e), 1)[0]); drawStage(); changed(); } }, 'To front'),
            h('button', { class: 'btn sm', type: 'button', onclick: () => { snap(); const a = slide().elements; a.unshift(a.splice(a.indexOf(e), 1)[0]); drawStage(); changed(); } }, 'To back'),
            h('button', { class: 'btn sm danger', type: 'button', onclick: removeSel }, icon('trash', 14))));
      }
      function colorInput(value, onPick) {
        const i = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(value) ? value : '#000000', style: { width: '44px', height: '34px', border: '1px solid var(--line)', borderRadius: '8px', background: 'none' } });
        i.addEventListener('change', () => { snap(); onPick(i.value); changed(); });
        return i;
      }

      // ---------- add & edit ----------
      function addSlide() {
        snap();
        const t = THEMES[deck.theme] || THEMES.aurora;
        deck.slides.splice(idx + 1, 0, { id: uid('s'), elements: [
          { id: uid('e'), type: 'text', x: 80, y: 60, w: 800, h: 70, text: 'Slide title', style: { size: 44, bold: true } },
          { id: uid('e'), type: 'text', x: 80, y: 160, w: 800, h: 300, text: 'First point\nSecond point\nThird point', style: { size: 28, bullets: true, color: t.text } },
        ], notes: '' });
        idx++; sel = null; draw(); changed();
      }
      function addEl(kind) {
        snap();
        const e = kind === 'bullets' ? { id: uid('e'), type: 'text', x: 120, y: 160, w: 600, h: 200, text: 'Point one\nPoint two', style: { size: 28, bullets: true } }
          : { id: uid('e'), type: 'text', x: 180, y: 220, w: 600, h: 80, text: 'New text', style: { size: 36 } };
        slide().elements.push(e); sel = e.id; draw(); changed();
      }
      function shapeMenu(anchor) {
        menu(anchor, [['rect', 'Rectangle'], ['round', 'Rounded box'], ['ellipse', 'Circle']].map(([k, l]) => ({ label: l, onClick: () => {
          snap(); const e = { id: uid('e'), type: 'shape', x: 380, y: 170, w: 200, h: k === 'ellipse' ? 200 : 140, text: '', style: { shape: k } };
          slide().elements.push(e); sel = e.id; draw(); changed();
        } })));
      }
      async function addImage() {
        const [f] = await pickFile('image/png,image/jpeg,image/gif,image/webp');
        if (!f) return;
        if (f.size > 4 * 1024 * 1024) return toast('Pick an image under 4 MB.', 'bad');
        placeImage(await readAsDataURL(f));
      }
      function placeImage(src, credit) {
        const img = new Image();
        img.onload = () => {
          snap();
          const sc = Math.min(1, 600 / img.width, 400 / img.height); const w = Math.round(img.width * sc), hh = Math.round(img.height * sc);
          const e = { id: uid('e'), type: 'image', x: (W - w) / 2, y: (H - hh) / 2, w, h: hh, src };
          slide().elements.push(e);
          // the credit line the image's license asks for, under the image
          if (credit) slide().elements.push({ id: uid('e'), type: 'text', x: e.x, y: Math.min(H - 30, e.y + hh + 4), w: Math.max(w, 300), h: 26, text: credit, style: { size: 12, italic: true } });
          sel = e.id; draw(); changed();
        };
        img.src = src;
      }
      async function addStock() {
        const r = await Nexa.pro.stockPicker();
        if (r) placeImage(r.data_url, Nexa.pro.creditText(r.credit));
      }
      function askClaude() {
        const cur = sel && elById(sel);
        const slideText = () => (cur && cur.type === 'text' ? cur.text : slide().elements.filter((x) => x.type === 'text').map((x) => x.text).join('\n'));
        Nexa.pro.aiPanel({ tasks: ['rewrite', 'summarize', 'slides'], getText: slideText, onInsert: (text, replace) => {
          snap();
          if (replace && cur && cur.type === 'text') cur.text = text.trim();
          else {
            const lines = text.trim().split(/\n+/).map((l) => l.replace(/^\s*[-*•]\s*/, ''));
            const t = THEMES[deck.theme] || THEMES.aurora;
            const title = lines.shift() || 'Slide';
            deck.slides.splice(idx + 1, 0, { id: uid('s'), elements: [
              { id: uid('e'), type: 'text', x: 80, y: 60, w: 800, h: 70, text: title, style: { size: 40, bold: true } },
              { id: uid('e'), type: 'text', x: 80, y: 160, w: 800, h: 320, text: lines.join('\n'), style: { size: 26, bullets: true, color: t.text } }], notes: '' });
            idx += 1; sel = null;
          }
          draw(); changed();
        } });
      }
      function removeSel() { if (!sel) return; snap(); slide().elements = slide().elements.filter((e) => e.id !== sel); sel = null; draw(); changed(); }
      function editText(node) {
        const e = elById(node.dataset.id); if (!e) return;
        snap();
        node.contentEditable = 'true'; node.classList.remove('bullets'); node.textContent = e.text || ''; node.focus();
        document.getSelection().selectAllChildren(node);
        const done = () => { node.contentEditable = 'false'; e.text = node.innerText.replace(/\n$/, ''); drawStage(); drawThumbs(); changed(); };
        node.addEventListener('blur', done, { once: true });
        node.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); node.blur(); } ev.stopPropagation(); });
      }
      function startDrag(ev, e, node) {
        if (node.isContentEditable) return;
        ev.stopPropagation();
        if (sel !== e.id) { sel = e.id; drawStage(); drawInspector(); node = stageArea.querySelector(`[data-id="${e.id}"]`); }
        if (e.style && e.style.lock) return;
        const scale = stageArea.querySelector('.slide').getBoundingClientRect().width / W;
        const resizing = ev.target.dataset.handle === '1';
        const x0 = ev.clientX, y0 = ev.clientY, ox = e.x, oy = e.y, ow = e.w, oh = e.h;
        let moved = false;
        const mv = (m) => {
          const dx = (m.clientX - x0) / scale, dy = (m.clientY - y0) / scale;
          if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
          if (!moved) { snap(); moved = true; }
          if (resizing) { e.w = Math.max(20, Math.round(ow + dx)); e.h = Math.max(20, Math.round(oh + dy)); node.style.width = e.w + 'px'; node.style.height = e.h + 'px'; }
          else {
            const s = snapTo(Math.round(ox + dx), Math.round(oy + dy), e);
            e.x = s.x; e.y = s.y; node.style.left = s.x + 'px'; node.style.top = s.y + 'px';
            showGuides(s.gx, s.gy);
          }
        };
        const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); showGuides(null, null); if (moved) { drawThumbs(); drawInspector(); changed(); } };
        addEventListener('mousemove', mv); addEventListener('mouseup', up);
      }
      // Snap a moving element to the slide's center and edges and to the edges and centers of the others, within 6px.
      function snapTo(nx, ny, e) {
        const xs = [0, W / 2, W], ys = [0, H / 2, H];
        for (const o of slide().elements) if (o.id !== e.id) { xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h); }
        let gx = null, gy = null, best = 7;
        for (const x of xs) for (const off of [0, e.w / 2, e.w]) { const d = Math.abs(nx + off - x); if (d < best) { best = d; gx = x; nx = Math.round(x - off); } }
        best = 7;
        for (const y of ys) for (const off of [0, e.h / 2, e.h]) { const d = Math.abs(ny + off - y); if (d < best) { best = d; gy = y; ny = Math.round(y - off); } }
        return { x: nx, y: ny, gx, gy };
      }
      function showGuides(gx, gy) {
        const s = stageArea.querySelector('.slide'); if (!s) return;
        for (const g of s.querySelectorAll('.guide')) g.remove();
        if (gx != null) s.append(h('i', { class: 'guide v', style: { left: gx + 'px' } }));
        if (gy != null) s.append(h('i', { class: 'guide h', style: { top: gy + 'px' } }));
      }
      notes.addEventListener('input', () => { slide().notes = notes.value; changed(); });
      const onKey = (e) => {
        if (!canEdit || !sel || /input|textarea/i.test(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
        const el = elById(sel); if (!el || (el.style && el.style.lock && !(e.ctrlKey || e.metaKey))) return;
        const step = e.shiftKey ? 10 : 1;
        const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        if (moves[e.key]) { e.preventDefault(); el.x += moves[e.key][0]; el.y += moves[e.key][1]; drawStage(); changed(); }
        else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeSel(); }
        else if ((e.ctrlKey || e.metaKey) && e.key === 'd') { e.preventDefault(); snap(); const c = { ...JSON.parse(JSON.stringify(el)), id: uid('e'), x: el.x + 20, y: el.y + 20 }; slide().elements.push(c); sel = c.id; draw(); changed(); }
      };
      addEventListener('keydown', onKey);

      // ---------- present ----------
      // Each slide can have a transition, and elements with an entrance animation appear one per click, in slide order.
      // present() returns a small controller, so a presenter view can follow along and drive it.
      function present(start, { onChange } = {}) {
        let i = start, step = 0;
        const box = h('div', { class: 'present', tabIndex: 0 });
        const count = h('div', { class: 'count' });
        const builds = (k) => deck.slides[k].elements.filter((e) => ANIMS.includes(e.anim));
        const show = (dir = 0) => {
          clear(box);
          const s = renderSlide(deck.slides[i], deck.theme);
          const sc = Math.min(innerWidth / W, innerHeight / H);
          s.style.transform = `scale(${sc})`;
          const tr = TRANSITIONS.includes(deck.slides[i].transition) ? deck.slides[i].transition : 'fade';
          if (dir) s.classList.add('tr-' + tr, dir < 0 ? 'tr-back' : 'tr-fwd');
          const b = builds(i);
          b.forEach((e, n) => { const node = s.querySelector(`[data-id="${CSS.escape(e.id)}"]`); if (node) { node.classList.add('build', 'an-' + e.anim); if (n < step) node.classList.add('shown'); } });
          count.textContent = `${i + 1} / ${deck.slides.length}`;
          box.append(s, count);
          if (onChange) onChange(i, step);
        };
        const next = () => {
          if (step < builds(i).length) { step++; const e = builds(i)[step - 1]; const n = box.querySelector(`[data-id="${CSS.escape(e.id)}"]`); if (n) n.classList.add('shown'); if (onChange) onChange(i, step); return; }
          if (i < deck.slides.length - 1) { i++; step = 0; show(1); }
        };
        const prev = () => { if (step > 0) { step--; show(); return; } if (i > 0) { i--; step = builds(i).length; show(-1); } };
        const go = (k) => { i = Math.max(0, Math.min(deck.slides.length - 1, k)); step = 0; show(1); };
        const key = (e) => {
          if (['ArrowRight', 'PageDown', ' ', 'Enter'].includes(e.key)) next();
          else if (['ArrowLeft', 'PageUp', 'Backspace'].includes(e.key)) prev();
          else if (e.key === 'Escape') exit();
          else if (e.key === 'Home') go(0); else if (e.key === 'End') go(deck.slides.length - 1);
        };
        const onResize = () => show();
        let gone = false;
        const exit = () => { if (gone) return; gone = true; removeEventListener('keydown', key, true); removeEventListener('resize', onResize); box.remove(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); if (onChange) onChange(-1, 0); };
        box.addEventListener('click', (e) => (e.clientX < innerWidth / 3 ? prev() : next()));
        addEventListener('keydown', key, true); addEventListener('resize', onResize);
        document.body.append(box); show();
        if (box.requestFullscreen) box.requestFullscreen().catch(() => {});
        document.addEventListener('fullscreenchange', function f() { if (!document.fullscreenElement) { document.removeEventListener('fullscreenchange', f); if (box.isConnected) exit(); } });
        return { next, prev, go, exit, state: () => ({ i, step, builds: builds(i).length }) };
      }

      // ---------- tools a plan's add-on puts in the editor ----------
      const ctx = {
        deck, W, H, THEMES, canEdit, renderSlide, toolbar: proSlot,
        slide, index: () => idx, selected: () => (sel ? elById(sel) : null),
        select(id) { sel = id; draw(); },
        go(k) { idx = Math.max(0, Math.min(deck.slides.length - 1, k)); sel = null; draw(); },
        snap, changed, redraw: draw,
        addElement(e) { snap(); e.id = e.id || uid('e'); slide().elements.push(e); sel = e.id; draw(); changed(); return e; },
        addSlides(list, at = idx + 1) { snap(); list.forEach((s) => { s.id = uid('s'); s.notes = s.notes || ''; s.elements.forEach((x) => { x.id = uid('e'); }); }); deck.slides.splice(at, 0, ...list); idx = at; sel = null; draw(); changed(); },
        replaceSlide(s) { snap(); s.id = slide().id; s.notes = slide().notes || s.notes || ''; s.elements.forEach((x) => { x.id = uid('e'); }); deck.slides[idx] = s; sel = null; draw(); changed(); },
        addInspector(f) { extInspectors.push(f); },
        addSlideInspector(f) { extSlideInspectors.push(f); },
        present,
        onDestroy(f) { cleanups.push(f); },
      };
      const cleanups = [];
      if (Nexa.pro && Nexa.pro.deckTools) Promise.resolve(Nexa.pro.deckTools(ctx)).then(() => drawInspector()).catch((err) => console.error(err));

      draw();
      if (query && query.present === '1') setTimeout(() => present(0), 300);
      return { getContent: () => deck, destroy: () => { removeEventListener('keydown', onKey); ro.disconnect(); for (const f of cleanups) { try { f(); } catch { /* ignore */ } } } };
    },
  }));
})();
