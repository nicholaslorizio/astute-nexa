/* Astute Nexa: call backgrounds. Blur the room behind you, or put a photo there, in a Huddle call.
   The camera picture is drawn into a canvas: a small on-device model (MediaPipe's selfie segmenter, served
   from this server, nothing leaves the computer) finds you in each frame, the background is blurred or swapped
   for a photo, and the canvas becomes the video track the call sends. If the model can't run in this
   browser, the call keeps the plain camera and says so. */
(function (root) {
  'use strict';

  // Kept short on purpose: blur, and a few photos that look good behind anyone.
  const CHOICES = [
    { id: 'none', label: 'None' },
    { id: 'blur', label: 'Blur' },
    { id: 'ski-chalet', label: 'Ski chalet', image: '/img/call-bg/ski-chalet.jpg' },
    { id: 'beach', label: 'Beach', image: '/img/call-bg/beach.jpg' },
    { id: 'sahara', label: 'Sahara', image: '/img/call-bg/sahara.jpg' },
  ];
  const KEY = 'nexa.callBackground';
  const VENDOR = '/vendor/mediapipe';
  const FPS = 24;

  const find = (id) => CHOICES.find((c) => c.id === id) || CHOICES[0];
  function saved() { try { return find(localStorage.getItem(KEY) || 'none').id; } catch { return 'none'; } }
  function save(id) { try { if (id && id !== 'none') localStorage.setItem(KEY, id); else localStorage.removeItem(KEY); } catch { /* private browsing: lasts for this call */ } }

  // Backgrounds need a canvas that can become a video track, and WebAssembly for the model.
  function supported() {
    if (typeof document === 'undefined' || typeof WebAssembly !== 'object') return false;
    const c = document.createElement('canvas');
    return !!(c.captureStream && c.getContext && c.getContext('2d'));
  }

  // The model is loaded once, the first time someone picks blur or a photo.
  let segmenterP = null;
  function segmenter() {
    if (!segmenterP) {
      segmenterP = (async () => {
        const vision = await import(`${VENDOR}/vision_bundle.mjs`);
        const files = await vision.FilesetResolver.forVisionTasks(`${VENDOR}/wasm`);
        const make = (delegate) => vision.ImageSegmenter.createFromOptions(files, {
          baseOptions: { modelAssetPath: `${VENDOR}/selfie_segmenter.tflite`, delegate },
          runningMode: 'VIDEO', outputCategoryMask: false, outputConfidenceMasks: true,
        });
        try { return await make('GPU'); } catch { return make('CPU'); }
      })();
      segmenterP.catch(() => { segmenterP = null; }); // try again next time
    }
    return segmenterP;
  }

  const images = new Map();
  function image(src) {
    if (!images.has(src)) {
      const p = new Promise((ok, no) => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => no(new Error('image')); im.src = src; });
      p.catch(() => images.delete(src));
      images.set(src, p);
    }
    return images.get(src);
  }

  // Draw src over the whole w x h box, cropped to fill it (like object-fit: cover).
  function cover(ctx, src, sw, sh, w, h) {
    const s = Math.max(w / sw, h / sh), dw = sw * s, dh = sh * s;
    ctx.drawImage(src, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }

  /**
   * Wrap a camera track. Gives back { track, raw, choice, stop() }: track is what the call sends and shows,
   * raw is the camera underneath. With 'none' (or when backgrounds can't run) track is the camera itself.
   */
  async function wrap(raw, choiceId) {
    const choice = find(choiceId);
    const plain = { track: raw, raw, choice: 'none', stop() {} };
    if (!raw || choice.id === 'none' || !supported()) return plain;
    const [seg, bg] = await Promise.all([segmenter(), choice.image ? image(choice.image) : null]);
    if (raw.readyState === 'ended') return plain;

    const video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.autoplay = true;
    video.srcObject = new MediaStream([raw]);
    await video.play().catch(() => {});
    if (!video.videoWidth) await new Promise((ok) => { video.onloadeddata = ok; setTimeout(ok, 1500); });
    const w = video.videoWidth || 640, h = video.videoHeight || 480;

    const out = document.createElement('canvas'); out.width = w; out.height = h;
    const ctx = out.getContext('2d');
    const person = document.createElement('canvas'); person.width = w; person.height = h;
    const pctx = person.getContext('2d');
    const mask = document.createElement('canvas');
    const mctx = mask.getContext('2d');
    // a cheap blur that works in every browser: shrink the picture a lot, then stretch it back with smoothing
    const small = document.createElement('canvas'); small.width = Math.max(8, Math.round(w / 18)); small.height = Math.max(8, Math.round(h / 18));
    const sctx = small.getContext('2d');
    let maskData = null, last = -1, stopped = false, timer = null;

    const frame = () => {
      if (stopped) return;
      timer = setTimeout(frame, 1000 / FPS); // timers keep running in a background tab with a call's sound playing
      if (video.readyState < 2 || !raw.enabled) return;
      const now = performance.now();
      if (now <= last) return;
      last = now;
      let res;
      try { res = seg.segmentForVideo(video, now); } catch { return; }
      const m = res && res.confidenceMasks && res.confidenceMasks[0];
      if (!m) { if (res && res.close) res.close(); return; }
      const mw = m.width, mh = m.height, conf = m.getAsFloat32Array();
      if (mask.width !== mw || mask.height !== mh || !maskData) { mask.width = mw; mask.height = mh; maskData = mctx.createImageData(mw, mh); }
      const d = maskData.data;
      for (let i = 0, j = 3; i < conf.length; i++, j += 4) d[j] = conf[i] * 255;
      mctx.putImageData(maskData, 0, 0);
      if (res.close) res.close();

      // the background
      if (bg) cover(ctx, bg, bg.naturalWidth, bg.naturalHeight, w, h);
      else {
        sctx.drawImage(video, 0, 0, small.width, small.height);
        ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(small, 0, 0, w, h);
      }
      // you, cut out with soft edges, on top
      pctx.globalCompositeOperation = 'copy';
      pctx.imageSmoothingEnabled = true;
      pctx.drawImage(mask, 0, 0, w, h);
      pctx.globalCompositeOperation = 'source-in';
      pctx.drawImage(video, 0, 0, w, h);
      pctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(person, 0, 0);
    };

    const track = out.captureStream(FPS).getVideoTracks()[0];
    if (!track) return plain;
    track.enabled = raw.enabled;
    frame();
    return {
      track, raw, choice: choice.id,
      stop() {
        if (stopped) return;
        stopped = true; clearTimeout(timer);
        try { track.stop(); } catch { /* already stopped */ }
        video.srcObject = null;
      },
    };
  }

  const api = { CHOICES, find, saved, save, supported, wrap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NexaCallBg = api;
})(typeof window !== 'undefined' ? window : globalThis);
