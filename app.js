'use strict';

/* =========================================================================
   Morse Code Trainer
   Plain JavaScript, no dependencies. Audio is synthesised with Web Audio.
   ========================================================================= */

// ---------- Morse tables ----------
const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....',
  I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.',
  Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-',
  Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-',
  5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
  '.': '.-.-.-', ',': '--..--', '?': '..--..', "'": '.----.', '!': '-.-.--',
  '/': '-..-.', '(': '-.--.', ')': '-.--.-', '&': '.-...', ':': '---...',
  ';': '-.-.-.', '=': '-...-', '+': '.-.-.', '-': '-....-', '_': '..--.-',
  '"': '.-..-.', '$': '...-..-', '@': '.--.-.',
};
const REVERSE = Object.fromEntries(Object.entries(MORSE).map(([k, v]) => [v, k]));

// Koch order (as used by LCWO and most Koch trainers)
const KOCH = 'KMRSUAPTLOWI.NJEF0Y,VG5/Q9ZH38B?427C1D6X'.split('');

const WORDS = (
  'THE AND FOR ARE BUT NOT YOU ALL ANY CAN HAD HER WAS ONE OUR OUT DAY GET HAS HIM HIS HOW MAN NEW NOW OLD SEE TWO WAY WHO ' +
  'BOY DID ITS LET PUT SAY SHE TOO USE CAT DOG SUN RUN FUN SIT TOP MAP POT RAT MAT TAP PAT SIP TIP LIP ' +
  'ABOUT AFTER AGAIN BELOW COULD EVERY FIRST FOUND GREAT HOUSE LARGE LEARN NEVER OTHER PLACE PLANT POINT RIGHT SMALL ' +
  'SOUND SPELL STILL STUDY THEIR THERE THESE THING THINK THREE WATER WHERE WHICH WORLD WOULD WRITE RADIO SIGNAL ' +
  'MORSE CODE KEY TONE TIME WORK MAKE LIKE LONG LOOK MORE PART OVER SOME TAKE THAN THEM WELL WERE WHAT WHEN WILL ' +
  'WITH YOUR FROM HAVE THIS THAT ROOM STAR MOON SHIP SAIL WAVE WIND RAIN SNOW FIRE TREE ROAD TRAIN PILOT ' +
  'CQ DE QTH QSL QRZ QRM QSB RST TNX FB OM YL ANT RIG WX HR UR ES SOS PSE AGN'
).split(' ');

// ---------- Persistence ----------
const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem('morse.' + key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem('morse.' + key, JSON.stringify(value)); } catch { /* storage unavailable */ }
  },
};

const DEFAULTS = { wpm: 20, fwpm: 10, freq: 600, volume: 0.6, sendWpm: 12, sendInput: 'key', sendSet: 'words', showGuide: true, trainerSet: 'letters', trainerShuffle: false, sentenceSet: 'everyday', kochLevel: 2, listenMode: 'char' };
const settings = { ...DEFAULTS, ...store.get('settings', {}) };
const saveSettings = () => store.set('settings', settings);

// stats[char] = last 20 copy results (true/false)
const stats = store.get('stats', {});
const saveStats = () => store.set('stats', stats);

const $ = (sel) => document.querySelector(sel);

// ---------- Timing (PARIS standard + Farnsworth spacing) ----------
function timing(wpm = settings.wpm, fwpm = settings.fwpm) {
  const dit = 1.2 / wpm;
  let charGap = 3 * dit;
  let wordGap = 7 * dit;
  const eff = Math.min(fwpm, wpm);
  if (eff < wpm) {
    // ARRL Farnsworth formula: total extra delay spread over 19 gap units per PARIS
    const ta = (60 * wpm - 37.2 * eff) / (wpm * eff);
    charGap = (3 * ta) / 19;
    wordGap = (7 * ta) / 19;
  }
  return { dit, charGap, wordGap };
}

// ---------- Audio ----------
let ctx = null;
let master = null;
let playback = null; // currently scheduled playback
let keyOsc = null;
let keyGain = null;
let keyIsDown = false;

// Ask for a "playback" audio session so iPhones play sound even in silent mode (Safari 17+).
// Set it once only: changing the session while sound is running can interrupt it.
function preferPlaybackSession() {
  try {
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
  } catch { /* unsupported */ }
}
preferPlaybackSession();

// Older iOS: playing an <audio> element once (silent clip) moves the page into the playback category
let mediaUnlocked = false;
function unlockMediaElement() {
  if (mediaUnlocked || navigator.audioSession) return;
  mediaUnlocked = true;
  const rate = 8000;
  const samples = 800;
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples * 2, true);
  const el = new Audio(URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })));
  el.setAttribute('playsinline', '');
  el.play().catch(() => { mediaUnlocked = false; });
}

function createContext() {
  ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  master = ctx.createGain();
  master.connect(ctx.destination);
  keyOsc = null; // the key's sidetone belonged to the old context
  keyGain = null;
  ctx.onstatechange = () => { if (ctx.state === 'running') $('#soundToast').hidden = true; };
}

function audio() {
  if (!ctx) preferPlaybackSession();
  unlockMediaElement();
  if (!ctx || ctx.state === 'closed') {
    createContext();
  } else if (ctx.state !== 'running' && ctx.resumeTriedAt && performance.now() - ctx.resumeTriedAt > 300) {
    // iPhones can leave audio stuck ("interrupted") after a call, Siri, locking the phone or
    // switching apps, and resuming never works. If an earlier resume didn't take, start afresh.
    stop();
    try { ctx.close(); } catch { /* already closed */ }
    createContext();
  }
  if (ctx.state !== 'running') {
    ctx.resumeTriedAt = ctx.resumeTriedAt || performance.now();
    ctx.resume().catch(() => {});
  }
  master.gain.value = settings.volume;
  checkSoundSoon();
  return ctx;
}

// Coming back to the page: try to wake the audio (the next tap rebuilds it if this fails)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
});

// Browsers only allow sound after a tap/click/key press: unlock on the first one
['pointerdown', 'keydown', 'touchend'].forEach((type) =>
  document.addEventListener(type, () => { if (!ctx || ctx.state !== 'running') audio(); }, { capture: true, passive: true }));

// If the audio engine is still blocked, say so instead of failing silently
let soundCheckTimer = 0;
function checkSoundSoon() {
  clearTimeout(soundCheckTimer);
  soundCheckTimer = setTimeout(() => {
    const blocked = ctx && ctx.state !== 'running';
    $('#soundToast').hidden = !blocked;
  }, 600);
}

const normalizeText = (text) => text.toUpperCase().replace(/\s+/g, ' ').trim();

/**
 * Play text as Morse. Resolves true when it finishes, false if stopped early.
 * onChar(index) fires as each character of the normalised text starts.
 */
function play(text, { onChar, onSymbol } = {}) {
  stop();
  const c = audio();
  const { dit, charGap, wordGap } = timing();
  const chars = [...normalizeText(text)];

  const osc = c.createOscillator();
  osc.type = 'sine';
  osc.frequency.value = settings.freq;
  const gain = c.createGain();
  gain.gain.value = 0;
  osc.connect(gain).connect(master);

  const ramp = 0.005; // short attack/release so tones don't click
  const start = c.currentTime + 0.06;
  let t = start;
  const starts = [];
  const intervals = [];
  const symbols = []; // { time, end, ci, si } for onSymbol

  chars.forEach((ch, i) => {
    if (ch === ' ') { t += wordGap - charGap; return; }
    const code = MORSE[ch];
    if (!code) return;
    starts.push({ time: t, index: i });
    [...code].forEach((sym, j) => {
      const len = sym === '.' ? dit : 3 * dit;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(1, t + ramp);
      gain.gain.setValueAtTime(1, t + len - ramp);
      gain.gain.linearRampToValueAtTime(0, t + len);
      intervals.push([t, t + len]);
      symbols.push({ time: t, end: t + len, ci: i, si: j });
      t += len;
      if (j < code.length - 1) t += dit;
    });
    t += charGap;
  });

  return new Promise((resolve) => {
    const pb = { osc, gain, intervals, timers: [], resolve, done: false };
    playback = pb;
    const at = (time) => Math.max(0, (time - c.currentTime) * 1000);
    if (onChar) {
      for (const s of starts) pb.timers.push(setTimeout(() => onChar(s.index), at(s.time)));
    }
    if (onSymbol) { // (character index, symbol index, sounding?)
      for (const s of symbols) {
        pb.timers.push(setTimeout(() => onSymbol(s.ci, s.si, true), at(s.time)));
        pb.timers.push(setTimeout(() => onSymbol(s.ci, s.si, false), at(s.end)));
      }
    }
    osc.onended = () => finish(pb, true);
    osc.start(start);
    // Stop right after the last tone instead of waiting out the trailing gap
    const lastTone = intervals.length ? intervals[intervals.length - 1][1] : start;
    osc.stop(lastTone + 0.02);
  });
}

