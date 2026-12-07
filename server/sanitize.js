'use strict';
const sanitizeHtml = require('sanitize-html');
const { FONTS } = require('../shared/fonts');

// font-family: one of the fonts Nexa ships, then only generic fallbacks
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FONT_FAMILY = new RegExp(`^\\s*["']?(${FONTS.map((f) => esc(f.name)).join('|')})["']?(\\s*,\\s*(Georgia|system-ui|sans-serif|serif|ui-monospace|monospace|cursive))*\\s*$`, 'i');

// Allow-list for Write documents. Anything else (scripts, event handlers,
// iframes, javascript: links) is stripped before storage and before export.
const DOC_OPTIONS = {
  allowedTags: ['p', 'div', 'br', 'h1', 'h2', 'h3', 'h4', 'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del',
    'mark', 'sup', 'sub', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'hr', 'span',
    'table', 'thead', 'tbody', 'tr', 'td', 'th', 'input'],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height'],
    input: ['type', 'checked', 'disabled'],
    td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
    li: ['data-checked'],
    ul: ['data-type'],
    '*': ['style'],
  },
  allowedStyles: {
    '*': {
      color: [/^#[0-9a-f]{3,6}$/i, /^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i],
      'background-color': [/^#[0-9a-f]{3,6}$/i, /^rgb\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/i],
      'text-align': [/^(left|right|center|justify)$/],
      'font-weight': [/^(bold|[1-9]00)$/],
      'font-family': [FONT_FAMILY],
    },
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: ['data', 'https'] },
  allowedSchemesAppliedToAttributes: ['href', 'src'],
  exclusiveFilter: (frame) => frame.tag === 'input' && frame.attribs.type !== 'checkbox',
  transformTags: {
    a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' } }),
  },
};

const sanitizeDocHtml = (html) => sanitizeHtml(String(html || ''), DOC_OPTIONS);
const plainText = (s, max = 4000) => String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').slice(0, max);

// Stored HTML as one line of readable text, for previews and search: tags become
// spaces and character references are decoded, so "AI &amp; Cyber" reads "AI & Cyber".
const NAMED = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const htmlText = (html) => String(html || '')
  .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return NAMED[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  })
  .replace(/\s+/g, ' ').trim();

module.exports = { sanitizeDocHtml, plainText, htmlText };
