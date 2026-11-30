/* Fonts Nexa ships (Pro). All are under the SIL Open Font License 1.1; see public/fonts/licenses and LICENSES.md.
   Shared by the browser editors and the server's HTML cleaner, which keeps only these names. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaFonts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const FONTS = [
    { name: 'Inter', file: 'inter', css: "'Inter', system-ui, sans-serif", kind: 'sans' },
    { name: 'Open Sans', file: 'open-sans', css: "'Open Sans', system-ui, sans-serif", kind: 'sans' },
    { name: 'Lato', file: 'lato', css: "'Lato', system-ui, sans-serif", kind: 'sans' },
    { name: 'Montserrat', file: 'montserrat', css: "'Montserrat', system-ui, sans-serif", kind: 'sans' },
    { name: 'Oswald', file: 'oswald', css: "'Oswald', system-ui, sans-serif", kind: 'display' },
    { name: 'Lora', file: 'lora', css: "'Lora', Georgia, serif", kind: 'serif' },
    { name: 'Merriweather', file: 'merriweather', css: "'Merriweather', Georgia, serif", kind: 'serif' },
    { name: 'Playfair Display', file: 'playfair-display', css: "'Playfair Display', Georgia, serif", kind: 'serif' },
    { name: 'Source Serif 4', file: 'source-serif-4', css: "'Source Serif 4', Georgia, serif", kind: 'serif' },
    { name: 'JetBrains Mono', file: 'jetbrains-mono', css: "'JetBrains Mono', ui-monospace, monospace", kind: 'mono' },
    { name: 'Caveat', file: 'caveat', css: "'Caveat', cursive", kind: 'hand' },
  ];
  const byName = (n) => FONTS.find((f) => f.name.toLowerCase() === String(n || '').replace(/["']/g, '').trim().toLowerCase()) || null;
  // the first family in a CSS font-family value, when it is one of ours
  const fromCss = (v) => byName(String(v || '').split(',')[0]);
  return { FONTS, byName, fromCss };
});
