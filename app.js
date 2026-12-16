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

const DEFAULTS = { wpm: 20, fwpm: 10, freq: 600, volume: 0.6, sendWpm: 12, sendInput: 'key', kochLevel: 2, listenMode: 'char' };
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

// Ask for a "playback" audio session so iPhones play sound even in silent mode (Safari 17+)
function preferPlaybackSession() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* unsupported */ }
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

function audio() {
  preferPlaybackSession();
  unlockMediaElement();
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.connect(ctx.destination);
    ctx.onstatechange = () => { if (ctx.state === 'running') $('#soundToast').hidden = true; };
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
  master.gain.value = settings.volume;
  checkSoundSoon();
  return ctx;
}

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
function play(text, { onChar } = {}) {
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
      t += len;
      if (j < code.length - 1) t += dit;
    });
    t += charGap;
  });

  return new Promise((resolve) => {
    const pb = { osc, gain, intervals, timers: [], resolve, done: false };
    playback = pb;
    if (onChar) {
      for (const s of starts) {
        pb.timers.push(setTimeout(() => onChar(s.index), Math.max(0, (s.time - c.currentTime) * 1000)));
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

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Tabs ----------
const tabButtons = [...document.querySelectorAll('.tabs button')];
let activeTab = 'learn';

function showTab(name) {
  if (!document.getElementById('tab-' + name)) name = 'learn';
  if (activeTab === 'listen' && name !== 'listen') listenStop();
  if (activeTab === 'letters') lessonStop();
  stop();
  activeTab = name;
  for (const b of tabButtons) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'tab-' + name;
  if (name === 'learn') renderChart();
  if (name === 'letters') { renderLessons(); renderMeet(false); }
  if (name === 'send') newSendTarget();
  if (name === 'translate') translate();
  history.replaceState(null, '', '#' + name);
}
tabButtons.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------- Settings panel ----------
const settingsBtn = $('#settingsBtn');
const settingsPanel = $('#settings');
settingsBtn.addEventListener('click', () => {
  const open = settingsPanel.hidden;
  settingsPanel.hidden = !open;
  settingsBtn.setAttribute('aria-expanded', String(open));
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

// ---------- LETTERS & NUMBERS LEARNER ----------
const ALL_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const ALL_DIGITS = '1234567890'.split('');
const LESSONS = [
  ...['ETIM', 'ANSO', 'HURW', 'DKGB', 'FLPJ', 'CQVX', 'YZ'].map((s) => ({ group: 'Letters', chars: s.split('') })),
  { group: 'Letters', chars: ALL_LETTERS, review: true, title: 'Review A–Z' },
  ...['12345', '67890'].map((s) => ({ group: 'Numbers', chars: s.split('') })),
  { group: 'Numbers', chars: ALL_DIGITS, review: true, title: 'Review 0–9' },
];
const QUIZ_LEN = 10;
const PASS = 8;
const lessonsDone = store.get('lessonsDone', {});
const LL = {
  lesson: Math.min(Number(store.get('lesson', 0)) || 0, LESSONS.length - 1),
  phase: 'meet', // meet | quiz | result
  idx: 0,
  q: 0,
  score: 0,
  current: '',
  locked: false,
  token: 0,
  ui: {},
};
const lessonStage = $('#lessonStage');

const lessonTitle = (i) => LESSONS[i].title || LESSONS[i].chars.join(' ');
// Characters from earlier lessons in the same group: mixed in for review and as distractors
const priorChars = (i) =>
  LESSONS.slice(0, i).filter((l) => l.group === LESSONS[i].group && !l.review).flatMap((l) => l.chars);

// "di-dah", "dah-di-di-dit": how operators say the rhythm out loud
const sayIt = (code) => [...code].map((s, i, a) => (s === '-' ? 'dah' : i === a.length - 1 ? 'dit' : 'di')).join('-');

function renderLessons() {
  const wrap = $('#lessonList');
  wrap.replaceChildren();
  let group = '';
  LESSONS.forEach((lesson, i) => {
    if (lesson.group !== group) {
      group = lesson.group;
      wrap.append(el('div', 'lesson-group', group));
    }
    const b = el('button', 'lesson-btn' + (i === LL.lesson ? ' active' : ''));
    b.type = 'button';
    b.append(el('span', 'lesson-chars', lessonTitle(i)));
    if (lessonsDone[i]) {
      b.classList.add('done');
      b.append(el('span', 'lesson-check', '✓'));
      b.title = 'Completed';
    }
    b.addEventListener('click', () => startLesson(i));
    wrap.append(b);
  });
}

function lessonStop() {
  LL.token++;
  stop();
  if (LL.phase === 'quiz') LL.phase = 'meet';
}

function startLesson(i) {
  lessonStop();
  LL.lesson = i;
  LL.idx = 0;
  LL.phase = 'meet';
  store.set('lesson', i);
  renderLessons();
  renderMeet(true);
  lessonStage.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderMeet(autoplay) {
  const lesson = LESSONS[LL.lesson];
  LL.phase = 'meet';

  if (lesson.review) {
    const grid = el('div', 'review-grid');
    for (const ch of lesson.chars) {
      const b = el('button', 'review-chip');
      b.type = 'button';
      b.append(el('span', '', ch), codeEl(MORSE[ch]));
      b.addEventListener('click', () => play(ch));
      grid.append(b);
    }
    const start = el('button', 'btn primary', 'Start quiz');
    start.addEventListener('click', startQuiz);
    const buttons = el('div', 'buttons');
    buttons.append(start);
    lessonStage.replaceChildren(
      el('div', 'step', `${lesson.title}: 10 random questions`),
      grid,
      buttons,
    );
    return;
  }

  const ch = lesson.chars[LL.idx];
  const card = el('button', 'meet-card');
  card.type = 'button';
  card.setAttribute('aria-label', `Play ${ch}`);
  const big = codeEl(MORSE[ch]);
  big.classList.add('big');
  card.append(el('div', 'meet-letter', ch), big, el('div', 'say-it', sayIt(MORSE[ch])));
  card.addEventListener('click', () => play(ch));

  const dots = el('div', 'meet-dots');
  lesson.chars.forEach((c, i) => dots.append(el('span', i === LL.idx ? 'on' : '', c)));

  const back = el('button', 'btn', '◀ Back');
  back.disabled = LL.idx === 0;
  back.addEventListener('click', () => { LL.idx--; renderMeet(true); });
  const again = el('button', 'btn', '▶ Play');
  again.addEventListener('click', () => play(ch));
  const last = LL.idx === lesson.chars.length - 1;
  const next = el('button', 'btn primary', last ? 'Start quiz' : 'Next ▶');
  next.addEventListener('click', () => {
    if (last) startQuiz();
    else { LL.idx++; renderMeet(true); }
  });
  const buttons = el('div', 'buttons');
  buttons.append(back, again, next);

  lessonStage.replaceChildren(
    el('div', 'step', `Lesson ${LL.lesson + 1} · ${LL.idx + 1} of ${lesson.chars.length}`),
    card,
    dots,
    el('p', 'meet-tip', 'Tap the card to hear it again. Say the rhythm out loud as it plays.'),
    buttons,
  );
  if (autoplay) play(ch);
}

function startQuiz() {
  LL.token++;
  LL.phase = 'quiz';
  LL.q = 0;
  LL.score = 0;
  LL.current = '';
  nextQuestion();
}

function nextQuestion() {
  if (LL.q >= QUIZ_LEN) { showResult(); return; }
  const own = LESSONS[LL.lesson].chars;
  const prior = LESSONS[LL.lesson].review ? [] : priorChars(LL.lesson);
  let ch;
  do {
    ch = prior.length && Math.random() < 0.3 ? pick(prior) : pick(own);
  } while (ch === LL.current);
  LL.current = ch;
  LL.locked = false;

  // Distractors: other characters from this lesson first, then earlier ones
  const others = [
    ...shuffle(own.filter((c) => c !== ch)),
    ...shuffle(prior.filter((c) => c !== ch && !own.includes(c))),
  ].slice(0, 3);
  const choices = shuffle([ch, ...others]);

  const progress = el('div', 'progress');
  const bar = el('i');
  bar.style.width = `${(LL.q / QUIZ_LEN) * 100}%`;
  progress.append(bar);

  const display = el('div', 'big-display idle', '?');
  const subline = el('div', 'sub-display', 'Which character is this?');
  const grid = el('div', 'choices');
  const buttonsByChar = {};
  for (const c of choices) {
    const b = el('button', 'choice', c);
    b.type = 'button';
    b.addEventListener('click', () => lessonAnswer(c));
    buttonsByChar[c] = b;
    grid.append(b);
  }
  const replayQ = el('button', 'btn', '▶ Hear it again');
  replayQ.addEventListener('click', () => { if (!LL.locked) play(LL.current); });
  const buttons = el('div', 'buttons');
  buttons.append(replayQ);

  LL.ui = { display, subline, buttonsByChar, bar };
  lessonStage.replaceChildren(
    el('div', 'step', `Question ${LL.q + 1} of ${QUIZ_LEN} · ${LL.score} right`),
    progress,
    display,
    subline,
    grid,
    buttons,
  );
  play(ch);
}

async function lessonAnswer(choice) {
  if (LL.phase !== 'quiz' || LL.locked) return;
  LL.locked = true;
  const token = ++LL.token;
  stop();
  const target = LL.current;
  const ok = choice === target;
  recordStat(target, ok);
  if (ok) LL.score++;
  LL.q++;

  const { display, subline, buttonsByChar, bar } = LL.ui;
  buttonsByChar[target].classList.add('right');
  if (!ok) buttonsByChar[choice].classList.add('wrong');
  Object.values(buttonsByChar).forEach((b) => { b.disabled = true; });
  display.className = 'big-display ' + (ok ? 'good' : 'bad');
  display.textContent = target;
  subline.replaceChildren(ok ? 'Correct!' : `Not ${choice}. This is ${target}`, codeEl(MORSE[target]));
  bar.style.width = `${(LL.q / QUIZ_LEN) * 100}%`;

  if (!ok) {
    await sleep(300);
    if (token !== LL.token) return;
    await play(target);
  }
  await sleep(ok ? 650 : 900);
  if (token === LL.token) nextQuestion();
}

function showResult() {
  LL.phase = 'result';
  const passed = LL.score >= PASS;
  if (passed) {
    lessonsDone[LL.lesson] = true;
    store.set('lessonsDone', lessonsDone);
  }
  renderLessons();

  const buttons = el('div', 'buttons');
  if (passed && LL.lesson < LESSONS.length - 1) {
    const next = el('button', 'btn primary', 'Next lesson ▶');
    next.addEventListener('click', () => startLesson(LL.lesson + 1));
    buttons.append(next);
  }
  const retry = el('button', 'btn' + (passed ? '' : ' primary'), 'Try the quiz again');
  retry.addEventListener('click', startQuiz);
  const review = el('button', 'btn', 'Go over the characters');
  review.addEventListener('click', () => { LL.idx = 0; renderMeet(true); });
  buttons.append(retry, review);

  lessonStage.replaceChildren(
    el('div', 'result-score ' + (passed ? 'good' : 'bad'), `${LL.score} / ${QUIZ_LEN}`),
    el('p', 'result-msg', passed
      ? (LL.lesson < LESSONS.length - 1 ? 'Lesson complete! On to the next one.' : 'You finished every lesson. Try the Listen tab next.')
      : `Nearly there. Get ${PASS} right to complete this lesson.`),
    buttons,
  );
}

function lessonKey(e) {
  const k = e.key.toUpperCase();
  if (LL.phase === 'quiz') {
    if (e.key === 'Enter') { e.preventDefault(); if (!LL.locked) play(LL.current); return; }
    if (!LL.locked && LL.ui.buttonsByChar && LL.ui.buttonsByChar[k]) { e.preventDefault(); lessonAnswer(k); }
    return;
  }
  if (LL.phase === 'meet' && !LESSONS[LL.lesson].review) {
    const n = LESSONS[LL.lesson].chars.length;
    if (e.key === 'ArrowRight' && LL.idx < n - 1) { LL.idx++; renderMeet(true); }
    else if (e.key === 'ArrowLeft' && LL.idx > 0) { LL.idx--; renderMeet(true); }
  }
}

// ---------- SEND ----------
const S = {
  down: false,
  downAt: 0,
  buffer: '',
  text: '',
  target: '',
  unit: 0, // current estimate of the sender's dit length, ms
  letterTimer: 0,
  wordTimer: 0,
  successTimer: 0,
};
const sendWpm = $('#sendWpm');
const sendWpmOut = $('#sendWpmOut');
const sendFree = $('#sendFree');
const keyBtn = $('#keyBtn');

sendWpm.value = settings.sendWpm;
sendWpmOut.textContent = `${settings.sendWpm} WPM`;
const baseUnit = () => 1200 / settings.sendWpm;
S.unit = baseUnit();

sendWpm.addEventListener('input', () => {
  settings.sendWpm = Number(sendWpm.value);
  sendWpmOut.textContent = `${settings.sendWpm} WPM`;
  S.unit = baseUnit();
  saveSettings();
});
sendFree.addEventListener('change', () => { sendClear(); newSendTarget(); });

function newSendTarget() {
  clearTimeout(S.successTimer);
  if (sendFree.checked) {
    S.target = '';
  } else {
    const pool = WORDS.filter((w) => w.length >= 2 && w.length <= 5);
    let next;
    do { next = pool[Math.floor(Math.random() * pool.length)]; } while (next === S.target);
    S.target = next;
  }
  sendClear();
}

function sendClear() {
  clearTimeout(S.letterTimer);
  clearTimeout(S.wordTimer);
  S.buffer = '';
  S.text = '';
  renderSend();
}

function renderSend() {
  const targetEl = $('#sendTarget');
  const codeWrap = $('#sendTargetCode');
  const decoded = $('#sendDecoded');
  targetEl.replaceChildren();
  codeWrap.replaceChildren();

  if (S.target) {
    const typed = S.text.replace(/ /g, '');
    let matched = 0;
    while (matched < typed.length && typed[matched] === S.target[matched]) matched++;
    [...S.target].forEach((ch, i) => {
      const s = document.createElement('span');
      s.textContent = ch;
      if (i < matched) s.className = 'done';
      else if (i === matched) s.className = 'next';
      targetEl.append(s);
      const c = codeEl(MORSE[ch]);
      c.style.opacity = i === matched ? '1' : '0.3';
      codeWrap.append(c);
    });
    // Show the typed text, marking anything that went wrong
    decoded.replaceChildren();
    [...typed].forEach((ch, i) => {
      const s = document.createElement('span');
      s.textContent = ch;
      s.style.color = i < matched ? '' : 'var(--bad)';
      decoded.append(s);
    });
    decoded.classList.toggle('success', typed === S.target);
  } else {
    targetEl.textContent = 'Free keying';
    decoded.textContent = S.text;
    decoded.classList.remove('success');
  }
  $('#sendBuffer').textContent = S.buffer.replace(/\./g, '·').replace(/-/g, '–') || ' ';
}

function keyDown() {
  if (S.down) return;
  stop();
  S.down = true;
  keyIsDown = true;
  S.downAt = performance.now();
  clearTimeout(S.letterTimer);
  clearTimeout(S.wordTimer);
  toneOn();
  keyBtn.classList.add('down');
}

function keyUp() {
  if (!S.down) return;
  S.down = false;
  keyIsDown = false;
  toneOff();
  keyBtn.classList.remove('down');

  const d = performance.now() - S.downAt;
  const isDit = d < 2 * S.unit;
  // Adapt to the sender's actual rhythm, within reason
  const est = isDit ? d : d / 3;
  const base = baseUnit();
  S.unit = Math.min(base * 2, Math.max(base * 0.5, S.unit * 0.7 + est * 0.3));

  S.buffer += isDit ? '.' : '-';
  renderSend();
  S.letterTimer = setTimeout(endLetter, 2.5 * S.unit);
  S.wordTimer = setTimeout(endWord, 6 * S.unit);
}

function endLetter() {
  if (!S.buffer) return;
  S.text += REVERSE[S.buffer] || '*';
  S.buffer = '';
  renderSend();
  if (S.target && S.text.replace(/ /g, '') === S.target) {
    clearTimeout(S.wordTimer);
    S.successTimer = setTimeout(newSendTarget, 1200);
  }
}

function endWord() {
  if (sendFree.checked && S.text && !S.text.endsWith(' ')) {
    S.text += ' ';
    renderSend();
  }
}

keyBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  keyBtn.setPointerCapture(e.pointerId);
  keyDown();
});
keyBtn.addEventListener('pointerup', keyUp);
keyBtn.addEventListener('pointercancel', keyUp);
keyBtn.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('blur', keyUp);

$('#sendClear').addEventListener('click', sendClear);
$('#sendSkip').addEventListener('click', newSendTarget);
$('#sendHint').addEventListener('click', (e) => {
  e.currentTarget.blur();
  if (S.target) play(S.target);
});

function sendUndo() {
  clearTimeout(S.letterTimer);
  clearTimeout(S.wordTimer);
  if (S.buffer) S.buffer = S.buffer.slice(0, -1);
  else S.text = S.text.slice(0, -1);
  renderSend();
}

// ----- Dit & dah buttons mode: tap symbols instead of timing a held key -----
const ddPad = $('#ddPad');
const segButtons = [...document.querySelectorAll('.seg button')];
const usingButtons = () => settings.sendInput === 'buttons';

function setSendInput(mode) {
  settings.sendInput = mode === 'buttons' ? 'buttons' : 'key';
  saveSettings();
  keyUp();
  sendClear();
  const buttons = usingButtons();
  segButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.input === settings.sendInput)));
  keyBtn.hidden = buttons;
  ddPad.hidden = !buttons;
  $('#sendHelpKey').hidden = buttons;
  $('#sendHelpButtons').hidden = !buttons;
  $('#ddSpace').hidden = !sendFree.checked;
}
segButtons.forEach((b) => b.addEventListener('click', () => setSendInput(b.dataset.input)));
sendFree.addEventListener('change', () => { $('#ddSpace').hidden = !sendFree.checked; });

// A short tone the length of a dit or dah at the sending speed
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

// The letter the sender should key next, if they're on track for the target
function expectedNext() {
  if (!S.target) return null;
  const typed = S.text.replace(/ /g, '');
  return S.target.startsWith(typed) ? S.target[typed.length] || null : null;
}

function tapSymbol(sym) {
  clearTimeout(S.letterTimer);
  clearTimeout(S.wordTimer);
  if (S.buffer.length >= 7) return; // no Morse character is longer
  S.buffer += sym;
  beep(sym);
  const btn = sym === '.' ? $('#ditBtn') : $('#dahBtn');
  btn.classList.add('flash');
  setTimeout(() => btn.classList.remove('flash'), 120);
  renderSend();
  const expected = expectedNext();
  if (expected && S.buffer === MORSE[expected]) {
    S.letterTimer = setTimeout(endLetter, 350); // matched: accept it right away
  }
}

$('#ditBtn').addEventListener('click', () => tapSymbol('.'));
$('#dahBtn').addEventListener('click', () => tapSymbol('-'));
$('#ddNext').addEventListener('click', () => { clearTimeout(S.letterTimer); endLetter(); });
$('#ddBack').addEventListener('click', sendUndo);
$('#ddSpace').addEventListener('click', () => {
  clearTimeout(S.letterTimer);
  endLetter();
  endWord();
});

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
  if (activeTab === 'send' && !isTyping(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === 'Backspace') { e.preventDefault(); sendUndo(); return; }
    if (usingButtons()) {
      if (e.repeat) return;
      if (e.key === 'ArrowLeft' || e.key === '.') { e.preventDefault(); tapSymbol('.'); }
      else if (e.key === 'ArrowRight' || e.key === '-') { e.preventDefault(); tapSymbol('-'); }
      else if (e.key === 'Enter') { e.preventDefault(); clearTimeout(S.letterTimer); endLetter(); }
      else if (e.code === 'Space') { e.preventDefault(); if (sendFree.checked) { endLetter(); endWord(); } }
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) keyDown();
      return;
    }
  }

  if (activeTab === 'letters') {
    if (!isTyping(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) lessonKey(e);
    return;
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
  if (activeTab === 'send' && e.code === 'Space' && !isTyping(e.target)) {
    e.preventDefault();
    if (!usingButtons()) keyUp();
  }
});

// ---------- Boot ----------
setSendInput(settings.sendInput);
buildChart();
renderCharset();
renderScore();
setDisplay('Press Start', 'idle');
showTab(location.hash.slice(1) || 'learn');
