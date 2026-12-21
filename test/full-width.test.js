'use strict';
// Every app page fills the screen on desktop; phones keep their own layout from the narrow-screen rules.
// A fixed max-width on a page box is what shrank pages into a small box in the middle of a big screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

// the page boxes every app draws into the main view
const PAGE_BOXES = ['home', 'vault', 'people', 'admin'];

// rules outside any @media block, as [selector, body]
function topLevelRules(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const sel = css.slice(i, open).trim();
    if (sel.startsWith('@')) {
      // skip the whole at-rule block
      let depth = 1, j = open + 1;
      while (j < css.length && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++; }
      i = j;
      continue;
    }
    const close = css.indexOf('}', open);
    out.push([sel, css.slice(open + 1, close)]);
    i = close + 1;
  }
  return out;
}

test('app pages have no fixed width on desktop', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'nexa.css'), 'utf8');
  const rules = topLevelRules(css);
  for (const box of PAGE_BOXES) {
    const own = rules.filter(([sel]) => sel.split(',').some((s) => s.trim() === '.' + box));
    assert.ok(own.length, `.${box} is still styled`);
    for (const [, body] of own) assert.doesNotMatch(body, /max-width\s*:\s*\d/, `.${box} must not cap its width on desktop`);
  }
});

test('the check sees a capped page', () => {
  const rules = topLevelRules('.people { max-width: 1000px; } @media (max-width: 600px) { .people { padding: 0; } }');
  assert.deepStrictEqual(rules.map(([s]) => s), ['.people']);
  assert.match(rules[0][1], /max-width/);
});
