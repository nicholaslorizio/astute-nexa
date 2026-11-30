'use strict';
// Profile photos for people and AI agent accounts. The browser shrinks a picture to 256px before it
// sends it, so a photo is small; the server still checks the size and that the bytes really are a
// PNG, JPEG or WebP picture (never SVG, which can carry script).

const MAX_PHOTO = 512 * 1024;

/** Reads a data: URL sent as JSON. Returns { mime, data } or throws with a message a person can read. */
function parsePhoto(dataUrl) {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Error('Choose a PNG, JPEG or WebP picture.');
  const data = Buffer.from(m[2], 'base64');
  if (!data.length) throw new Error('That picture is empty.');
  if (data.length > MAX_PHOTO) throw new Error('That picture is too big. Choose one under 512 KB.');
  const mime = sniff(data);
  if (!mime) throw new Error('That file is not a PNG, JPEG or WebP picture.');
  return { mime, data };
}
function sniff(b) {
  if (b.length > 8 && b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
/** Sends a stored photo, or a 404 when there is none. */
function sendPhoto(res, row) {
  if (!row || !row.data) return res.status(404).json({ error: 'No photo.' });
  const data = Buffer.from(row.data);
  res.set({ 'Content-Type': sniff(data) || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'private, max-age=86400' });
  res.end(data);
}

module.exports = { parsePhoto, sendPhoto, MAX_PHOTO };