function finish(pb, completed) {
  if (pb.done) return;
  pb.done = true;
  pb.timers.forEach(clearTimeout);
  if (playback === pb) playback = null;
  pb.resolve(completed);
}

function stop() {
  const pb = playback;
  if (!pb) return;
  try {
    pb.gain.gain.cancelScheduledValues(0);
    pb.gain.gain.setValueAtTime(0, ctx.currentTime);
    pb.osc.onended = null;
    pb.osc.stop();
  } catch { /* already stopped */ }
  finish(pb, false);
}

// Sidetone for the sending key
function toneOn() {
  const c = audio();
  if (!keyOsc) {
    keyOsc = c.createOscillator();
    keyGain = c.createGain();
    keyGain.gain.value = 0;
    keyOsc.connect(keyGain).connect(master);
    keyOsc.start();
  }
  keyOsc.frequency.value = settings.freq;
  const t = c.currentTime;
  keyGain.gain.cancelScheduledValues(t);
  keyGain.gain.setTargetAtTime(1, t, 0.003);
}
function toneOff() {
  if (!keyGain) return;
  const t = ctx.currentTime;
  keyGain.gain.cancelScheduledValues(t);
  keyGain.gain.setTargetAtTime(0, t, 0.003);
}

// Signal lamp: lights whenever a tone is sounding
const lamp = $('#lamp');
(function lampLoop() {
  let on = keyIsDown;
  if (!on && playback && ctx) {
    const now = ctx.currentTime;
    on = playback.intervals.some(([a, b]) => now >= a && now < b);
  }
  lamp.classList.toggle('on', on);
  requestAnimationFrame(lampLoop);
})();

// ---------- Small DOM helpers ----------
function codeEl(code) {
  const el = document.createElement('span');
  el.className = 'code';
  el.setAttribute('aria-label', code.replace(/\./g, 'dit ').replace(/-/g, 'dah ').trim());
  // Width of the pattern in dit-units, so CSS can shrink long codes to fit their box
  const units = [...code].reduce((sum, s) => sum + (s === '.' ? 1 : 2.75), 0) + 0.5 * (code.length - 1);
  el.style.setProperty('--units', units.toFixed(2));
  for (const sym of code) {
    const i = document.createElement('i');
    i.className = sym === '.' ? 'dit' : 'dah';
    el.append(i);
  }
  return el;
}

const accuracy = (ch) => {
  const h = stats[ch] || [];
  return h.length ? h.filter(Boolean).length / h.length : null;
};

function recordStat(ch, ok) {
  const h = (stats[ch] = stats[ch] || []);
  h.push(ok);
  if (h.length > 20) h.shift();
  saveStats();
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------- Tabs ----------
const tabButtons = [...document.querySelectorAll('.tabs button')];
let activeTab = 'learn';

function showTab(name) {
  if (!document.getElementById('tab-' + name)) name = 'learn';
  if (activeTab === 'listen' && name !== 'listen') listenStop();
  Object.values(senders).forEach((s) => s.keyUp());
  stop();
  activeTab = name;
  for (const b of tabButtons) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'tab-' + name;
  if (name === 'learn') renderChart();
  if (name === 'send') senders.send.newTarget();
  if (name === 'trainer') {
    if (senders.trainer.target) senders.trainer.demo();
    else senders.trainer.newTarget();
  }
  if (name === 'sentence' && !senders.sentence.target) senders.sentence.newTarget();
  if (name === 'sentence') renderWpmBoard();
  if (name === 'translate') translate();
  history.replaceState(null, '', '#' + name);
}
tabButtons.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------- Settings panel ----------
const settingsBtn = $('#settingsBtn');
const settingsPanel = $('#settings');
function setSettingsOpen(open) {
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
}
settingsBtn.addEventListener('click', () => setSettingsOpen(settingsPanel.hidden));
$('#settingsClose').addEventListener('click', () => setSettingsOpen(false));
// The panel floats over the page: tap outside it or press Esc to close
document.addEventListener('pointerdown', (e) => {
  if (!settingsPanel.hidden && !settingsPanel.contains(e.target) && !settingsBtn.contains(e.target)) setSettingsOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !settingsPanel.hidden) setSettingsOpen(false);
});

const sliders = {
  wpm: { el: $('#wpm'), out: $('#wpmOut'), fmt: (v) => `${v} WPM` },
  fwpm: { el: $('#fwpm'), out: $('#fwpmOut'), fmt: (v) => (v >= settings.wpm ? 'same' : `${v} WPM`) },
  freq: { el: $('#freq'), out: $('#freqOut'), fmt: (v) => `${v} Hz` },
  volume: { el: $('#volume'), out: $('#volOut'), fmt: (v) => `${Math.round(v * 100)}%` },
};

function syncSliders() {
  for (const [key, s] of Object.entries(sliders)) {
    s.el.value = settings[key];
    s.out.textContent = s.fmt(Number(settings[key]));
  }
}
for (const [key, s] of Object.entries(sliders)) {
  s.el.addEventListener('input', () => {
    settings[key] = Number(s.el.value);
    if (key === 'wpm' && settings.fwpm > settings.wpm) settings.fwpm = settings.wpm;
    if (key === 'fwpm' && settings.fwpm > settings.wpm) settings.fwpm = settings.wpm;
    if (key === 'volume' && master) master.gain.value = settings.volume;
    syncSliders();
    saveSettings();
  });
}
syncSliders();
$('#testSound').addEventListener('click', () => play('PARIS'));

// ---------- LEARN ----------
const groups = {
  chartLetters: Object.keys(MORSE).filter((c) => /[A-Z]/.test(c)),
  chartNumbers: Object.keys(MORSE).filter((c) => /[0-9]/.test(c)).sort(),
  chartPunct: Object.keys(MORSE).filter((c) => !/[A-Z0-9]/.test(c)),
};
const cards = {};

function buildChart() {
  for (const [id, chars] of Object.entries(groups)) {
    const wrap = document.getElementById(id);
    for (const ch of chars) {
      const card = document.createElement('button');
      card.className = 'card';
      card.setAttribute('aria-label', `Play ${ch}`);
      const big = document.createElement('span');
      big.className = 'ch';
      big.textContent = ch;
      const bar = document.createElement('span');
      bar.className = 'mastery';
      card.append(big, codeEl(MORSE[ch]), bar);
      card.addEventListener('click', async () => {
        document.querySelectorAll('.card.playing').forEach((c) => c.classList.remove('playing'));
        card.classList.add('playing');
        await play(ch);
        card.classList.remove('playing');
      });
      cards[ch] = { card, bar };
      wrap.append(card);
    }
  }
}

function renderChart() {
  for (const [ch, { bar, card }] of Object.entries(cards)) {
    const acc = accuracy(ch);
    bar.style.width = acc === null ? '0' : `${Math.round(acc * 100)}%`;
    card.title = acc === null ? 'Not practised yet' : `Copy accuracy: ${Math.round(acc * 100)}% (last ${stats[ch].length})`;
  }
}

// ---------- LISTEN ----------
const L = {
  running: false,
  state: 'idle', // idle | playing | awaiting | feedback
  current: '',
  token: 0, // bumps on every stop so stale async steps bail out
  right: 0,
  total: 0,
  streak: 0,
  recent: [],
};

const kochInput = $('#kochLevel');
const modeSelect = $('#listenMode');
const display = $('#listenDisplay');
const sub = $('#listenSub');
const groupForm = $('#groupForm');
const groupInput = $('#groupInput');
const startBtn = $('#listenStart');
const replayBtn = $('#listenReplay');
const stopBtn = $('#listenStop');

kochInput.max = KOCH.length;
kochInput.value = settings.kochLevel;
modeSelect.value = settings.listenMode;

const activeSet = () => KOCH.slice(0, settings.kochLevel);

function renderCharset() {
  const wrap = $('#charset');
  wrap.replaceChildren();
  activeSet().forEach((ch, i, arr) => {
    const s = document.createElement('span');
    s.textContent = ch;
    if (i === arr.length - 1) { s.className = 'newest'; s.title = 'Newest character'; }
    wrap.append(s);
  });
  renderPad();
}

