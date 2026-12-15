/* Getting the microphone and camera for a call, used by Huddle calls (public/js/huddle.js) and the guest call page (public/js/guest-call.js).
   A call should never fail because one device won't start: a busy or blocked microphone means joining
   listening only, a busy camera means joining with sound only, and the person is told why in words that
   fit any device (laptop, desktop or phone). Shared by the browser and the tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NexaCallMedia = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const AUDIO = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  const CAMERA = { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } };
  const RETRY_WAIT_MS = 600;
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

  /** What went wrong, from a getUserMedia error: blocked, missing, busy or other. */
  function kindOf(err) {
    const n = (err && err.name) || '';
    if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') return 'blocked';
    if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') return 'missing';
    // Windows and Chrome say NotReadableError when another app (Zoom, Teams, a recorder) holds the device;
    // Firefox says AbortError; old Chrome said TrackStartError
    if (n === 'NotReadableError' || n === 'AbortError' || n === 'TrackStartError') return 'busy';
    return 'other';
  }

  /** A short, device-neutral sentence on why the microphone or camera didn't start. */
  function message(kind, device) {
    const d = device === 'camera' ? 'camera' : 'microphone';
    if (kind === 'blocked') return `Your browser blocked the ${d} for this page. Allow it in the site settings next to the address bar (on iPhone: Settings > Safari > ${d === 'camera' ? 'Camera' : 'Microphone'}), then try again.`;
    if (kind === 'missing') return d === 'camera' ? 'No camera was found.' : 'No microphone was found. Plug one in, or pick another one.';
    if (kind === 'busy') return `Your ${d} is being used by another app. Close it and try again.`;
    return `Your ${d} didn't start. Close other apps that use it and try again.`;
  }

  function audioConstraints(micId) { return micId ? { ...AUDIO, deviceId: { exact: micId } } : AUDIO; }
  function videoConstraints(camId) {
    if (!camId) return CAMERA;
    const { facingMode, ...rest } = CAMERA; // a chosen camera wins over "the one facing the person"
    return { ...rest, deviceId: { exact: camId } };
  }

  /**
   * One track of one kind ('audio' or 'video'). When the device is busy it waits a moment and tries once
   * more, because a track that was stopped a moment ago (an earlier attempt, a closed app) can take
   * a little while to let go of the device. Returns { track } or { error, kind }.
   */
  async function getTrack(md, kind, constraints, opts = {}) {
    const wait = opts.sleep || sleep;
    let tries = opts.retries == null ? 1 : opts.retries;
    for (;;) {
      try {
        const s = await md.getUserMedia({ [kind]: constraints });
        const tracks = s.getTracks();
        const track = tracks.find((t) => t.kind === kind) || null;
        for (const t of tracks) if (t !== track) t.stop();
        if (track) return { track };
        return { error: null, kind: 'other' };
      } catch (err) {
        const k = kindOf(err);
        if (k === 'busy' && tries-- > 0) { await wait(opts.waitMs == null ? RETRY_WAIT_MS : opts.waitMs); continue; }
        return { error: err, kind: k };
      }
    }
  }

  /**
   * Gets what it can for a call and never throws for a device problem.
   * Returns { audio, video, micKind, camKind, notice }: audio and video are tracks or null,
   * micKind and camKind say why one is missing, and notice is the sentence to show (or '').
   */
  async function acquire(md, opts = {}) {
    const want = !!opts.video;
    const audioC = audioConstraints(opts.micId);
    const videoC = videoConstraints(opts.camId);
    const out = { audio: null, video: null, micKind: null, camKind: null, notice: '' };
    if (want) {
      // one request first, so the browser asks once for both
      try {
        const s = await md.getUserMedia({ audio: audioC, video: videoC });
        out.audio = s.getAudioTracks()[0] || null;
        out.video = s.getVideoTracks()[0] || null;
      } catch { /* try each device on its own below, to find out which one is the problem */ }
    }
    if (!out.audio) {
      let a = await getTrack(md, 'audio', audioC, opts);
      // the microphone picked last time is unplugged: use the one the device uses by default
      if (!a.track && opts.micId && a.kind === 'missing') a = await getTrack(md, 'audio', AUDIO, opts);
      out.audio = a.track || null;
      if (!a.track) out.micKind = a.kind;
    }
    if (want && !out.video) {
      let v = await getTrack(md, 'video', videoC, opts);
      if (!v.track && opts.camId && v.kind === 'missing') v = await getTrack(md, 'video', CAMERA, opts);
      out.video = v.track || null;
      if (!v.track) out.camKind = v.kind;
    }
    out.notice = notice(out, want);
    return out;
  }

  /** The sentence that tells someone how they joined, when it isn't with everything they asked for. */
  function notice(r, wantVideo) {
    const parts = [];
    if (!r.audio) parts.push(message(r.micKind || 'other', 'microphone'));
    if (wantVideo && !r.video && r.camKind !== 'missing') parts.push(message(r.camKind || 'other', 'camera'));
    if (!r.audio && wantVideo && r.video) parts.push('You joined with your camera only, so others can see you but not hear you.');
    else if (!r.audio) parts.push('You joined listening only, so others can\'t hear you.');
    else if (wantVideo && !r.video) parts.push(r.camKind === 'missing' ? 'No camera was found, so you joined with sound only.' : 'You joined with sound only.');
    return parts.join(' ');
  }

  /**
   * Sends a new track to a peer. A peer made while this person had no track of that kind has a
   * receive-only slot for it (see receiveSlots); reuse that slot so no extra one is negotiated.
   */
  function attachTrack(pc, track, stream) {
    const tr = (pc.getTransceivers ? pc.getTransceivers() : []).find((x) => !x.stopped && x.receiver && x.receiver.track && x.receiver.track.kind === track.kind && x.sender && !x.sender.track);
    if (tr) {
      tr.direction = 'sendrecv';
      if (tr.sender.setStreams && stream) { try { tr.sender.setStreams(stream); } catch { /* older browsers */ } }
      return tr.sender.replaceTrack(track).then(() => tr.sender);
    }
    return Promise.resolve(pc.addTrack(track, stream));
  }

  /** For each kind this person isn't sending, still ask to receive it, so they hear and see the others. */
  function receiveSlots(pc, stream) {
    for (const kind of ['audio', 'video']) {
      const has = kind === 'audio' ? stream.getAudioTracks().length : stream.getVideoTracks().length;
      if (!has && pc.addTransceiver) pc.addTransceiver(kind, { direction: 'recvonly' });
    }
  }

  /** The devices of one kind ('audioinput', 'videoinput' or 'audiooutput'), for a picker. Names only show once the browser has allowed a device. */
  async function listOf(md, kind) {
    const word = { audioinput: 'Microphone', videoinput: 'Camera', audiooutput: 'Speaker' }[kind];
    try {
      const all = await md.enumerateDevices();
      return all.filter((d) => d.kind === kind && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `${word} ${i + 1}` }));
    } catch { return []; }
  }
  /** The microphones this device has, for a picker. */
  const microphones = (md) => listOf(md, 'audioinput');
  /** The cameras this device has, for a picker. */
  const cameras = (md) => listOf(md, 'videoinput');
  /** Where sound can play (speakers, headphones). Only some browsers can pick one; see canPickSpeaker. */
  const speakers = (md) => listOf(md, 'audiooutput');
  /** Can this browser send call sound to a chosen speaker? (Chrome and Edge can; Safari and Firefox on phones can't.) */
  const canPickSpeaker = () => typeof HTMLMediaElement !== 'undefined' && typeof HTMLMediaElement.prototype.setSinkId === 'function';

  return { AUDIO, CAMERA, kindOf, message, getTrack, acquire, notice, attachTrack, receiveSlots, microphones, cameras, speakers, canPickSpeaker, audioConstraints, videoConstraints };
});
