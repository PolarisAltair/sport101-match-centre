// Sport101 voice client (prototype), shared by the referee and 4th official apps, the pitch hub and the listen page.
// Joins a match's room on our media server (LiveKit) in one of three modes:
//   open    the microphone is live all the time (the referee's lapel mic, through the pitch hub or their phone)
//   ptt     push-to-talk: the microphone is muted unless talk(true) has been called (AR1, AR2, 4th official)
//   listen  hears the room, never sends
// Recordings: open mic in one-minute pieces, each push-to-talk turn as one clip, uploaded to the Match Centre.
'use strict';
(() => {
  // Next to this file, on the website (/voice/) and inside the installed app.
  const LK_SRC = new URL('livekit-client.umd.js', (document.currentScript && document.currentScript.src) || location.href).href;
  let loading;
  const loadLib = () => window.LivekitClient ? Promise.resolve(window.LivekitClient) : (loading ??= new Promise((ok, fail) => {
    const s = document.createElement('script'); s.src = LK_SRC; s.onload = () => ok(window.LivekitClient); s.onerror = () => fail(new Error('Could not load the voice library.'));
    document.head.appendChild(s);
  }));
  const mime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || '';

  /**
   * opts: { info: {url, token, mode, role, name}, upload: (blob, {kind, ms, started}) => Promise, play: true|false,
   *         deviceId?, onChange: (state) => void }
   * Returns a session: { talk(on), leave(), state, setDevice(id) }.
   */
  async function join(opts) {
    const LK = await loadLib();
    const info = opts.info, state = { status: 'connecting', mode: info.mode, talking: false, people: [], speaking: new Set(), level: 0, error: null, uploaded: 0, failed: 0 };
    const changed = () => { try { opts.onChange && opts.onChange(state); } catch (e) { console.warn(e); } };
    const room = new LK.Room({ adaptiveStream: false, dynacast: false, disconnectOnPageLeave: true,
      audioCaptureDefaults: { echoCancellation: info.mode !== 'open', noiseSuppression: true, autoGainControl: true, ...(opts.deviceId ? { deviceId: opts.deviceId } : {}) } });
    const audioEls = new Map();
    const people = () => { state.people = [...room.remoteParticipants.values()].map(p => ({ id: p.identity, name: p.name || p.identity, role: safeMeta(p.metadata).role || '', mode: safeMeta(p.metadata).mode || '' })); changed(); };
    room.on(LK.RoomEvent.TrackSubscribed, (track, _pub, p) => {
      if (track.kind !== 'audio' || opts.play === false) return;
      const el = track.attach(); el.autoplay = true; el.dataset.voice = p.identity; el.style.display = 'none'; document.body.appendChild(el); audioEls.set(track.sid, el);
    });
    room.on(LK.RoomEvent.TrackUnsubscribed, track => { track.detach().forEach(el => el.remove()); audioEls.delete(track.sid); });
    room.on(LK.RoomEvent.ParticipantConnected, people);
    room.on(LK.RoomEvent.ParticipantDisconnected, people);
    room.on(LK.RoomEvent.ActiveSpeakersChanged, list => { state.speaking = new Set(list.map(p => p.identity)); changed(); });
    room.on(LK.RoomEvent.ConnectionStateChanged, s => { state.status = s === 'connected' ? 'connected' : s === 'reconnecting' ? 'reconnecting' : s === 'disconnected' ? 'disconnected' : 'connecting'; changed(); });
    room.on(LK.RoomEvent.AudioPlaybackStatusChanged, () => { state.needsTap = !room.canPlaybackAudio; changed(); });
    try { await room.connect(info.url, info.token); } catch (e) { state.status = 'failed'; state.error = e.message || String(e); changed(); throw e; }
    state.status = 'connected'; people();
    try { await room.startAudio(); } catch {}

    // ---------- Sending ----------
    let micTrack = null;
    async function mic() {
      if (micTrack) return micTrack;
      const pub = await room.localParticipant.setMicrophoneEnabled(true, opts.deviceId ? { deviceId: opts.deviceId } : undefined);
      micTrack = pub && pub.track; return micTrack;
    }
    // Recording the microphone: a MediaRecorder on our own track.
    let rec = null, recStart = 0, chunks = [], cut;
    function startRec(kind) {
      const t = micTrack && micTrack.mediaStreamTrack; if (!t || !window.MediaRecorder) return;
      const type = mime();
      try { rec = new MediaRecorder(new MediaStream([t]), type ? { mimeType: type } : undefined); } catch { rec = null; return; }
      chunks = []; recStart = Date.now();
      const started = new Date(recStart).toISOString(), r = rec;
      r.ondataavailable = e => e.data && e.data.size && chunks.push(e.data);
      r.onstop = () => {
        const blob = new Blob(chunks, { type: (r.mimeType || type || 'audio/webm') });
        const ms = Date.now() - recStart;
        if (blob.size > 1000 && opts.upload) opts.upload(blob, { kind, ms, started }).then(() => { state.uploaded++; changed(); }, () => { state.failed++; changed(); });
      };
      r.start();
    }
    function stopRec() { if (rec && rec.state !== 'inactive') rec.stop(); rec = null; }
    // Level meter for the hub: shows the lapel mic is working.
    let meter;
    function meterOn() {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)(), src = ctx.createMediaStreamSource(new MediaStream([micTrack.mediaStreamTrack]));
        const an = ctx.createAnalyser(); an.fftSize = 512; src.connect(an); const buf = new Uint8Array(an.fftSize);
        meter = setInterval(() => { an.getByteTimeDomainData(buf); let m = 0; for (const v of buf) m = Math.max(m, Math.abs(v - 128)); state.level = m / 128; changed(); }, 200);
      } catch {}
    }

    if (info.mode === 'open') {
      await mic(); meterOn(); startRec('open');
      cut = setInterval(() => { stopRec(); startRec('open'); }, 60_000);   // one-minute pieces: nothing long is lost
    } else if (info.mode === 'ptt') {
      await mic(); await micTrack.mute();
    }

    const session = {
      state, room,
      async talk(on) {
        if (info.mode !== 'ptt' || !micTrack || state.talking === on) return;
        state.talking = on; changed();
        if (on) { await micTrack.unmute(); startRec('ptt'); } else { stopRec(); await micTrack.mute(); }
      },
      async tapToHear() { try { await room.startAudio(); state.needsTap = false; changed(); } catch {} },
      async leave() {
        clearInterval(cut); clearInterval(meter); stopRec();
        try { await room.disconnect(); } catch {}
        for (const el of audioEls.values()) el.remove();
        state.status = 'left'; changed();
      },
    };
    return session;
  }
  const safeMeta = m => { try { return JSON.parse(m || '{}'); } catch { return {}; } };
  async function devices() {
    try { await navigator.mediaDevices.getUserMedia({ audio: true }).then(s => s.getTracks().forEach(t => t.stop())); } catch {}
    try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch { return []; }
  }
  window.Sport101Voice = { join, devices };
})();