// Tap-to-answer buttons for single-character mode (phones have no keyboard up)
function renderPad() {
  const pad = $('#listenPad');
  const show = L.running && settings.listenMode === 'char';
  pad.hidden = !show;
  if (!show) return;
  pad.replaceChildren();
  for (const ch of activeSet()) {
    const b = el('button', 'choice', ch);
    b.type = 'button';
    b.addEventListener('click', () => {
      if (L.state === 'playing' || L.state === 'awaiting') answerChar(ch);
    });
    pad.append(b);
  }
}

kochInput.addEventListener('change', () => {
  const v = Math.max(2, Math.min(KOCH.length, Math.round(Number(kochInput.value) || 2)));
  kochInput.value = v;
  settings.kochLevel = v;
  saveSettings();
  L.recent = [];
  renderCharset();
  updateLevelUp();
});
modeSelect.addEventListener('change', () => {
  settings.listenMode = modeSelect.value;
  saveSettings();
  if (L.running) { listenStop(); listenStart(); }
});

// Weighted pick: weak, new and newest characters come up more often
function pickChar(set) {
  const weights = set.map((ch, i) => {
    const acc = accuracy(ch);
    const n = (stats[ch] || []).length;
    let w = 1 + (1 - (acc ?? 0)) * 3;
    if (n < 5) w += 1.5;
    if (i === set.length - 1) w += 1;
    return w;
  });
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < set.length; i++) {
    r -= weights[i];
    if (r <= 0) return set[i];
  }
  return set[set.length - 1];
}

function makeItem() {
  const set = activeSet();
  if (settings.listenMode === 'char') return pickChar(set);
  if (settings.listenMode === 'group') return Array.from({ length: 5 }, () => pickChar(set)).join('');
  const allowed = new Set(set);
  let pool = WORDS.filter((w) => [...w].every((c) => allowed.has(c)));
  if (pool.length < 5) pool = WORDS; // too few characters learned yet: use everything
  return pool[Math.floor(Math.random() * pool.length)];
}

function record(ch, ok) {
  recordStat(ch, ok);
  L.total++;
  if (ok) { L.right++; L.streak++; } else { L.streak = 0; }
  L.recent.push(ok);
  if (L.recent.length > 30) L.recent.shift();
}

function renderScore() {
  $('#scoreRight').textContent = L.right;
  $('#scoreTotal').textContent = L.total;
  $('#scorePct').textContent = L.total ? `${Math.round((L.right / L.total) * 100)}%` : '–';
  $('#scoreStreak').textContent = L.streak;
  updateLevelUp();
}

function updateLevelUp() {
  const box = $('#levelUp');
  const n = L.recent.length;
  const acc = n ? L.recent.filter(Boolean).length / n : 0;
  const ready = n >= 20 && acc >= 0.9 && settings.kochLevel < KOCH.length;
  box.hidden = !ready;
  if (ready) {
    $('#levelUpText').textContent =
      `${Math.round(acc * 100)}% over your last ${n}. Ready for the next character: “${KOCH[settings.kochLevel]}”`;
  }
}
$('#levelUpBtn').addEventListener('click', () => {
  settings.kochLevel = Math.min(KOCH.length, settings.kochLevel + 1);
  kochInput.value = settings.kochLevel;
  saveSettings();
  L.recent = [];
  renderCharset();
  updateLevelUp();
  const ch = KOCH[settings.kochLevel - 1];
  display.className = 'big-display';
  display.textContent = ch;
  sub.replaceChildren('New character ', codeEl(MORSE[ch]));
  play(`${ch} ${ch} ${ch}`);
});

function setDisplay(text, cls = '') {
  display.className = 'big-display' + (cls ? ' ' + cls : '');
  display.textContent = text;
}

function listenStart() {
  audio(); // unlock audio on this user gesture
  L.running = true;
  L.token++;
  startBtn.disabled = true;
  stopBtn.disabled = false;
  replayBtn.disabled = false;
  const isChar = settings.listenMode === 'char';
  groupForm.hidden = isChar;
  replayBtn.querySelector('kbd').hidden = !isChar;
  renderPad();
  listenNext();
}

function listenStop() {
  L.running = false;
  L.state = 'idle';
  L.token++;
  stop();
  startBtn.disabled = false;
  stopBtn.disabled = true;
  replayBtn.disabled = true;
  groupForm.hidden = true;
  renderPad();
  setDisplay('Press Start', 'idle');
  sub.textContent = '';
}

async function listenNext() {
  if (!L.running) return;
  const token = L.token;
  L.current = makeItem();
  L.state = 'playing';
  sub.textContent = '';
  if (settings.listenMode === 'char') {
    setDisplay('?', 'idle');
    sub.textContent = 'Tap or type the character you hear';
  } else {
    setDisplay('· · ·', 'idle');
    groupInput.value = '';
    groupInput.placeholder = 'Type what you heard, then Enter';
    groupInput.focus();
  }
  await play(L.current);
  if (token === L.token && L.state === 'playing') L.state = 'awaiting';
}

async function replay() {
  if (!L.running || L.state === 'feedback' || L.state === 'idle') return;
  const token = L.token;
  L.state = 'playing';
  await play(L.current);
  if (token === L.token && L.state === 'playing') L.state = 'awaiting';
}

async function answerChar(key) {
  const token = ++L.token;
  stop();
  L.state = 'feedback';
  const target = L.current;
  const ok = key === target;
  record(target, ok);
  renderScore();
  setDisplay(target, ok ? 'good' : 'bad');
  sub.replaceChildren(ok ? 'Correct' : `You typed ${key}. It was`, codeEl(MORSE[target]));
  if (!ok) {
    await sleep(350);
    if (token !== L.token) return;
    await play(target); // hear the right one again
  }
  await sleep(ok ? 550 : 900);
  if (token === L.token) listenNext();
}

function checkGroup() {
  stop();
  L.token++;
  L.state = 'feedback';
  const target = L.current;
  const answer = groupInput.value.toUpperCase().replace(/\s+/g, '');
  const diff = document.createElement('span');
  diff.className = 'diff';
  [...target].forEach((ch, i) => {
    const ok = answer[i] === ch;
    record(ch, ok);
    const s = document.createElement('span');
    s.className = ok ? 'ok' : 'miss';
    s.textContent = ch;
    diff.append(s);
  });
  renderScore();
  display.className = 'big-display';
  display.replaceChildren(diff);
  sub.textContent = answer === target ? 'Perfect!' : `You typed: ${answer || '(nothing)'}`;
  groupInput.value = '';
  groupInput.placeholder = 'Press Enter for the next one';
}

groupForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!L.running) return;
  if (L.state === 'feedback') listenNext();
  else checkGroup();
});

