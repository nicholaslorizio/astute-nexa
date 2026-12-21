/* Spirit animal moods: Nexa's own faces for a few animals in a few moods (happy bear, sad beluga and so on).
   Each person picks their spirit animal in their profile; their animal's faces come first in the emoji picker.
   In text they are written as :bear-happy: and Nexa shows the face wherever it shows that text. Mail to outside
   addresses gets the plain emoji pair instead (🐻😄), since outside mail apps can't show Nexa's own pictures.
   Shared by the browser and the server. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaStickers = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // fur: the head; inner: muzzle or face; ears: their shape
  const ANIMALS = [
    { id: 'bear', name: 'Bear', emoji: '🐻', fur: '#9A6B3F', inner: '#E3C29B', ears: 'round', earIn: '#E3C29B' },
    { id: 'beluga', name: 'Beluga whale', emoji: '🐳', fur: '#E8F1F7', inner: '#FFFFFF', ears: 'none', line: '#9DB7C9' },
    { id: 'fox', name: 'Fox', emoji: '🦊', fur: '#E8772E', inner: '#FFF3E6', ears: 'point', earIn: '#3A2A20' },
    { id: 'owl', name: 'Owl', emoji: '🦉', fur: '#8C6A4F', inner: '#F2E2C9', ears: 'tuft', beak: true },
    { id: 'lion', name: 'Lion', emoji: '🦁', fur: '#E9B04B', inner: '#F8DDA0', ears: 'round', earIn: '#F8DDA0', mane: '#B5651D' },
    { id: 'panda', name: 'Panda', emoji: '🐼', fur: '#FFFFFF', inner: '#FFFFFF', ears: 'round', earColor: '#2B2B2B', earIn: '#2B2B2B', patches: true, line: '#C9CED6' },
    { id: 'cat', name: 'Cat', emoji: '🐱', fur: '#A3A8B4', inner: '#E9EBF0', ears: 'point', earIn: '#F3B6C2' },
    { id: 'dog', name: 'Dog', emoji: '🐶', fur: '#C98E58', inner: '#F3DEC4', ears: 'flop', earColor: '#7A4E2D' },
  ];
  const MOODS = [
    { id: 'happy', name: 'Happy', emoji: '😄' }, { id: 'sad', name: 'Sad', emoji: '😢' }, { id: 'angry', name: 'Angry', emoji: '😠' },
    { id: 'love', name: 'In love', emoji: '😍' }, { id: 'laughing', name: 'Laughing', emoji: '😂' }, { id: 'surprised', name: 'Surprised', emoji: '😮' },
  ];
  const A = Object.fromEntries(ANIMALS.map((a) => [a.id, a]));
  const M = Object.fromEntries(MOODS.map((m) => [m.id, m]));
  const INK = '#2B2B2B';
  const RE = new RegExp(`:(${ANIMALS.map((a) => a.id).join('|')})-(${MOODS.map((m) => m.id).join('|')}):`, 'g');

  const token = (animal, mood) => `:${animal}-${mood}:`;
  const label = (animal, mood) => `${M[mood].name} ${A[animal].name.toLowerCase()}`;

  function ears(a) {
    const c = a.earColor || a.fur, i = a.earIn || a.inner, s = `stroke="${a.line || 'none'}" stroke-width="1.5"`;
    switch (a.ears) {
      case 'round': return `<circle cx="16" cy="16" r="9" fill="${c}" ${s}/><circle cx="48" cy="16" r="9" fill="${c}" ${s}/><circle cx="16" cy="16" r="4.5" fill="${i}"/><circle cx="48" cy="16" r="4.5" fill="${i}"/>`;
      case 'point': return `<path d="M10 28 L14 4 L28 18 Z" fill="${c}"/><path d="M54 28 L50 4 L36 18 Z" fill="${c}"/><path d="M14 22 L16 10 L23 18 Z" fill="${i}"/><path d="M50 22 L48 10 L41 18 Z" fill="${i}"/>`;
      case 'tuft': return `<path d="M12 22 L10 6 L24 16 Z" fill="${c}"/><path d="M52 22 L54 6 L40 16 Z" fill="${c}"/>`;
      case 'flop': return `<path d="M8 18 Q4 38 14 42 Q20 30 22 16 Z" fill="${c}"/><path d="M56 18 Q60 38 50 42 Q44 30 42 16 Z" fill="${c}"/>`;
      default: return '';
    }
  }
  // the eyes, brows and mouth for a mood; owls and belugas keep the same features as everyone else
  // E: the colour of the eyes and brows (white on a panda's dark patches); the mouth stays dark
  function face(mood, E = INK) {
    const eye = (x) => `<circle cx="${x}" cy="31" r="3.2" fill="${E}"/><circle cx="${x + 1}" cy="30" r="1" fill="${E === INK ? '#fff' : INK}"/>`;
    switch (mood) {
      case 'happy': return `<path d="M20 31 Q24 26 28 31" stroke="${E}" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M36 31 Q40 26 44 31" stroke="${E}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`
        + `<path d="M24 41 Q32 50 40 41 Z" fill="#7A2E3A"/><circle cx="18" cy="38" r="3" fill="#F49AA8" opacity=".6"/><circle cx="46" cy="38" r="3" fill="#F49AA8" opacity=".6"/>`;
      case 'sad': return `${eye(24)}${eye(40)}<path d="M19 25 L27 27" stroke="${E}" stroke-width="2" stroke-linecap="round"/><path d="M45 25 L37 27" stroke="${E}" stroke-width="2" stroke-linecap="round"/>`
        + `<path d="M26 46 Q32 40 38 46" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M41 35 Q39 40 41 42 Q44 40 41 35 Z" fill="#5BB7F0"/>`;
      case 'angry': return `${eye(24)}${eye(40)}<path d="M18 24 L28 28" stroke="${E}" stroke-width="2.8" stroke-linecap="round"/><path d="M46 24 L36 28" stroke="${E}" stroke-width="2.8" stroke-linecap="round"/>`
        + `<path d="M25 46 Q32 41 39 46" stroke="${INK}" stroke-width="2.8" fill="none" stroke-linecap="round"/>`;
      case 'love': {
        const heart = (x) => `<path d="M${x} 35 C${x - 7} 29 ${x - 5} 24 ${x} 28 C${x + 5} 24 ${x + 7} 29 ${x} 35 Z" fill="#E5384F"/>`;
        return `${heart(24)}${heart(40)}<path d="M25 42 Q32 49 39 42" stroke="${INK}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
      }
      case 'laughing': return `<path d="M19 29 L27 32 L19 34" stroke="${E}" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
        + `<path d="M45 29 L37 32 L45 34" stroke="${E}" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
        + `<path d="M23 40 Q32 53 41 40 Z" fill="#7A2E3A"/><path d="M14 33 Q12 38 15 40 Q18 37 14 33 Z" fill="#5BB7F0"/><path d="M50 33 Q52 38 49 40 Q46 37 50 33 Z" fill="#5BB7F0"/>`;
      case 'surprised': return `<circle cx="24" cy="31" r="3.8" fill="${E}"/><circle cx="40" cy="31" r="3.8" fill="${E}"/><path d="M19 23 Q24 20 28 23" stroke="${E}" stroke-width="2" fill="none" stroke-linecap="round"/>`
        + `<path d="M36 23 Q40 20 45 23" stroke="${E}" stroke-width="2" fill="none" stroke-linecap="round"/><ellipse cx="32" cy="44" rx="4" ry="5" fill="#7A2E3A"/>`;
      default: return '';
    }
  }
  /** One face as an SVG document, 64 by 64. */
  function svg(animal, mood) {
    const a = A[animal];
    if (!a || !M[mood]) return '';
    const stroke = a.line ? ` stroke="${a.line}" stroke-width="1.5"` : '';
    const parts = [
      a.mane ? `<circle cx="32" cy="34" r="29" fill="${a.mane}"/>` : '',
      ears(a),
      `<circle cx="32" cy="35" r="23" fill="${a.fur}"${stroke}/>`,
      a.ears === 'none' ? `<path d="M26 14 Q32 9 38 14" stroke="${a.line}" stroke-width="1.5" fill="none" stroke-linecap="round"/>` : '',
      a.patches ? '<ellipse cx="23" cy="31" rx="6.5" ry="7.5" fill="#2B2B2B" transform="rotate(-20 23 31)"/><ellipse cx="41" cy="31" rx="6.5" ry="7.5" fill="#2B2B2B" transform="rotate(20 41 31)"/>' : '',
      a.beak ? `<circle cx="24" cy="31" r="8" fill="${a.inner}"/><circle cx="40" cy="31" r="8" fill="${a.inner}"/>` : `<ellipse cx="32" cy="43" rx="11" ry="8.5" fill="${a.inner}"/>`,
      face(mood, a.patches ? '#FFFFFF' : INK),
      a.beak ? '<path d="M29 36 L35 36 L32 41 Z" fill="#E9A23B"/>' : `<ellipse cx="32" cy="38" rx="3.2" ry="2.3" fill="${INK}"/>`,
    ];
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">${parts.join('')}</svg>`;
  }
  const dataUri = (animal, mood) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg(animal, mood));

  /** Every face as [animal, mood], your own animal's first when you name it. */
  function list(first) {
    const out = [];
    for (const a of ANIMALS) for (const m of MOODS) out.push([a.id, m.id]);
    return first && A[first] ? [...out.filter(([a]) => a === first), ...out.filter(([a]) => a !== first)] : out;
  }
  /** Text split into plain text and faces: ['Hi ', { animal: 'bear', mood: 'happy' }, '!'] */
  function split(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    let at = 0;
    RE.lastIndex = 0;
    let m;
    while ((m = RE.exec(s))) {
      if (m.index > at) out.push(s.slice(at, m.index));
      out.push({ animal: m[1], mood: m[2] });
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push(s.slice(at));
    return out;
  }
  /** For outside mail: each face as its plain emoji pair, like 🐻😄. */
  const plain = (text) => String(text == null ? '' : text).replace(RE, (_, a, m) => A[a].emoji + M[m].emoji);
  const isAnimal = (id) => !!A[id];

  return { ANIMALS, MOODS, token, label, svg, dataUri, list, split, plain, isAnimal };
});
