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

const DEFAULTS = { wpm: 20, fwpm: 10, freq: 600, volume: 0.6, sendWpm: 12, kochLevel: 2, listenMode: 'char' };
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

function audio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  master.gain.value = settings.volume;
  return ctx;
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
    osc.stop(Math.max(t, start + 0.01));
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

// ---------- Tabs ----------
const tabButtons = [...document.querySelectorAll('.tabs button')];
let activeTab = 'learn';

function showTab(name) {
  if (!document.getElementById('tab-' + name)) name = 'learn';
  if (activeTab === 'listen' && name !== 'listen') listenStop();
  stop();
  activeTab = name;
  for (const b of tabButtons) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.panel')) p.hidden = p.id !== 'tab-' + name;
  if (name === 'learn') renderChart();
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
  const h = (stats[ch] = stats[ch] || []);
  h.push(ok);
  if (h.length > 20) h.shift();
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
    sub.textContent = 'Type the character you hear';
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
  if (activeTab === 'send' && e.code === 'Space' && !isTyping(e.target)) {
    e.preventDefault();
    if (!e.repeat) keyDown();
    return;
  }
  if (activeTab === 'send' && e.key === 'Backspace' && !isTyping(e.target)) {
    e.preventDefault();
    if (S.buffer) S.buffer = ''; else S.text = S.text.slice(0, -1);
    renderSend();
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
    keyUp();
  }
});

// ---------- Boot ----------
buildChart();
renderCharset();
renderScore();
setDisplay('Press Start', 'idle');
showTab(location.hash.slice(1) || 'learn');