startBtn.addEventListener('click', listenStart);
stopBtn.addEventListener('click', listenStop);
replayBtn.addEventListener('click', () => { replay(); if (!groupForm.hidden) groupInput.focus(); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- SEND & SENTENCES ----------
// One sending engine (straight key or dit/dah buttons) used by both tabs.

const SEND_WORDS = WORDS.filter((w) => w.length >= 2 && w.length <= 5);

const SENTENCES = [
  'HELLO WORLD', 'GOOD MORNING', 'SEE YOU SOON', 'THANK YOU VERY MUCH',
  'THE CAT SAT ON THE MAT', 'I LIKE TO LEARN MORSE CODE', 'THE SUN IS OUT TODAY',
  'WHERE ARE YOU NOW', 'PRACTICE MAKES PERFECT', 'SLOW AND STEADY WINS THE RACE',
  'ALL GOOD THINGS TAKE TIME', 'KEEP CALM AND KEY ON', 'THE SHIP SAILED AT DAWN',
  'LISTEN TO THE RHYTHM NOT THE DOTS', 'THE WIND IS FROM THE WEST',
  'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG', 
  
  'MEET ME AT 7', 'I HAVE 2 DOGS AND 1 CAT', 'THE TRAIN LEAVES AT 9',
  'MY ROOM IS NUMBER 42', 'CALL ME AFTER 5', 'WE NEED 3 MORE CHAIRS',
  'THE STORE OPENS AT 8', 'IT IS 72 DEGREES OUTSIDE', 'THE BUS COMES EVERY 15 MINUTES',
  'THERE ARE 12 MONTHS IN A YEAR', 'A WEEK HAS 7 DAYS', 
  'BRING 4 APPLES AND 6 PEARS', 'ROOM 101 IS ON THE LEFT',
  'THE GAME STARTS AT 3', 'I WILL BE THERE IN 10 MINUTES', 'SEND 2 COPIES BY FRIDAY',
  'WE WALKED 5 MILES TODAY', 'WATER BOILS AT 100 DEGREES', 'THE ANSWER IS 42',
  'THE BIRDS SING IN THE MORNING', 'MY BAG IS ON THE TABLE', 'THE MOON IS BRIGHT TONIGHT',
  'IT LOOKS LIKE RAIN', 'HAVE A NICE DAY', 'THE COFFEE IS STILL HOT', 'I LOST MY KEYS AGAIN',
  'THE DOOR IS OPEN', 'SHE READS A BOOK EVERY WEEK', 'THE RIVER RUNS TO THE SEA',
  'OUR TEAM WON THE GAME', 'THE KIDS PLAY IN THE GARDEN', 'A STORM IS COMING',
  'THE LIGHTS ARE ON', 'I WILL CALL YOU LATER', 'THE PLANE LANDS AT 4',
  'WE HAVE 2 HOURS LEFT', 'THE BOOK HAS 300 PAGES', 'SHE RAN 10 MILES', 'I NEED 6 EGGS',
];

const randomItem = (arr) => arr[Math.floor(Math.random() * arr.length)];

function randomNumber() {
  const len = 2 + Math.floor(Math.random() * 3); // 2 to 4 digits
  let s = '';
  for (let i = 0; i < len; i++) s += Math.floor(Math.random() * 10);
  return s;
}

// Length of a text in Morse units (dit = 1, dah = 3, gaps 1 / 3 / 7). PARIS = 50 units = 1 word.
function morseUnits(text) {
  const words = normalizeText(text).split(' ');
  let units = 0;
  words.forEach((word, wi) => {
    [...word].forEach((ch, ci) => {
      const code = MORSE[ch] || '';
      for (const s of code) units += s === '.' ? 1 : 3;
      units += Math.max(0, code.length - 1); // gaps inside the letter
      if (ci < word.length - 1) units += 3; // gap between letters
    });
    if (wi < words.length - 1) units += 7; // gap between words
  });
  return units;
}

const baseUnit = () => 1200 / settings.sendWpm;
const usingButtons = () => settings.sendInput === 'buttons';

// A short tone the length of a dit or dah at the sending speed (dit & dah buttons)
function beep(sym) {
  const c = audio();
  stop();
  const dit = 1.2 / settings.sendWpm;
  const len = sym === '.' ? dit : 3 * dit;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.frequency.value = settings.freq;
  g.gain.value = 0;
  osc.connect(g).connect(master);
  const t = c.currentTime + 0.01;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(1, t + 0.005);
  g.gain.setValueAtTime(1, t + len - 0.005);
  g.gain.linearRampToValueAtTime(0, t + len);
  osc.start(t);
  osc.stop(t + len + 0.02);
  keyIsDown = true;
  clearTimeout(beep.timer);
  beep.timer = setTimeout(() => { keyIsDown = false; }, len * 1000);
}

const STAGE_HTML = `
  <div class="target"></div>
  <div class="target-code"></div>
  <div class="decoded" aria-live="polite"></div>
  <div class="buffer">&nbsp;</div>
  <div class="send-clock" hidden>0:00.0</div>
  <div class="send-status" aria-live="polite"></div>
  <button type="button" class="key" aria-label="Morse key: press and hold"></button>
  <div class="dd-pad" hidden>
    <div class="dd-row">
      <button type="button" class="dd-btn dd-dit" aria-label="dit"><i class="sym-dit"></i><span>dit</span></button>
      <button type="button" class="dd-btn dd-dah" aria-label="dah"><i class="sym-dah"></i><span>dah</span></button>
    </div>
    <div class="dd-row small">
      <button type="button" class="btn dd-back">⌫ Undo</button>
      <button type="button" class="btn primary dd-next">Next letter</button>
      <button type="button" class="btn dd-space" hidden>Space</button>
    </div>
  </div>
  <div class="buttons">
    <button type="button" class="btn s-restart">Start over</button>
    <button type="button" class="btn s-new">New word</button>
    <button type="button" class="btn ghost s-hint">▶ Hear it</button>
  </div>`;

const fmtClock = (ms) => {
  const s = ms / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

class Sender {
  /**
   * opts.sentence   - true for the Sentences tab (WPM timing, mistakes restart only the word)
   * opts.pickTarget - (previous) => next target text
   * opts.freeToggle - checkbox that switches to free keying (Send tab only)
   * opts.onDone     - called with { wpm, secs, mistakes, target } when a sentence is finished
   */
  constructor(panel, opts) {
    this.panel = panel;
    this.opts = opts;
    const stage = panel.querySelector('.send-stage');
    stage.innerHTML = STAGE_HTML;
    const q = (sel) => stage.querySelector(sel);
    this.el = {
      target: q('.target'), code: q('.target-code'), decoded: q('.decoded'), buffer: q('.buffer'),
      clock: q('.send-clock'), status: q('.send-status'), key: q('.key'), pad: q('.dd-pad'),
      dit: q('.dd-dit'), dah: q('.dd-dah'), back: q('.dd-back'), next: q('.dd-next'), space: q('.dd-space'),
      restart: q('.s-restart'), newBtn: q('.s-new'), hint: q('.s-hint'),
    };
    if (opts.sentence) {
      this.el.target.classList.add('sentence');
      this.el.newBtn.textContent = 'New sentence';
      this.el.clock.hidden = false;
    }
    if (opts.trainer) {
      this.el.newBtn.textContent = 'Skip';
      this.el.hint.textContent = 'Show me again';
      this.el.restart.hidden = true;
    }
    this.guideOn = false; // trainer: guide visible during the demonstration only
    this.demoing = false;
    this.demoToken = 0;
    this.down = false;
    this.downAt = 0;
    this.buffer = '';
    this.text = ''; // letters keyed so far (spaces only in free keying)
    this.target = '';
    this.letters = ''; // target without spaces
    this.wordOf = []; // letter index -> word index
    this.wordStart = []; // word index -> first letter index
    this.unit = baseUnit();
    this.timers = {};
    this.failed = false; // input paused (showing a mistake or a finished target)
    this.done = false;
    this.attempt = 1;
    this.mistakes = 0;
    this.startedAt = 0;
    this.lastSymbolAt = 0;
    this.words = 0;
    this.firstTry = 0;
    this.bind();
  }

  get free() { return !!(this.opts.freeToggle && this.opts.freeToggle.checked); }

  bind() {
    const { key } = this.el;
    key.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      key.setPointerCapture(e.pointerId);
      this.keyDown();
    });
    key.addEventListener('pointerup', () => this.keyUp());
    key.addEventListener('pointercancel', () => this.keyUp());
    key.addEventListener('contextmenu', (e) => e.preventDefault());
    this.el.dit.addEventListener('click', () => this.tap('.'));
    this.el.dah.addEventListener('click', () => this.tap('-'));
    this.el.next.addEventListener('click', () => { clearTimeout(this.timers.letter); this.commit(); });
    this.el.back.addEventListener('click', () => this.undo());
    this.el.space.addEventListener('click', () => { clearTimeout(this.timers.letter); this.commit(); this.endWord(); });
    this.el.restart.addEventListener('click', () => this.restart());
    this.el.newBtn.addEventListener('click', () => { if (!this.done) this.opts.onSkip?.(); this.newTarget(); });
    this.el.hint.addEventListener('click', (e) => {
      e.currentTarget.blur();
      if (!this.target) return;
      if (this.opts.trainer) this.demo();
      else play(this.target);
    });
  }

  status(text, tone = '') {
    this.el.status.textContent = text;
    this.el.status.className = 'send-status' + (tone ? ' ' + tone : '');
  }

  stopTimers() {
    ['letter', 'word', 'fail', 'success'].forEach((k) => clearTimeout(this.timers[k]));
    clearInterval(this.timers.clock);
  }

  setTarget(t) {
    this.target = t;
    if (this.opts.trainer) this.el.target.classList.toggle('long', t.length > 2);
    this.letters = t.replace(/ /g, '');
    this.wordOf = [];
    this.wordStart = [];
    let i = 0;
    t.split(' ').forEach((word, w) => {
      this.wordStart.push(i);
      for (let k = 0; k < word.length; k++) { this.wordOf.push(w); i++; }
    });
  }

  // Back to the start of the current target, clock reset
  resetRun() {
    this.stopTimers();
    this.keyUp();
    this.failed = false;
    this.done = false;
    this.buffer = '';
    this.text = '';
    this.mistakes = 0;
    this.startedAt = 0;
    this.lastSymbolAt = 0;
    this.el.clock.textContent = fmtClock(0);
    this.el.newBtn.classList.remove('primary');
    this.render();
  }

  newTarget() {
    this.setTarget(this.free ? '' : this.opts.pickTarget(this.target));
    this.attempt = 1;
    this.resetRun();
    if (!this.target) this.status('');
    else if (this.opts.trainer) this.demo();
    else if (this.opts.sentence) this.status('The clock starts on your first dit or dah.');
    else this.status('One attempt: any mistake and you start the word again.');
  }

  // Trainer: show the guide, play it while lighting up each dit and dah, then hide the guide
  async demo() {
    const token = ++this.demoToken;
    audio(); // unlock sound while we're still inside the tap
    this.stopTimers();
    this.keyUp();
    this.failed = true; // no keying while it's demonstrating
    this.demoing = true;
    this.guideOn = true;
    this.text = '';
    this.buffer = '';
    this.render();
    const where = this.opts.progress ? this.opts.progress() : '';
    this.status(`Watch and listen…${where ? ' ' + where : ''}`);
    await sleep(500);
    if (token !== this.demoToken) return;
    const codes = [...this.el.code.querySelectorAll('.code')];
    await play(this.target, {
      onSymbol: (ci, si, on) => codes[ci]?.children[si]?.classList.toggle('lit', on),
    });
    if (token !== this.demoToken) return;
    await sleep(700);
    if (token !== this.demoToken) return;
    this.guideOn = false;
    this.demoing = false;
    this.failed = false;
    this.render();
    this.status('Your turn: send it from memory.');
  }

  restart() {
    if (this.failed && !this.done) return;
    const hadInput = this.text || this.buffer || this.done;
    this.resetRun();
    if (!this.target || !hadInput) return;
    if (this.opts.sentence) {
      this.status('Starting again. The clock restarts on your first dit or dah.');
    } else {
      this.attempt++;
      this.status(`Attempt ${this.attempt}: send the whole word again.`);
    }
  }

  applyInputMode() {
    const buttons = usingButtons();
    this.keyUp();
    this.el.key.hidden = buttons;
    this.el.pad.hidden = !buttons;
    this.panel.querySelectorAll('.help-key').forEach((p) => { p.hidden = buttons; });
    this.panel.querySelectorAll('.help-buttons').forEach((p) => { p.hidden = !buttons; });
    if (this.target) {
      this.resetRun();
      if (this.opts.trainer) { if (activeTab === 'trainer') this.demo(); }
      else this.status(this.opts.sentence ? 'The clock starts on your first dit or dah.' : 'One attempt: any mistake and you start the word again.');
    }
  }

  markStart() {
    if (this.startedAt || !this.target) return;
    this.startedAt = performance.now();
    if (this.opts.sentence) {
      clearInterval(this.timers.clock);
      this.timers.clock = setInterval(() => {
        this.el.clock.textContent = fmtClock(performance.now() - this.startedAt);
      }, 100);
    }
  }

  // false as soon as what's been keyed can no longer become the target
  onTrack() {
    if (!this.target) return true;
    if (!this.letters.startsWith(this.text)) return false;
    const expected = this.letters[this.text.length];
    if (this.buffer && (!expected || !MORSE[expected].startsWith(this.buffer))) return false;
    return true;
  }

  expectedNext() {
    if (!this.target || !this.letters.startsWith(this.text)) return null;
    return this.letters[this.text.length] || null;
  }

  fail() {
    this.failed = true;
    clearTimeout(this.timers.letter);
    clearTimeout(this.timers.word);
    if (this.buffer) { // show the wrong letter as it was keyed
      this.text += REVERSE[this.buffer] || '*';
      this.buffer = '';
    }
    let bad = 0;
    while (bad < this.text.length && this.text[bad] === this.letters[bad]) bad++;
    this.mistakes++;
    this.render();
    const decoded = this.el.decoded;
    decoded.classList.remove('shake');
    void decoded.offsetWidth; // restart the animation
    decoded.classList.add('shake');

    if (this.opts.trainer) {
      this.opts.onMistake?.();
      this.status(`Not quite. Watch ${this.target} again.`, 'bad');
      this.timers.fail = setTimeout(() => this.demo(), 1300);
    } else if (this.opts.sentence) {
      // Only the word with the mistake has to be sent again; the clock keeps running
      const w = this.wordOf[Math.min(bad, this.letters.length - 1)];
      const restartAt = this.wordStart[w];
      const word = this.target.split(' ')[w];
      this.status(`Mistake! Send ${word} again.`, 'bad');
      this.timers.fail = setTimeout(() => {
        this.failed = false;
        this.text = this.letters.slice(0, restartAt);
        this.render();
        this.status(`Carry on from ${word}. Mistakes: ${this.mistakes}`);
      }, 1300);
    } else {
      this.status(`Mistake! Start ${this.target} again from the first letter.`, 'bad');
      this.timers.fail = setTimeout(() => {
        this.failed = false;
        this.attempt++;
        this.text = '';
        this.render();
        this.status(`Attempt ${this.attempt}: send the whole word again.`);
      }, 1600);
    }
  }

  commit() {
    if (!this.buffer || this.failed) return;
    this.text += REVERSE[this.buffer] || '*';
    this.buffer = '';
    if (!this.onTrack()) { this.fail(); return; }
    this.render();
    if (this.target && this.text === this.letters) this.complete();
  }

  complete() {
    clearTimeout(this.timers.word);
    clearInterval(this.timers.clock);
    this.failed = true; // hold input until the next target
    this.done = true;
    if (this.opts.trainer) {
      this.status(randomItem(['Correct!', 'Nice!', 'Well done!', 'Spot on!']), 'good');
      this.opts.onDone?.();
      this.timers.success = setTimeout(() => this.newTarget(), 1200);
    } else if (this.opts.sentence) {
      const secs = Math.max(0.5, (this.lastSymbolAt - this.startedAt) / 1000);
      const wpm = morseUnits(this.target) / 50 / (secs / 60);
      this.el.clock.textContent = fmtClock(secs * 1000);
      const m = this.mistakes === 1 ? '1 mistake' : `${this.mistakes} mistakes`;
      this.status(`Done! ${wpm.toFixed(1)} WPM in ${secs.toFixed(1)} s, ${m}.`, 'good');
      this.el.newBtn.classList.add('primary');
      this.opts.onDone?.({ wpm, secs, mistakes: this.mistakes, target: this.target });
    } else {
      this.words++;
      if (this.attempt === 1) this.firstTry++;
      const how = this.attempt === 1 ? 'first try!' : `on attempt ${this.attempt}.`;
      this.status(`Correct, ${how} ${this.firstTry} of ${this.words} right first time.`, 'good');
      this.timers.success = setTimeout(() => this.newTarget(), 1400);
    }
  }

  endWord() {
    if (this.free && this.text && !this.text.endsWith(' ')) {
      this.text += ' ';
      this.render();
    }
  }

  undo() {
    if (this.target || this.failed) return; // one attempt: no undo on targets
    clearTimeout(this.timers.letter);
    clearTimeout(this.timers.word);
    if (this.buffer) this.buffer = this.buffer.slice(0, -1);
    else this.text = this.text.slice(0, -1);
    this.render();
  }

  keyDown() {
    if (this.down || this.failed) return;
    stop();
    this.markStart();
    this.down = true;
    keyIsDown = true;
    this.downAt = performance.now();
    clearTimeout(this.timers.letter);
    clearTimeout(this.timers.word);
    toneOn();
    this.el.key.classList.add('down');
  }

  keyUp() {
    if (!this.down) return;
    this.down = false;
    keyIsDown = false;
    toneOff();
    this.el.key.classList.remove('down');

    const now = performance.now();
    this.lastSymbolAt = now;
    const d = now - this.downAt;
    const isDit = d < 2 * this.unit;
    // Adapt to the sender's actual rhythm, within reason
    const est = isDit ? d : d / 3;
    const base = baseUnit();
    this.unit = Math.min(base * 2, Math.max(base * 0.5, this.unit * 0.7 + est * 0.3));

    this.buffer += isDit ? '.' : '-';
    if (!this.onTrack()) { this.fail(); return; }
    this.render();
    this.timers.letter = setTimeout(() => this.commit(), 2.5 * this.unit);
    this.timers.word = setTimeout(() => this.endWord(), 6 * this.unit);
  }

  tap(sym) {
    if (this.failed) return;
    this.markStart();
    clearTimeout(this.timers.letter);
    clearTimeout(this.timers.word);
    if (this.buffer.length >= 7) return; // no Morse character is longer
    this.buffer += sym;
    this.lastSymbolAt = performance.now();
    beep(sym);
    const btn = sym === '.' ? this.el.dit : this.el.dah;
    btn.classList.add('flash');
    setTimeout(() => btn.classList.remove('flash'), 120);
    if (!this.onTrack()) { this.fail(); return; }
    this.render();
    const expected = this.expectedNext();
    if (expected && this.buffer === MORSE[expected]) {
      this.timers.letter = setTimeout(() => this.commit(), 350); // matched: accept it right away
    }
  }

  render() {
    const { target: tEl, code: cEl, decoded } = this.el;
    tEl.replaceChildren();
    cEl.replaceChildren();

    if (this.target) {
      let matched = 0;
      while (matched < this.text.length && this.text[matched] === this.letters[matched]) matched++;
      let li = 0;
      this.target.split(' ').forEach((word, wi) => {
        if (wi) tEl.append(' ');
        const wEl = el('span', 'word');
        for (const ch of word) {
          wEl.append(el('span', li < matched ? 'done' : li === matched ? 'next' : '', ch));
          li++;
        }
        tEl.append(wEl);
      });

      const showGuide = this.opts.trainer ? this.guideOn : settings.showGuide;
      if (!showGuide) {
        // No guide: you have to know the patterns yourself
      } else if (this.opts.sentence) {
        const next = this.letters[matched];
        if (next) cEl.append(el('span', 'hint-letter', next), codeEl(MORSE[next]));
      } else {
        [...this.letters].forEach((ch, i) => {
          const c = codeEl(MORSE[ch]);
          c.style.opacity = this.demoing || i === matched ? '1' : '0.3';
          cEl.append(c);
        });
      }

      // What was keyed, split into the target's words, mistakes in red
      decoded.replaceChildren();
      [...this.text].forEach((ch, i) => {
        if (i && this.wordOf[i] !== this.wordOf[i - 1] && this.wordOf[i] !== undefined) decoded.append(' ');
        const s = el('span', '', ch);
        if (i >= matched) s.style.color = 'var(--bad)';
        decoded.append(s);
      });
      decoded.classList.toggle('success', this.text === this.letters);
    } else {
      tEl.textContent = 'Free keying';
      decoded.textContent = this.text;
      decoded.classList.remove('success');
    }
    this.el.buffer.textContent = this.buffer.replace(/\./g, '·').replace(/-/g, '–') || ' ';
    this.el.back.hidden = !!this.target;
    this.el.space.hidden = !this.free;
  }

  // Keyboard, while this sender's tab is open. Returns true if the key was used.
  keydown(e) {
    if (e.key === 'Backspace') { e.preventDefault(); this.undo(); return true; }
    if (this.done && this.opts.sentence && e.key === 'Enter') { e.preventDefault(); this.newTarget(); return true; }
    if (usingButtons()) {
      if (e.repeat) return false;
      if (e.key === 'ArrowLeft' || e.key === '.') { e.preventDefault(); this.tap('.'); return true; }
      if (e.key === 'ArrowRight' || e.key === '-') { e.preventDefault(); this.tap('-'); return true; }
      if (e.key === 'Enter') { e.preventDefault(); clearTimeout(this.timers.letter); this.commit(); return true; }
      if (e.code === 'Space') { e.preventDefault(); if (this.free) { this.commit(); this.endWord(); } return true; }
      return false;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) this.keyDown();
      return true;
    }
    return false;
  }

  keyup(e) {
    if (e.code === 'Space') {
      e.preventDefault();
      if (!usingButtons()) this.keyUp();
    }
  }
}

