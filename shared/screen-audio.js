/* 大屏音频（三个游戏共用；手机端和控制台不加载）
 * 全部用 WebAudio 现场合成，不下载任何音频文件。
 *
 * 设计：
 *   - 待机 BGM：极轻的四和弦铺底（G–D–Em–C），场馆不至于死寂
 *   - 游戏 BGM：五声音阶（G A B D E）弹拨小调 + 轻木鱼 + 沙锤，100BPM，32 拍循环（约 19 秒）
 *   - 抽奖：2.2 秒军鼓滚奏（音高渐升）→ 一记锣 + 大三和弦（和大屏滚动动画对齐）
 *   - 音效：入场叮、提交哒（限流，不会连成机关枪）、倒计时 3-2-1、换轮 whoosh、揭晓和弦、结束号角
 *   - 总线：master → 压缩器 → 输出，BGM 与 SFX 分轨，避免削波
 *
 * 用法（大屏页调用）：
 *   ScreenAudio.observe({ phase, sub, roundKey, leftSec, joined, activity, drawnAt })
 *   每 100~300ms 调一次即可，模块自己判断该放什么，重复调用不会重复触发。
 */
(() => {
  'use strict';

  const A = {
    ctx: null, master: null, bgmBus: null, sfxBus: null,
    muted: localStorage.getItem('screen.audio.muted') === '1',
    started: false,
    mode: null,              // 'idle' | 'game'
    timer: null,             // BGM 调度定时器
    nextNoteTime: 0,
    step: 0,
    // 观察状态
    lastRoundKey: null,
    lastBeep: null,
    lastJoined: null,
    lastActivity: null,
    lastPhase: null,
    lastSub: null,
    lastDrawnAt: 0,
    lastTickAt: 0,
    lastPingAt: 0,
    endedPlayed: false,
  };

  // ---------- 音乐文件（只有大屏会加载；手机端/控制台不请求这些文件） ----------
  // ⚠️ 用 fetch + decodeAudioData 一次性抓成 AudioBuffer，不用 <audio> 元素：
  //    <audio> 流式加载会占住页面的 HTTP/2 连接，把大屏的 300ms 轮询全部卡住（实测过）。
  // 三个槽位：idle 待机/结束、game 游戏中、draw 抽奖滚动中。
  // 每个槽位是一个歌单：/api/audio/playlist?slot=xxx 返回这一槽位有哪些文件
  //（外部 <数据卷>/audio 优先，其次镜像自带）；播完一首自动接下一首，最后一首接回第一首。
  const SLOTS = ['idle', 'game', 'draw'];
  const FILE_VOL = { idle: 0.34, game: 0.33, draw: 0.5 };
  const ALT_EXTS = ['.webm', '.mp3', '.ogg', '.m4a', '.flac', '.wav'];   // 解码失败时换扩展名再试
  const playlists = {};      // slot -> [url]
  const trackIdx = {};       // slot -> 当前这一首的下标
  const bufs = {};           // url -> AudioBuffer
  const loading = {};        // url -> Promise
  const raw = {};            // url -> ArrayBuffer（页面加载时先抓下来的字节，fetch 不需要用户手势）
  const srcs = {};           // slot -> { src, gain, url }
  let fileActive = null;     // 正在（或即将）放文件的槽位
  let wantSlot = null;       // 当前模式想要的槽位

  function fileReady() { return !!(wantSlot && fileActive === wantSlot); }

  async function loadPlaylists() {
    await Promise.all(SLOTS.map(async (slot) => {
      try {
        const r = await fetch(`/api/audio/playlist?slot=${slot}`, { cache: 'no-store' });
        const j = await r.json();
        if (j && j.ok && Array.isArray(j.tracks)) playlists[slot] = j.tracks;
      } catch { /* 没有歌单 → 这一槽位回落程序化 BGM */ }
    }));
    preloadBytes();
    if (A.started && A.mode) playSlot(A.mode);      // 歌单比点击晚到时，补播当前模式
  }

  function preloadBytes() {
    SLOTS.forEach((slot) => {
      const url = (playlists[slot] || [])[0];
      if (!url || raw[url] || loading[`pre:${url}`]) return;
      loading[`pre:${url}`] = fetch(url, { cache: 'force-cache' })
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((ab) => { if (ab) raw[url] = ab; })
        .catch(() => {});
    });
  }

  function ensureBuffer(url) {
    if (bufs[url]) return Promise.resolve(bufs[url]);
    if (loading[url]) return loading[url];
    loading[url] = (async () => {
      // 先试原地址，再试同一首的其他扩展名（老浏览器解不了 opus 时退回 mp3）
      const base = url.replace(/\.[^./]+$/, '');
      const urls = [url, ...ALT_EXTS.map((e) => base + e).filter((u) => u !== url)];
      for (const u of urls) {
        try {
          let ab = raw[u];
          if (!ab) {
            const r = await fetch(u, { cache: 'force-cache' });
            if (!r.ok) throw new Error('http ' + r.status);
            ab = await r.arrayBuffer();
            raw[u] = ab;
          }
          const copy = ab.slice(0);            // decodeAudioData 会把 buffer 拿走
          const buf = await new Promise((res, rej) => {
            if (!A.ctx) { rej(new Error('no ctx')); return; }
            A.ctx.decodeAudioData(copy, res, rej);
          });
          bufs[url] = buf;
          return buf;
        } catch (e) {
          A.lastErr = `${u}: ${(e && (e.name || '') + ' ' + (e.message || e)) || e}`;
        }
      }
      loading[url] = null;
      return null;
    })();
    return loading[url];
  }

  function fadeOutTrack(slot, dur = 0.6) {
    const t = srcs[slot];
    if (!t) return;
    delete srcs[slot];
    const now2 = A.ctx.currentTime;
    try {
      t.gain.gain.cancelScheduledValues(now2);
      t.gain.gain.setValueAtTime(t.gain.gain.value, now2);
      t.gain.gain.linearRampToValueAtTime(0, now2 + dur);
      t.src.stop(now2 + dur + 0.05);
    } catch { /* */ }
  }

  function stopAllFiles() {
    Object.keys(srcs).forEach((k) => fadeOutTrack(k, 0.5));
    fileActive = null;
  }

  // 只留「各槽位正在放的 + 下一首」，其余解码好的丢掉，免得歌单长了吃内存
  function pruneBuffers() {
    const keep = new Set();
    SLOTS.forEach((slot) => {
      const list = playlists[slot] || [];
      if (!list.length) return;
      const i = (trackIdx[slot] || 0) % list.length;
      keep.add(list[i]);
      keep.add(list[(i + 1) % list.length]);
      if (srcs[slot]) keep.add(srcs[slot].url);
    });
    Object.keys(bufs).forEach((u) => { if (!keep.has(u)) { delete bufs[u]; delete raw[u]; } });
  }

  async function playSlot(slot) {
    const list = playlists[slot];
    if (!list || !list.length || !A.ctx) {      // 这一槽位没有音乐文件 → 程序化兜底
      if (fileActive) stopAllFiles();
      return false;
    }
    if (fileActive === slot && srcs[slot]) return true;
    const i = (trackIdx[slot] || 0) % list.length;
    const url = list[i];
    const buf = await ensureBuffer(url);
    if (!buf || !A.ctx) { if (fileActive) stopAllFiles(); return false; }
    if (wantSlot !== slot) return false;                       // 解码期间模式又变了
    if (fileActive === slot && srcs[slot]) return true;
    Object.keys(srcs).forEach((k) => { if (k !== slot) fadeOutTrack(k, 0.6); });
    const now2 = A.ctx.currentTime;
    const gain = A.ctx.createGain();
    gain.gain.value = 0;
    gain.connect(A.master);
    const src = A.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false;                                          // 播完接下一首（歌单循环）
    src.connect(gain);
    src.onended = () => {
      if (!srcs[slot] || srcs[slot].src !== src) return;       // 已被淡出/切走
      delete srcs[slot];
      trackIdx[slot] = (i + 1) % list.length;
      playSlot(slot);
    };
    src.start(now2);
    gain.gain.linearRampToValueAtTime(FILE_VOL[slot] || 0.4, now2 + 0.9);
    srcs[slot] = { src, gain, url };
    fileActive = slot;
    trackIdx[slot] = i;
    const next = list[(i + 1) % list.length];
    if (next && next !== url) ensureBuffer(next);              // 预抓下一首
    pruneBuffers();
    return true;
  }

  const PENTA = [0, 2, 4, 7, 9];                 // 大调五声音阶（半音偏移）
  const hz = (semi, base) => base * Math.pow(2, semi / 12);
  const G2 = 98.0, G3 = 196.0, D4 = 293.66, E4 = 329.63, G4 = 392.0, A4 = 440.0, B4 = 493.88, D5 = 587.33, E5 = 659.25, G5 = 783.99;

  // ---------- 底层 ----------
  function init() {
    if (A.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    A.ctx = new Ctx();
    A.master = A.ctx.createGain();
    A.master.gain.value = 0;
    const comp = A.ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 6;
    comp.attack.value = 0.006; comp.release.value = 0.22;
    A.master.connect(comp); comp.connect(A.ctx.destination);

    A.bgmBus = A.ctx.createGain(); A.bgmBus.gain.value = 0.85; A.bgmBus.connect(A.master);
    A.sfxBus = A.ctx.createGain(); A.sfxBus.gain.value = 0.9; A.sfxBus.connect(A.master);
  }

  function unlock() {
    init();
    if (!A.ctx) return;
    if (A.ctx.state === 'suspended') A.ctx.resume();
    A.master.gain.cancelScheduledValues(A.ctx.currentTime);
    A.master.gain.linearRampToValueAtTime(A.muted ? 0 : 0.55, A.ctx.currentTime + 0.6);
    A.started = true;
    if (!A.mode) setMode('idle');
    else { wantSlot = A.mode; playSlot(A.mode); }
  }

  // ---------- 音色 ----------
  function tone(freq, t, dur, { type = 'triangle', gain = 0.2, bus = A.bgmBus, detune = 0, attack = 0.012, lp = 0 } = {}) {
    const o = A.ctx.createOscillator();
    o.type = type; o.frequency.value = freq; o.detune.value = detune;
    const g = A.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let node = o;
    if (lp) {
      const f = A.ctx.createBiquadFilter();
      f.type = 'lowpass'; f.frequency.value = lp;
      o.connect(f); node = f;
    }
    node.connect(g); g.connect(bus);
    o.start(t); o.stop(t + dur + 0.06);
  }

  let noiseBuf = null;
  function noiseSource() {
    if (!noiseBuf) {
      const len = Math.floor(A.ctx.sampleRate * 1.2);
      noiseBuf = A.ctx.createBuffer(1, len, A.ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i += 1) d[i] = Math.random() * 2 - 1;
    }
    const s = A.ctx.createBufferSource();
    s.buffer = noiseBuf;
    return s;
  }

  function noiseHit(t, dur, gain, { freq = 2200, q = 1.2, bus = A.sfxBus, type = 'bandpass', sweepTo = 0 } = {}) {
    const s = noiseSource();
    const f = A.ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    const g = A.ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(bus);
    s.start(t); s.stop(t + dur + 0.05);
  }

  // ---------- BGM ----------
  // 待机：四和弦铺底
  const PAD = [
    [G3, B4, D5], [293.66, 440.0, 587.33], [329.63, 493.88, 659.25], [261.63, 392.0, 523.25],
  ];
  let padIdx = 0;

  // 游戏：32 拍循环（G 五声）
  const BEAT = 0.6;                       // 100 BPM
  const MELODY = [
    // [拍, 频率, 时值(拍)]
    [0, G4, 1], [1, B4, 1], [2, D5, 1.5], [3.5, B4, 0.5],
    [4, A4, 1], [5, G4, 1], [6, E4, 2],
    [8, D4, 1], [9, E4, 1], [10, G4, 1.5], [11.5, A4, 0.5],
    [12, B4, 1], [13, G4, 1], [14, E4, 2],
    [16, G5, 1], [17, E5, 1], [18, D5, 1.5], [19.5, B4, 0.5],
    [20, A4, 1], [21, B4, 1], [22, D5, 2],
    [24, E5, 1], [25, D5, 1], [26, B4, 1.5], [27.5, A4, 0.5],
    [28, G4, 1], [29, E4, 1], [30, D4, 2],
  ];
  const BASS = [
    [0, G2], [4, D4 / 2], [8, G2], [12, E4 / 2],
    [16, G2], [20, D4 / 2], [24, 261.63 / 2], [28, D4 / 2],
  ];

  function scheduleBar(t0) {
    if (A.mode === 'idle') {
      // 待机：一个和弦撑 8 拍，很轻
      const chord = PAD[padIdx % PAD.length];
      padIdx += 1;
      chord.forEach((f, i) => tone(f, t0, BEAT * 8.4, { type: 'sine', gain: 0.055 - i * 0.009, attack: 0.9 }));
      tone(chord[0] / 2, t0, BEAT * 8.4, { type: 'sine', gain: 0.06, attack: 1.1 });
      return BEAT * 8;
    }
    // 游戏：一小节 4 拍
    const barStart = A.step * 4;
    MELODY.forEach(([beat, f, dur]) => {
      if (beat >= barStart && beat < barStart + 4) {
        const t = t0 + (beat - barStart) * BEAT;
        tone(f, t, dur * BEAT * 1.05, { type: 'triangle', gain: 0.19, attack: 0.006, lp: 2600 });
        tone(f * 2, t, dur * BEAT * 0.5, { type: 'sine', gain: 0.045, attack: 0.004 });   // 泛音，更清亮
      }
    });
    BASS.forEach(([beat, f]) => {
      if (beat >= barStart && beat < barStart + 4) {
        const t = t0 + (beat - barStart) * BEAT;
        tone(f, t, BEAT * 1.8, { type: 'sine', gain: 0.15, attack: 0.02, lp: 600 });
      }
    });
    // 轻木鱼 + 沙锤
    for (let b = 0; b < 4; b += 1) {
      const t = t0 + b * BEAT;
      if (b % 2 === 1) noiseHit(t, 0.05, 0.06, { freq: 1500, q: 3, bus: A.bgmBus });     // 木鱼
      noiseHit(t + BEAT / 2, 0.04, 0.028, { freq: 6500, q: 1.2, bus: A.bgmBus });        // 沙锤
    }
    return BEAT * 4;
  }

  function setMode(mode) {
    if (A.mode === mode) return;
    A.mode = mode;
    A.step = 0;
    padIdx = 0;
    if (!A.ctx) return;
    wantSlot = mode;
    playSlot(mode);                                   // 有歌单就放文件，没有就用下面的程序化 BGM
    A.nextNoteTime = A.ctx.currentTime + 0.12;
    if (!A.timer) {
      A.timer = setInterval(() => {
        if (!A.ctx || A.ctx.state === 'suspended') return;
        if (fileReady()) return;                      // 音乐文件在放 → 停掉合成的 BGM（合成的仍当兜底）
        const horizon = A.ctx.currentTime + 1.2;
        let guard = 0;
        while (A.nextNoteTime < horizon && guard < 8) {
          const dur = scheduleBar(A.nextNoteTime);
          A.nextNoteTime += dur;
          if (A.mode === 'game') A.step += 1;
          guard += 1;
        }
      }, 400);
    }
  }

  // ---------- 音效 ----------
  const sfx = {
    ping() {            // 有人入场
      const t = A.ctx.currentTime;
      tone(880, t, 0.35, { type: 'sine', gain: 0.1, bus: A.sfxBus });
      tone(1320, t, 0.22, { type: 'sine', gain: 0.045, bus: A.sfxBus });
    },
    tick() {            // 有人提交（很轻，限流）
      const t = A.ctx.currentTime;
      noiseHit(t, 0.045, 0.03, { freq: 1800, q: 2.5, bus: A.sfxBus });
    },
    beep() {            // 倒计时
      const t = A.ctx.currentTime;
      tone(720, t, 0.11, { type: 'square', gain: 0.055, bus: A.sfxBus, lp: 2400 });
    },
    whoosh() {          // 换轮 / 换题
      const t = A.ctx.currentTime;
      noiseHit(t, 0.5, 0.12, { freq: 380, q: 0.9, bus: A.sfxBus, sweepTo: 3200 });
    },
    reveal() {          // 揭晓
      const t = A.ctx.currentTime;
      [392.0, 493.88, 587.33].forEach((f, i) => tone(f, t + i * 0.03, 0.55, { type: 'triangle', gain: 0.11, bus: A.sfxBus }));
      noiseHit(t, 0.3, 0.05, { freq: 5200, q: 1, bus: A.sfxBus });
    },
    fanfare() {         // 全场结束
      const t = A.ctx.currentTime;
      [392.0, 493.88, 587.33, 783.99].forEach((f, i) => tone(f, t + i * 0.12, 0.7, { type: 'triangle', gain: 0.13, bus: A.sfxBus }));
      noiseHit(t + 0.48, 1.4, 0.09, { freq: 1200, q: 0.7, bus: A.sfxBus });
      tone(98, t + 0.48, 1.6, { type: 'sine', gain: 0.14, bus: A.sfxBus });
    },
    // 抽中那一下：锣 + 亮和弦（滚动本身由抽奖 BGM 或下面的鼓点循环负责）
    hit() {
      const t = A.ctx.currentTime;
      noiseHit(t, 1.8, 0.17, { freq: 900, q: 0.6, bus: A.sfxBus });
      [261.63, 329.63, 392.0, 523.25].forEach((f, i) => tone(f, t + i * 0.02, 1.5, { type: 'triangle', gain: 0.1, bus: A.sfxBus }));
      tone(65.4, t, 1.8, { type: 'sine', gain: 0.2, bus: A.sfxBus });
    },
  };

  // 没有抽奖音乐文件时的兜底：滚动的鼓点循环
  let rollLoopTimer = null;
  function rollLoopStart() {
    if (rollLoopTimer) return;
    rollLoopTimer = setInterval(() => {
      if (!A.ctx) return;
      const t = A.ctx.currentTime;
      noiseHit(t, 0.05, 0.05, { freq: 2600, q: 1.6, bus: A.sfxBus });
      if (Math.random() < 0.3) tone(220 + Math.random() * 60, t, 0.1, { type: 'sine', gain: 0.06, bus: A.sfxBus });
    }, 62);
  }
  function rollLoopStop() { clearInterval(rollLoopTimer); rollLoopTimer = null; }

  // ---------- 对外：观察游戏状态 ----------
  function observe(s) {
    if (!A.started || !A.ctx) return;
    const now = performance.now();

    // BGM 模式：抽奖滚动中优先用 draw 槽位
    const drawing = !!s.drawingAt;
    const playing = s.phase === 'playing' || s.phase === 'voting';
    setMode(drawing ? 'draw' : (playing ? 'game' : 'idle'));

    // 换轮 / 换题
    if (s.roundKey !== undefined && s.roundKey !== A.lastRoundKey) {
      if (A.lastRoundKey !== null && s.roundKey !== null) sfx.whoosh();
      A.lastRoundKey = s.roundKey;
    }

    // 倒计时 3-2-1
    if (typeof s.leftSec === 'number' && s.leftSec > 0 && s.leftSec <= 3) {
      const n = Math.ceil(s.leftSec);
      if (n !== A.lastBeep) { A.lastBeep = n; sfx.beep(); }
    } else if (s.leftSec === null) {
      A.lastBeep = null;
    }

    // 入场叮
    if (typeof s.joined === 'number') {
      if (A.lastJoined === null) A.lastJoined = s.joined;
      else if (s.joined > A.lastJoined) {
        if (now - A.lastPingAt > 260) { A.lastPingAt = now; sfx.ping(); }
        A.lastJoined = s.joined;
      } else A.lastJoined = s.joined;
    }

    // 提交哒（限流）
    if (typeof s.activity === 'number') {
      if (A.lastActivity === null) A.lastActivity = s.activity;
      else if (s.activity > A.lastActivity) {
        if (now - A.lastTickAt > 210) { A.lastTickAt = now; sfx.tick(); }
        A.lastActivity = s.activity;
      } else A.lastActivity = s.activity;
    }

    // 进入揭晓
    if (s.sub === 'reveal' && A.lastSub !== 'reveal') sfx.reveal();
    A.lastSub = s.sub || null;

    // 抽奖：滚动中 →（主持人喊停）→ 抽中那一下；取消滚动不出声
    if (drawing) {
      A.drawActive = true;
      if (!fileReady()) rollLoopStart();          // 没有抽奖音乐文件 → 合成的鼓点顶着
    } else {
      rollLoopStop();
      A.drawActive = false;
      if (s.drawnAt && s.drawnAt !== A.lastDrawnAt) {
        A.lastDrawnAt = s.drawnAt;
        sfx.hit();
      }
    }

    // 结束号角（只放一次）
    if (s.phase === 'ended' && A.lastPhase !== 'ended' && !A.endedPlayed) {
      A.endedPlayed = true;
      sfx.fanfare();
    }
    if (s.phase !== 'ended' && s.phase !== null) A.endedPlayed = false;
    A.lastPhase = s.phase || null;
  }

  // ---------- 声音开关按钮 ----------
  function mountButton() {
    const style = document.createElement('style');
    style.textContent = `
      #auBtn {
        position: fixed; left: 1.2vw; bottom: 1.2vh; z-index: 60;
        display: flex; align-items: center; gap: 0.5em;
        font: 500 1.5vh/1 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        padding: 0.9vh 1.1vw; border-radius: 999px; cursor: pointer;
        color: #ffd45e; background: rgba(30, 8, 8, 0.82);
        border: 1px solid rgba(255, 212, 94, 0.55);
        box-shadow: 0 0 2vh rgba(255, 190, 60, 0.28);
        opacity: 0.92; transition: opacity 0.35s, background 0.2s;
        user-select: none;
      }
      #auBtn:hover { background: rgba(255, 212, 94, 0.25); opacity: 1; }
      #auBtn.idle:not(.needs-unlock) { opacity: 0; }
      #auBtn svg { width: 1.6vh; height: 1.6vh; display: block; }
    `;
    document.head.appendChild(style);

    const ICON_ON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9h3l4-3v12l-4-3H4z"/><path d="M16 8.5a5 5 0 010 7"/><path d="M19 6a8.5 8.5 0 010 12"/></svg>';
    const ICON_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9h3l4-3v12l-4-3H4z"/><path d="M17 9l4 6M21 9l-4 6"/></svg>';

    const btn = document.createElement('button');
    btn.id = 'auBtn';
    btn.type = 'button';
    document.body.appendChild(btn);

    function paint() {
      const on = A.started && !A.muted;
      const label = A.started ? (on ? '音乐开' : '音乐关') : '开启声音';
      btn.classList.toggle('needs-unlock', !A.started);
      btn.innerHTML = (on ? ICON_ON : ICON_OFF) + `<span>${label}</span>`;
      btn.title = on ? '静音' : '开启声音';
    }

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!A.started) { A.muted = false; localStorage.setItem('screen.audio.muted', '0'); unlock(); paint(); return; }
      A.muted = !A.muted;
      localStorage.setItem('screen.audio.muted', A.muted ? '1' : '0');
      A.master.gain.cancelScheduledValues(A.ctx.currentTime);
      A.master.gain.linearRampToValueAtTime(A.muted ? 0 : 0.55, A.ctx.currentTime + 0.25);
      paint();
    });

    // 浏览器禁止自动播放：任何一次点击/按键都解锁
    const onceUnlock = () => { if (!A.started) { unlock(); paint(); } };
    document.addEventListener('pointerdown', onceUnlock, { once: false });
    document.addEventListener('keydown', onceUnlock, { once: false });

    let idleTimer = null;
    const wake = () => {
      btn.classList.remove('idle');
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => btn.classList.add('idle'), 2600);
    };
    document.addEventListener('mousemove', wake);
    document.addEventListener('touchstart', wake, { passive: true });

    paint();
    wake();

  }

  window.ScreenAudio = {
    observe,
    unlock,
    get ctx() { return A.ctx; },
    get master() { return A.master; },
    get tracks() {
      const out = {};
      SLOTS.forEach((slot) => {
        const t = srcs[slot];
        out[slot] = {
          list: playlists[slot] || null,
          idx: trackIdx[slot] || 0,
          playing: !!t,
          url: t ? t.url : null,
          vol: t ? +t.gain.gain.value.toFixed(3) : 0,
        };
      });
      return { active: fileActive, want: wantSlot, mode: A.mode, tracks: out, err: A.lastErr || null, preloaded: Object.keys(raw) };
    },
    setMuted(v) { A.muted = !!v; localStorage.setItem('screen.audio.muted', A.muted ? '1' : '0'); },
    get state() { return { started: A.started, muted: A.muted, mode: A.mode }; },
    sfx: (name) => { if (A.ctx && sfx[name]) sfx[name](); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { mountButton(); loadPlaylists(); });
  else { mountButton(); loadPlaylists(); }
})();