// ----- Shared send settings: input mode and speed (both tabs show the same controls) -----
const segButtons = [...document.querySelectorAll('.seg button')];
function setSendInput(mode) {
  settings.sendInput = mode === 'buttons' ? 'buttons' : 'key';
  saveSettings();
  segButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.input === settings.sendInput)));
  Object.values(senders).forEach((s) => s.applyInputMode());
}
segButtons.forEach((b) => b.addEventListener('click', () => setSendInput(b.dataset.input)));

const sendWpmInputs = [...document.querySelectorAll('.send-wpm')];
function syncSendWpm() {
  sendWpmInputs.forEach((i) => { i.value = settings.sendWpm; });
  document.querySelectorAll('.send-wpm-out').forEach((o) => { o.textContent = `${settings.sendWpm} WPM`; });
}
sendWpmInputs.forEach((input) => input.addEventListener('input', () => {
  settings.sendWpm = Number(input.value);
  saveSettings();
  syncSendWpm();
  Object.values(senders).forEach((s) => { s.unit = baseUnit(); });
}));
syncSendWpm();

// ----- Send tab: words, numbers or both -----
const sendFree = $('#sendFree');
const sendSet = $('#sendSet');
sendSet.value = settings.sendSet;

function pickSendTarget(prev) {
  let next;
  do {
    const number = settings.sendSet === 'numbers' || (settings.sendSet === 'mixed' && Math.random() < 0.4);
    next = number ? randomNumber() : randomItem(SEND_WORDS);
  } while (next === prev);
  return next;
}

// ----- Sentences tab -----
// Half real sentences (shuffled, no repeats until all are used), half built from sensible templates
let sentenceQueue = [];
let militaryQueue = [];
function pickSentence(prev) {
  let next;
  do {
    const set = settings.sentenceSet;
    const military = set === 'military' || (set === 'both' && Math.random() < 0.5);
    if (military) {
      if (Math.random() < 0.5) {
        next = militarySentence();
      } else {
        if (!militaryQueue.length) militaryQueue = shuffleList(MILITARY_SENTENCES);
        next = militaryQueue.pop();
      }
    } else if (Math.random() < 0.5) {
      next = coherentSentence();
    } else {
      if (!sentenceQueue.length) sentenceQueue = shuffleList(SENTENCES);
      next = sentenceQueue.pop();
    }
  } while (next === prev);
  return next;
}

// Military-style radio messages: prowords (ROGER, WILCO, OVER, OUT), phonetic call signs,
// 24-hour times and grid references
const MILITARY_SENTENCES = [
  'ROGER THAT', 'WILCO OUT', 'SAY AGAIN OVER', 'RADIO CHECK OVER', 'LOUD AND CLEAR OVER',
  'ALL STATIONS STAND BY', 'MESSAGE RECEIVED OVER', 'HOLD YOUR POSITION', 'ALL UNITS RETURN TO BASE',
  'MISSION COMPLETE RETURNING TO BASE', 'REQUEST PERMISSION TO PROCEED', 'PERMISSION GRANTED OUT',
  'SEND SITREP AT 0600', 'NO CHANGE TO REPORT OVER', 'CONVOY DEPARTS AT 0530', 'SUPPLY DROP AT 1400',
  'MEDIC NEEDED AT CHECKPOINT 2', 'REQUEST MEDEVAC AT GRID 4527', 'ENEMY SIGHTED NORTH OF THE RIVER',
  'BRIDGE IS SECURE', 'AREA IS CLEAR', 'RADIO SILENCE UNTIL 2200', 'REPORT TO COMMAND AT 0800',
  'WEATHER CLEAR VISIBILITY GOOD', 'FUEL LOW REQUEST RESUPPLY', 'PATROL RETURNING NO CONTACT',
  'MOVE OUT AT FIRST LIGHT', 'RALLY POINT IS THE OLD BRIDGE', 'SOS SOS SOS', 'ALPHA TEAM IN POSITION',
  'BRAVO TEAM MOVING NOW', 'CHARLIE COMPANY HOLD AT CHECKPOINT 3', 'DELTA TEAM STANDING BY',
  'EYES ON TARGET', 'OBJECTIVE TAKEN', 'LANDING ZONE IS HOT', 'LANDING ZONE IS CLEAR',
  'AIRCRAFT INBOUND ETA 10 MINUTES', 'CODE WORD IS FOXTROT', 'AUTHENTICATE TANGO WHISKEY',
];

const PHONETIC = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO', 'FOXTROT', 'GOLF', 'HOTEL', 'INDIA',
  'JULIET', 'KILO', 'LIMA', 'MIKE', 'NOVEMBER', 'OSCAR', 'PAPA', 'QUEBEC', 'ROMEO', 'SIERRA', 'TANGO',
  'UNIFORM', 'VICTOR', 'WHISKEY', 'XRAY', 'YANKEE', 'ZULU'];

// Military messages built from templates (always coherent, rarely repeated)
function militarySentence() {
  const n = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
  const pad = (v, len) => String(v).padStart(len, '0');
  const time = () => pad(n(0, 23), 2) + randomItem(['00', '15', '30', '45']);
  const grid = () => pad(n(0, 9999), 4);
  const unit = () => randomItem([`${randomItem(PHONETIC)} TEAM`, `${randomItem(PHONETIC)} ${n(1, 6)}`,
    `${randomItem(['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA'])} COMPANY`]);
  const dir = () => randomItem(['NORTH', 'SOUTH', 'EAST', 'WEST']);
  const templates = [
    () => `${unit()} MOVE TO GRID ${grid()}`,
    () => `${unit()} IN POSITION AT GRID ${grid()}`,
    () => `${unit()} THIS IS ${unit()} OVER`,
    () => `${unit()} HOLD POSITION UNTIL ${time()}`,
    () => `RENDEZVOUS AT GRID ${grid()} AT ${time()}`,
    () => `CONVOY DEPARTS AT ${time()}`,
    () => `ETA ${n(2, 45)} MINUTES OVER`,
    () => `${n(2, 12)} VEHICLES MOVING ${dir()}`,
    () => `ENEMY SIGHTED ${n(1, 9)} KM ${dir()} OF ${randomItem(['THE RIVER', 'THE BRIDGE', 'THE VILLAGE', 'THE RIDGE'])}`,
    () => `REQUEST RESUPPLY AT GRID ${grid()}`,
    () => `SITREP ${unit()} ALL QUIET`,
    () => `${unit()} RETURN TO BASE BY ${time()}`,
    () => `CHECKPOINT ${n(1, 9)} IS CLEAR OVER`,
    () => `ROGER ${unit()} WILCO OUT`,
  ];
  return randomItem(templates)();
}

const sentenceSetSel = $('#sentenceSet');
sentenceSetSel.value = settings.sentenceSet;
sentenceSetSel.addEventListener('change', () => {
  settings.sentenceSet = sentenceSetSel.value;
  saveSettings();
  senders.sentence.newTarget();
});

// ----- Trainer tab: show it, play it, hide the guide, then you send it -----
// Everyday 2-4 letter words (no radio abbreviations like QTH or UR)
const RADIO_ABBR = new Set('CQ DE QTH QSL QRZ QRM QSB RST TNX FB OM YL ANT RIG WX HR UR ES SOS PSE AGN'.split(' '));
const TRAINER_WORDS = WORDS.filter((w) => /^[A-Z]{2,4}$/.test(w) && !RADIO_ABBR.has(w));
const trainerSetSel = $('#trainerSet');
const trainerShuffle = $('#trainerShuffle');
trainerSetSel.value = settings.trainerSet;
trainerShuffle.checked = settings.trainerShuffle;

const trainer = { list: [], pos: 0, first: 0, repeat: 0, missed: false };
function trainerItems() {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const numbers = [...'0123456789'];
  switch (settings.trainerSet) {
    case 'numbers': return numbers;
    case 'both': return letters.concat(numbers);
    case 'words': return shuffleList(TRAINER_WORDS).slice(0, 20);
    default: return letters;
  }
}
function startTrainerRound() {
  const items = trainerItems();
  trainer.list = settings.trainerShuffle || settings.trainerSet === 'words' ? shuffleList(items) : items;
  trainer.pos = 0;
  trainer.first = 0;
  trainer.repeat = 0;
}
function pickTrainerTarget() {
  if (trainer.pos >= trainer.list.length) startTrainerRound();
  trainer.missed = false;
  const next = trainer.list[trainer.pos];
  renderTrainerScore();
  return next;
}
function renderTrainerScore() {
  $('#trainerRound').textContent = `${Math.min(trainer.pos + 1, trainer.list.length)}/${trainer.list.length}`;
  $('#trainerFirst').textContent = trainer.first;
  $('#trainerRepeat').textContent = trainer.repeat;
}
function restartTrainer() {
  startTrainerRound();
  senders.trainer.newTarget();
}
trainerSetSel.addEventListener('change', () => { settings.trainerSet = trainerSetSel.value; saveSettings(); restartTrainer(); });
trainerShuffle.addEventListener('change', () => { settings.trainerShuffle = trainerShuffle.checked; saveSettings(); restartTrainer(); });
startTrainerRound();

// Sentences built from templates, so they always make sense but rarely repeat
function coherentSentence() {
  const n = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
  const maybe = (text, chance = 0.4) => (Math.random() < chance ? ' ' + text : '');
  const templates = [
    () => {
      const [noun, adjectives] = randomItem([
        ['SKY', ['BLUE', 'CLEAR', 'DARK', 'GREY']], ['SEA', ['CALM', 'ROUGH', 'COLD']],
        ['ROAD', ['WET', 'LONG', 'QUIET', 'BUSY']], ['TEA', ['HOT', 'SWEET', 'TOO STRONG']],
        ['ROOM', ['WARM', 'QUIET', 'CLEAN', 'DARK']], ['DOG', ['HAPPY', 'TIRED', 'HUNGRY']],
        ['SIGNAL', ['STRONG', 'WEAK', 'CLEAR']], ['TRAIN', ['LATE', 'FULL', 'ON TIME']],
        ['NIGHT', ['DARK', 'COLD', 'QUIET']], ['RADIO', ['ON', 'TOO LOUD', 'VERY OLD']],
      ]);
      return `THE ${noun} IS ${randomItem(adjectives)}`;
    },
    () => {
      const [things, places] = randomItem([
        ['BIRDS', ['IN THE TREE', 'ON THE ROOF', 'BY THE LAKE']], ['BOATS', ['ON THE LAKE', 'IN THE HARBOR']],
        ['DOGS', ['IN THE PARK', 'ON THE BEACH']], ['CARS', ['ON THE ROAD', 'IN THE STREET']],
        ['STARS', ['IN THE SKY']], ['FISH', ['IN THE POND', 'IN THE RIVER']], ['DEER', ['IN THE FIELD', 'BY THE ROAD']],
      ]);
      return `${randomItem(['I', 'WE', 'THEY'])} SAW ${n(2, 12)} ${things} ${randomItem(places)}`;
    },
    () => {
      const [who, does] = randomItem([
        ['THE TRAIN', 'LEAVES'], ['THE BUS', 'COMES'], ['THE SHOP', 'OPENS'], ['THE SHOP', 'CLOSES'],
        ['THE MEETING', 'STARTS'], ['THE GAME', 'STARTS'], ['THE CLASS', 'ENDS'], ['MY FRIEND', 'ARRIVES'],
        ['DINNER', 'IS READY'], ['THE MOVIE', 'STARTS'],
      ]);
      return `${who} ${does} AT ${n(1, 12)}${maybe(randomItem(['TODAY', 'TOMORROW']))}`;
    },
    () => {
      const [verb, thing] = randomItem([
        ['OPEN', 'DOOR'], ['CLOSE', 'WINDOW'], ['FEED', 'CAT'], ['WATER', 'PLANTS'], ['WASH', 'CAR'],
        ['TURN OFF', 'LIGHT'], ['CHECK', 'RADIO'], ['CALL', 'DOCTOR'], ['LOCK', 'DOOR'],
        ['CLEAN', 'ROOM'], ['BRING', 'MAP'], ['FIX', 'ANTENNA'],
      ]);
      return `PLEASE ${verb} THE ${thing}${maybe(randomItem(['NOW', 'TONIGHT', `BEFORE ${n(2, 11)}`]))}`;
    },
    () => {
      if (Math.random() < 0.3) return `THE FARMER HAS ${n(2, 40)} ${randomItem(['COWS', 'SHEEP', 'HORSES', 'GOATS'])}`;
      const owner = randomItem(['MY SISTER', 'MY BROTHER', 'MY NEIGHBOR', 'OUR TEACHER', 'MY FRIEND']);
      return `${owner} HAS ${n(2, 9)} ${randomItem(['CATS', 'DOGS', 'BIKES', 'PLANTS', 'RADIOS'])}`;
    },
    () => {
      const did = randomItem([
        `WALKED ${n(2, 15)} MILES`, 'FOUND A KEY', `CAUGHT ${n(2, 9)} FISH`, 'BAKED A CAKE',
        'HEARD A STRANGE SIGNAL', 'SAW A SHOOTING STAR', 'BUILT A RADIO', `READ ${n(2, 6)} BOOKS`,
      ]);
      const when = randomItem(['YESTERDAY', 'LAST NIGHT', 'THIS MORNING', 'ON SUNDAY', 'LAST WEEK']);
      return `${randomItem(['I', 'WE', 'THEY'])} ${did} ${when}`;
    },
    () => `IT IS ${n(2, 35)} DEGREES ${randomItem(['OUTSIDE', 'IN HERE', 'BY THE SEA', 'TODAY'])}`,
    () => `${randomItem(['MEET ME', 'CALL ME', 'WAIT FOR ME'])} ${randomItem(['AT', 'AFTER', 'BEFORE'])} ${n(1, 12)}${maybe('PLEASE', 0.3)}`,
  ];
  return randomItem(templates)();
}
function shuffleList(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const wpmHistory = store.get('sentenceHistory', []);

function renderWpmBoard() {
  const last = wpmHistory[wpmHistory.length - 1];
  const recent = wpmHistory.slice(-10);
  const best = wpmHistory.reduce((m, h) => Math.max(m, h.wpm), 0);
  const avg = recent.length ? recent.reduce((s, h) => s + h.wpm, 0) / recent.length : 0;
  $('#wpmLast').textContent = last ? last.wpm.toFixed(1) : '–';
  $('#wpmBest').textContent = best ? best.toFixed(1) : '–';
  $('#wpmAvg').textContent = avg ? avg.toFixed(1) : '–';
  $('#wpmCount').textContent = wpmHistory.length;

  const list = $('#wpmHistory');
  list.replaceChildren();
  wpmHistory.slice(-8).reverse().forEach((h) => {
    const li = el('li');
    const bar = el('span', 'wpm-bar');
    bar.style.width = `${best ? Math.max(4, (h.wpm / best) * 100) : 0}%`;
    const m = h.mistakes === 1 ? '1 mistake' : `${h.mistakes} mistakes`;
    li.append(
      el('span', 'wpm-num', h.wpm.toFixed(1)),
      el('span', 'wpm-track', ''),
      el('span', 'wpm-text', `${h.target} · ${h.secs.toFixed(1)} s · ${m}`),
    );
    li.querySelector('.wpm-track').append(bar);
    list.append(li);
  });
  $('#wpmEmpty').hidden = wpmHistory.length > 0;
}

// "Show guide" switch, on both sending tabs: hides the dit-dah patterns of the target
const guideToggles = [...document.querySelectorAll('.show-guide')];
if (store.get('settings', {}).sentenceHints === false && store.get('settings', {}).showGuide === undefined) settings.showGuide = false;
guideToggles.forEach((box) => {
  box.checked = settings.showGuide;
  box.addEventListener('change', () => {
    settings.showGuide = box.checked;
    saveSettings();
    guideToggles.forEach((b) => { b.checked = settings.showGuide; });
    Object.values(senders).forEach((s) => s.render());
  });
});

$('#wpmReset').addEventListener('click', () => {
  if (!wpmHistory.length || !confirm('Clear your sentence speed history?')) return;
  wpmHistory.length = 0;
  store.set('sentenceHistory', wpmHistory);
  renderWpmBoard();
});

const senders = {
  trainer: new Sender($('#tab-trainer'), {
    trainer: true,
    pickTarget: pickTrainerTarget,
    progress: () => `(${trainer.pos + 1} of ${trainer.list.length})`,
    onMistake: () => { if (!trainer.missed) { trainer.missed = true; trainer.repeat++; renderTrainerScore(); } },
    onDone: () => { if (!trainer.missed) trainer.first++; trainer.pos++; renderTrainerScore(); },
    onSkip: () => { trainer.pos++; },
  }),
  send: new Sender($('#tab-send'), { pickTarget: pickSendTarget, freeToggle: sendFree }),
  sentence: new Sender($('#tab-sentence'), {
    sentence: true,
    pickTarget: pickSentence,
    onDone: (result) => {
      wpmHistory.push({ ...result, at: Date.now() });
      if (wpmHistory.length > 50) wpmHistory.shift();
      store.set('sentenceHistory', wpmHistory);
      renderWpmBoard();
    },
  }),
};

sendFree.addEventListener('change', () => senders.send.newTarget());
sendSet.addEventListener('change', () => {
  settings.sendSet = sendSet.value;
  saveSettings();
  senders.send.newTarget();
});
window.addEventListener('blur', () => Object.values(senders).forEach((s) => s.keyUp()));

// ---------- TRANSLATE ----------
const transIn = $('#transIn');
const transOut = $('#transOut');
const transPlay = $('#transPlay');
const transStop = $('#transStop');
let transResult = '';
let transPlainText = '';

const looksLikeMorse = (s) => /^[\s.\-\/|_·−–]+$/.test(s) && /[.\-·−–_]/.test(s);

function translate() {
  const raw = transIn.value;
  transOut.replaceChildren();
  if (!raw.trim()) {
    $('#transMode').textContent = '';
    transResult = transPlainText = '';
    return;
  }

  if (looksLikeMorse(raw)) {
    $('#transMode').textContent = 'Morse → text';
    const norm = raw.replace(/[·]/g, '.').replace(/[−–_]/g, '-');
    const words = norm.trim().split(/\s*[\/|]\s*|\s{3,}/).filter(Boolean);
    const text = words
      .map((w) => w.trim().split(/\s+/).map((code) => REVERSE[code] || '#').join(''))
      .join(' ');
    transResult = text;
    transPlainText = text.replace(/#/g, '');
    [...transPlainText].forEach((ch) => {
      const s = document.createElement('span');
      s.className = 'tok';
      s.textContent = ch;
      transOut.append(s);
    });
    if (text.includes('#')) {
      const warn = document.createElement('div');
      warn.className = 'unknown';
      warn.textContent = 'Some codes were not recognised and were skipped.';
      transOut.append(warn);
    }
  } else {
    $('#transMode').textContent = 'Text → Morse';
    transPlainText = normalizeText(raw);
    const parts = [];
    [...transPlainText].forEach((ch) => {
      const s = document.createElement('span');
      s.className = 'tok';
      if (ch === ' ') {
        s.textContent = '/';
        parts.push('/');
      } else if (MORSE[ch]) {
        s.textContent = MORSE[ch];
        s.title = ch;
        parts.push(MORSE[ch]);
      } else {
        s.textContent = ch;
        s.classList.add('unknown');
        s.title = 'No Morse code for this character';
      }
      transOut.append(s, ' ');
    });
    transResult = parts.join(' ');
  }
}

transIn.addEventListener('input', translate);

transPlay.addEventListener('click', async () => {
  if (!transPlainText) return;
  const toks = [...transOut.querySelectorAll('.tok')];
  transPlay.disabled = true;
  transStop.disabled = false;
  await play(transPlainText, {
    onChar: (i) => toks.forEach((t, j) => t.classList.toggle('active', j === i)),
  });
  toks.forEach((t) => t.classList.remove('active'));
  transPlay.disabled = false;
  transStop.disabled = true;
});
transStop.addEventListener('click', stop);

$('#transCopy').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  try {
    await navigator.clipboard.writeText(transResult);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => { btn.textContent = 'Copy result'; }, 1200);
});

// ---------- Keyboard ----------
const isTyping = (el) => el && el.matches && el.matches('input:not([type=range]):not([type=checkbox]), select, textarea');

document.addEventListener('keydown', (e) => {
  const sender = senders[activeTab];
  if (sender && !isTyping(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (sender.keydown(e)) return;
  }

  if (activeTab !== 'listen' || !L.running) return;
  if (e.key === 'Escape') { e.preventDefault(); listenStop(); return; }
  if (settings.listenMode !== 'char' || isTyping(e.target)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'Enter') { e.preventDefault(); replay(); return; }
  const k = e.key.toUpperCase();
  if (k.length === 1 && MORSE[k] && (L.state === 'playing' || L.state === 'awaiting')) {
    e.preventDefault();
    answerChar(k);
  }
});

document.addEventListener('keyup', (e) => {
  const sender = senders[activeTab];
  if (sender && !isTyping(e.target)) sender.keyup(e);
});

// ---------- Logo: "MORSE" in dits and dahs (tap to hear it) ----------
for (const ch of 'MORSE') $('#logoCode').append(codeEl(MORSE[ch]));
$('#brand').addEventListener('click', () => play('MORSE'));

// ---------- Boot ----------
setSendInput(settings.sendInput);
buildChart();
renderCharset();
renderScore();
setDisplay('Press Start', 'idle');
showTab(location.hash.slice(1) || 'learn');
