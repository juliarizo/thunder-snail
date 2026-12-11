const $ = id => document.getElementById(id);
const canvas = $('field');
const ctx = canvas.getContext('2d');
const terrain = document.createElement('canvas');
const backdrop = document.createElement('canvas');
const up = { x: 0, y: -1 };
const left = { x: -1, y: 0 };
const down = { x: 0, y: 1 };
const right = { x: 1, y: 0 };
const movement = new Map([
  ['w', up], ['arrowup', up], ['a', left], ['arrowleft', left],
  ['s', down], ['arrowdown', down], ['d', right], ['arrowright', right],
]);
let heading = right;
const polling = document.querySelector('meta[name="game-transport"]')?.content === 'poll';
const poses = new Map();
const motionFrames = [];
let motionClockOffset;
let session;
try {
  const saved = JSON.parse(sessionStorage.getItem('thunder-snail') || 'null');
  if (saved?.token && saved.id && (!polling || saved.code)) session = saved;
} catch {
  // The form also works when the browser restricts session storage.
}
let source;
let state;
let noticeTimeout;
let reconnectTimeout;
let pollTimeout;
let pollInFlight = false;
let deadline = 0;
let receivedAt = 0;
let networkLead = 0;
let savingColor = false;
let savingMap = false;
let savingPracticeColor = false;
let shownColor;
let lastFrame;
let viewWidth = 0;
let terrainMap = '';
let viewHeight = 0;
let ratio = 1;
let pendingInput = false;
let inputActive = false;
let lastInput = '';

function notice(message) {
  clearTimeout(noticeTimeout);
  $('notice').textContent = message;
  $('notice').hidden = false;
  noticeTimeout = setTimeout(() => { $('notice').hidden = true; }, 3300);
}

async function api(action, payload = {}) {
  const response = await fetch(`/api/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: session?.token, code: session?.code, ...payload }),
    signal: polling ? AbortSignal.timeout(6000) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error || 'No s’ha pogut connectar amb el joc. Torna-ho a provar.'), { status: response.status });
  }
  return result;
}

function home() {
  clearTimeout(reconnectTimeout);
  clearTimeout(pollTimeout);
  source?.close();
  source = undefined;
  session = undefined;
  state = undefined;
  heading = right;
  poses.clear();
  motionFrames.length = 0;
  saveSession();
  show('home');
}

function receive(update) {
  clearTimeout(reconnectTimeout);
  const changed = update.phase !== state?.phase || update.round !== state?.round;
  const mapChanged = Boolean(state) && update.map !== state.map;
  const previous = state?.players.find(player => player.id === session?.id);
  const current = update.players.find(player => player.id === session?.id);
  if ((changed || mapChanged) && update.phase === 'play') {
    heading = current && (current.vx || current.vy) ? { x: current.vx, y: current.vy } : right;
  }
  if (update.round !== state?.round || mapChanged) poses.clear();
  if (changed || mapChanged) {
    motionFrames.length = 0;
    motionClockOffset = undefined;
  }
  state = update;
  receivedAt = performance.now();
  if (update.phase === 'play') {
    const serverTime = Number.isFinite(update.time) ? update.time : receivedAt;
    motionClockOffset ??= receivedAt - serverTime;
    const frame = { time: serverTime + motionClockOffset, players: new Map(update.players.map(player => [player.id, player])) };
    if (frame.time > (motionFrames.at(-1)?.time ?? -Infinity)) motionFrames.push(frame);
    while (motionFrames.length > 12) motionFrames.shift();
  }
  deadline = receivedAt + state.remaining;
  if (changed && state.phase === 'play') lastInput = '';
  renderState();
  if (!changed && update.phase === 'play' && previous && current && BigInt(current.defense) > BigInt(previous.defense)) {
    $('defense').animate?.([{ color: '#ffffff' }, { color: '#d8ff67' }], 350);
  }
}

async function poll() {
  if (!session || pollInFlight) return;
  const current = session;
  const sentAt = performance.now();
  const sentInput = direction();
  pollInFlight = true;
  let delay;
  try {
    const update = await api('sync', { ...sentInput, round: state?.round });
    if (session === current) {
      networkLead += (Math.min((performance.now() - sentAt) / 2, 100) - networkLead) * .2;
      receive(update);
    }
  } catch (error) {
    if (session === current && error.status === 404) {
      home();
      notice(error.message);
    } else if (session === current) {
      notice('S’està recuperant la connexió…');
      delay = 700;
    }
  } finally {
    pollInFlight = false;
    if (session) {
      const playing = state?.phase === 'play' || state?.phase === 'salt';
      const { x, y } = direction();
      const changed = x !== sentInput.x || y !== sentInput.y;
      const interval = playing ? (changed ? 0 : 140) : 800;
      pollTimeout = setTimeout(poll, delay ?? Math.max(0, interval - (performance.now() - sentAt)));
    }
  }
}

function saveSession() {
  try {
    if (session) sessionStorage.setItem('thunder-snail', JSON.stringify(session));
    else sessionStorage.removeItem('thunder-snail');
  } catch {
    // Keep using the in-memory session if storage is unavailable.
  }
}

function connect() {
  saveSession();
  if (polling) {
    poll();
    return;
  }
  source = new EventSource(`/events?token=${encodeURIComponent(session.token)}`);
  source.onmessage = event => receive(JSON.parse(event.data));
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) {
      home();
      notice('La sala ja no està disponible.');
    } else {
      notice('S’ha perdut la connexió. S’està reconnectant…');
      clearTimeout(reconnectTimeout);
      reconnectTimeout = setTimeout(() => {
        home();
        notice('No s’ha pogut recuperar la connexió.');
      }, 16_000);
    }
  };
}

function entryError(message = '') {
  $('entry-error').textContent = message;
  $('entry-error').hidden = !message;
}

$('entry').addEventListener('input', () => entryError());
$('code-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    if (!$('join').disabled) $('entry').requestSubmit($('join'));
  }
});
$('entry').onsubmit = async event => {
  event.preventDefault();
  const action = event.submitter?.value || 'create';
  const name = $('name').value.trim();
  const code = $('code-input').value.replace(/\s/g, '').toUpperCase();
  if (action === 'join' && !/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    entryError('Comprova el codi de sis caràcters de la sala.');
    $('code-input').focus();
    return;
  }
  entryError();
  const buttons = [...$('entry').querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    session = action === 'practice'
      ? await api('create', { name, practice: true })
      : await api(action, { name, code });
    connect();
  } catch (error) {
    entryError(error.message);
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
};

$('copy').onclick = async () => {
  try {
    if (!navigator.clipboard) throw new Error();
    await navigator.clipboard.writeText(state.code);
    notice('Codi copiat.');
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('room-code'));
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    if (document.execCommand('copy')) notice('Codi copiat.');
    else notice('Codi seleccionat. Prem Ctrl+C per copiar-lo.');
  }
};
$('start').onclick = () => api('start').catch(error => notice(error.message));
$('shell-color').oninput = drawShellPreview;
$('shell-shape').onchange = async event => {
  const control = event.currentTarget;
  const shape = control.value;
  control.disabled = true;
  drawShellPreview();
  try {
    await api('shape', { shape });
  } catch (error) {
    control.value = state?.players.find(player => player.id === session?.id)?.shape ?? 'normal';
    drawShellPreview();
    notice(error.message);
  } finally {
    control.disabled = false;
  }
};
const mapDescriptions = {
  meadow: 'El prat obert de sempre: recull flors.',
  house: 'Dins de casa: recull migalles entre els mobles.',
  forest: 'Entre troncs caiguts: recull bolets.',
  moon: 'Superfície lunar oberta: recull estrelles.',
};
$('map-select').onchange = async event => {
  const control = event.currentTarget;
  const map = control.value;
  control.disabled = true;
  savingMap = true;
  $('map-desc').textContent = mapDescriptions[map] ?? '';
  try {
    await api('map', { map });
  } catch (error) {
    control.value = state?.map ?? 'meadow';
    $('map-desc').textContent = mapDescriptions[control.value] ?? '';
    notice(error.message);
  } finally {
    savingMap = false;
    control.disabled = state?.host !== session?.id;
  }
};
function openPracticeMenu() {
  const me = state?.players.find(player => player.id === session?.id);
  if (!me || !state.practice) return;
  $('practice-color').value = me.color;
  $('practice-shape').value = me.shape ?? 'normal';
  $('practice-map').value = state.map ?? 'meadow';
  $('practice-map-desc').textContent = mapDescriptions[state.map ?? 'meadow'] ?? '';
  drawPracticePreview();
  $('practice-menu').hidden = false;
  api('pause', { paused: true }).catch(() => {});
}

function closePracticeMenu() {
  if ($('practice-menu').hidden) return;
  $('practice-menu').hidden = true;
  api('pause', { paused: false }).catch(() => {});
}

$('practice-resume').onclick = closePracticeMenu;
$('practice-leave').onclick = async () => {
  $('practice-menu').hidden = true;
  try {
    await api('leave');
  } catch (error) {
    notice(error.message);
  }
  home();
};
$('practice-color').oninput = drawPracticePreview;
$('practice-color').onchange = async event => {
  const control = event.currentTarget;
  savingPracticeColor = control.disabled = true;
  try {
    await api('color', { color: control.value });
    if (polling && !pollInFlight) {
      clearTimeout(pollTimeout);
      poll();
    }
  } catch (error) {
    control.value = state?.players.find(player => player.id === session?.id)?.color ?? control.value;
    drawPracticePreview();
    notice(error.message);
  } finally {
    savingPracticeColor = control.disabled = false;
  }
};
$('practice-shape').onchange = async event => {
  const control = event.currentTarget;
  const shape = control.value;
  control.disabled = true;
  drawPracticePreview();
  try {
    await api('shape', { shape });
  } catch (error) {
    control.value = state?.players.find(player => player.id === session?.id)?.shape ?? 'normal';
    drawPracticePreview();
    notice(error.message);
  } finally {
    control.disabled = false;
  }
};
$('practice-map').onchange = async event => {
  const control = event.currentTarget;
  const map = control.value;
  control.disabled = true;
  $('practice-map-desc').textContent = mapDescriptions[map] ?? '';
  try {
    await api('map', { map });
  } catch (error) {
    control.value = state?.map ?? 'meadow';
    $('practice-map-desc').textContent = mapDescriptions[control.value] ?? '';
    notice(error.message);
  } finally {
    control.disabled = false;
  }
};
$('shell-color').onchange = async event => {
  const control = event.currentTarget;
  savingColor = control.disabled = true;
  try {
    await api('color', { color: control.value });
    if (polling && !pollInFlight) {
      clearTimeout(pollTimeout);
      poll();
    }
  } catch (error) {
    if (shownColor) control.value = shownColor;
    notice(error.message);
  } finally {
    savingColor = control.disabled = false;
  }
};
$('back').onclick = async () => {
  try {
    if (state.practice) {
      await api('leave');
      home();
    } else await api('return');
  } catch (error) {
    notice(error.message);
  }
};
$('leave').onclick = async () => {
  try { await api('leave'); }
  catch (error) { notice(error.message); }
  home();
};

function show(screen) {
  for (const name of ['home', 'lobby', 'podium']) $(name).hidden = name !== screen;
  const playing = screen === 'play' || screen === 'salt';
  if (!playing) $('practice-menu').hidden = true;
  document.body.classList.toggle('playing', playing);
  $('hud').hidden = !playing;
  $('touch').hidden = screen !== 'play';
  $('storm').hidden = screen !== 'salt';
}

function people(id, players, getDetail) {
  const list = $(id);
  const signature = JSON.stringify(players.map(player => [player.id, player.name, player.color, getDetail(player)]));
  if (list.dataset.signature === signature) return;
  list.dataset.signature = signature;
  list.replaceChildren(...players.map(player => {
    const row = document.createElement('li');
    const dot = document.createElement('i');
    dot.style.background = player.color;
    const name = document.createElement('span');
    name.className = 'player-name';
    name.textContent = player.name + (player.id === session.id ? ' (tu)' : '');
    const detail = document.createElement('span');
    detail.className = 'detail';
    detail.textContent = getDetail(player);
    row.append(dot, name, detail);
    return row;
  }));
}

function renderState() {
  const me = state.players.find(player => player.id === session?.id);
  if (!me) return home();
  show(state.phase);
  if (state.phase === 'lobby') {
    if (shownColor !== me.color) {
      shownColor = me.color;
      if (!savingColor) $('shell-color').value = me.color;
    }
    if (!$('shell-shape').disabled) $('shell-shape').value = me.shape ?? 'normal';
    drawShellPreview();
    const count = state.players.filter(player => player.connected).length;
    const host = state.host === me.id;
    $('room-code').textContent = state.code;
    $('count').textContent = `${count}/4`;
    $('start').disabled = !host || count < 2;
    $('waiting').textContent = count < 2 ? 'Calen almenys dos jugadors.' : host ? 'Ja podeu començar.' : 'L’amfitrió iniciarà la partida.';
    if (!savingMap) {
      $('map-select').value = state.map ?? 'meadow';
      $('map-select').disabled = !host;
      $('map-desc').textContent = mapDescriptions[state.map ?? 'meadow'] ?? '';
    }
    people('members', state.players, player => !player.connected ? 'Reconnectant…' : player.id === state.host ? 'Amfitrió' : 'Connectat');
    return;
  }
  const ranked = [...state.players].sort((a, b) => b.coins - a.coins);
  if (state.phase === 'podium') {
    const winners = ranked.filter(player => player.coins === ranked[0].coins);
    $('winner').textContent = state.practice ? 'Pràctica acabada' : winners.length === 1 ? `${winners[0].name} ha guanyat!` : `Empat entre ${winners.map(player => player.name).join(', ')}.`;
    $('back').textContent = state.practice ? 'Tornar a l’inici' : 'Tornar a la sala';
    people('ranking', ranked, player => `${ranked.findIndex(other => other.coins === player.coins) + 1}. · ${player.coins} 🪙`);
    return;
  }
  $('round').textContent = `Ronda ${state.round}`;
  $('defense').textContent = `${me.defense} / ${state.damage}`;
  $('coins').textContent = `${me.coins} / 10`;
  if (state.phase === 'salt') $('storm-result').textContent = me.survived ? 'Closca protegida · +1 moneda' : 'Defensa insuficient · Eliminat';
  people('scores', ranked, player => `${player.coins} 🪙`);
}

function direction() {
  return heading;
}

function input(force = false) {
  if (!session || state?.phase !== 'play') return;
  if (polling) {
    if (!force && !pollInFlight) {
      clearTimeout(pollTimeout);
      poll();
    }
    return;
  }
  const { x, y } = direction();
  const round = state.round;
  const signature = `${round}:${x},${y}`;
  if (inputActive) {
    pendingInput ||= signature !== lastInput;
    return;
  }
  if (signature === lastInput) return;
  inputActive = true;
  lastInput = signature;
  api('input', { x, y, round }).catch(() => { lastInput = ''; }).finally(() => {
    inputActive = false;
    if (pendingInput) {
      pendingInput = false;
      input();
    }
  });
}

window.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  if ((!movement.has(key) && key !== 'f') || state?.phase !== 'play') return;
  event.preventDefault();
  if (event.repeat) return;
  if (key === 'f') {
    api('fire', { round: state.round }).catch(error => notice(error.message));
    return;
  }
  heading = movement.get(key);
  input();
});
window.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !state?.practice) return;
  if (!$('practice-menu').hidden) closePracticeMenu();
  else if (state.phase === 'play' || state.phase === 'salt') openPracticeMenu();
});
setInterval(() => input(true), 200);
for (const button of $('touch').querySelectorAll('button')) {
  button.onclick = () => {
    if (state?.phase !== 'play') return;
    heading = movement.get(button.dataset.key);
    input();
  };
}

function resize() {
  viewWidth = window.innerWidth;
  viewHeight = window.innerHeight;
  ratio = Math.min(devicePixelRatio || 1, 2);
  canvas.width = viewWidth * ratio;
  canvas.height = viewHeight * ratio;
}
window.addEventListener('resize', resize);
resize();

function ellipse(x, y, rx, ry, color, rotation = 0, surface = ctx) {
  surface.beginPath();
  surface.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
  surface.fillStyle = color;
  surface.fill();
}

function hash2(x, y) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// Barreja un color #rrggbb cap al blanc (amount > 0) o cap al negre (< 0).
function shade(hex, amount, alpha = 1) {
  const value = parseInt(hex.slice(1), 16);
  const target = amount >= 0 ? 255 : 0;
  const channels = [16, 8, 0].map(shift => {
    const channel = value >> shift & 255;
    return Math.round(channel + (target - channel) * Math.abs(amount));
  });
  return `rgba(${channels.join(',')},${alpha})`;
}

// Rotllo de llana: esfera amb fils enrotllats que la travessen en diagonal,
// fibres curtes i un vorell suau. Es fa servir com a closca del cargol.
function yarnBall(paint, x, y, radius, color, seed = 0) {
  paint.save();
  paint.translate(x, y);
  const base = paint.createRadialGradient(-radius * .35, -radius * .4, radius * .15, 0, 0, radius * 1.15);
  base.addColorStop(0, shade(color, .45));
  base.addColorStop(.55, color);
  base.addColorStop(1, shade(color, -.22));
  paint.beginPath();
  paint.arc(0, 0, radius, 0, Math.PI * 2);
  paint.fillStyle = base;
  paint.fill();
  paint.clip();
  paint.lineCap = 'round';
  const wrapAngle = (seed % 628) / 100;
  for (const [angle, widthFactor, alpha] of [[wrapAngle, .24, .55], [wrapAngle + 1.9, .15, .35]]) {
    paint.save();
    paint.rotate(angle);
    for (let strand = -3; strand <= 3; strand++) {
      paint.beginPath();
      paint.moveTo(-radius - 3, strand * radius * .38);
      paint.quadraticCurveTo(0, strand * radius * .38 + radius * .48, radius + 3, strand * radius * .38 - radius * .12);
      paint.strokeStyle = shade(color, strand % 2 ? .34 : -.22, alpha);
      paint.lineWidth = radius * widthFactor;
      paint.stroke();
    }
    paint.restore();
  }
  for (let i = 0; i < 26; i++) {
    const angle = i * 2.39996;
    const dist = radius * Math.sqrt((i + .5) / 26);
    const px = Math.cos(angle) * dist;
    const py = Math.sin(angle) * dist;
    paint.beginPath();
    paint.moveTo(px, py);
    paint.lineTo(px + Math.cos(angle + 1) * 4, py + Math.sin(angle + 1) * 4);
    paint.strokeStyle = i % 2 ? 'rgba(255,255,255,.18)' : 'rgba(0,0,0,.14)';
    paint.lineWidth = 1.1;
    paint.stroke();
  }
  paint.restore();

  paint.save();
  paint.translate(x, y);
  paint.beginPath();
  paint.arc(0, 0, radius - .7, 0, Math.PI * 2);
  paint.strokeStyle = shade(color, -.38, .55);
  paint.lineWidth = 1.4;
  paint.stroke();
  ellipse(-radius * .34, -radius * .42, radius * .3, radius * .18, 'rgba(255,255,255,.28)', -.6, paint);
  paint.restore();
}

// Fil solt que s'arrossega darrere la closca, com si el cargol es desfilés.
function yarnTrail(paint, color) {
  const path = () => {
    paint.beginPath();
    paint.moveTo(-22, 10);
    paint.bezierCurveTo(-30, 17, -34, 11, -37, 15);
    paint.quadraticCurveTo(-40, 19, -36, 21);
  };
  paint.save();
  paint.lineCap = 'round';
  path();
  paint.strokeStyle = shade(color, -.08, .95);
  paint.lineWidth = 3;
  paint.stroke();
  path();
  paint.setLineDash([4, 3]);
  paint.strokeStyle = shade(color, .42, .8);
  paint.lineWidth = 1.4;
  paint.stroke();
  paint.setLineDash([]);
  paint.restore();
}

// Flors prerenderitzades com a sprites (4 variants). Es dibuixen amb
// drawImage amb rotació i escala lleugerament variables segons l'id,
// perquè cada flor del mapa sembli única sense cost per frame.
const flowerSize = 48;
const flowerVariants = [
  { petals: 6, length: 17, width: 8.5, deep: '#e8590c', mid: '#ff922b', light: '#ffd8a8', center: ['#fff4e6', '#f08c00', '#343a40'], pollen: '#ffe8cc' },
  { petals: 8, length: 17, width: 6, deep: '#c2255c', mid: '#f06595', light: '#ffd6e7', center: ['#ffe08a', '#fab005', '#e8590c'], pollen: '#a61e00' },
  { petals: 7, length: 16, width: 7.5, deep: '#6741d9', mid: '#9775fa', light: '#ddd0ff', center: ['#e5dbff', '#7048e8', '#4c2a8f'], pollen: '#fff3bf' },
  { petals: 5, length: 16, width: 9.5, deep: '#e6a817', mid: '#fab005', light: '#fff3bf', center: ['#fff9db', '#fd7e14', '#b25b00'], pollen: '#7a3c00' },
];
const flowerSprites = [];

function paintPetal(paint, angle, length, width, variant) {
  // Pètal com un bucle de fil de llana: farcit clar vorejat amb un fil gruixut
  // del color principal i una nervadura trenada discontinua al centre.
  paint.save();
  paint.rotate(angle);
  paint.lineCap = 'round';
  paint.beginPath();
  paint.moveTo(2, 0);
  paint.bezierCurveTo(length * .35, -width, length * .8, -width * .72, length, 0);
  paint.bezierCurveTo(length * .8, width * .72, length * .35, width, 2, 0);
  paint.closePath();
  paint.globalAlpha = .92;
  paint.fillStyle = variant.light;
  paint.fill();
  paint.globalAlpha = 1;
  paint.strokeStyle = variant.mid;
  paint.lineWidth = 4.2;
  paint.stroke();
  paint.beginPath();
  paint.moveTo(4, 0);
  paint.quadraticCurveTo(length * .5, -width * .1, length * .8, 0);
  paint.setLineDash([3, 2.2]);
  paint.strokeStyle = variant.deep + '80';
  paint.lineWidth = 1.5;
  paint.stroke();
  paint.setLineDash([]);
  paint.restore();
}

function paintLeaf(paint, angle, length, width) {
  paint.save();
  paint.rotate(angle);
  const gradient = paint.createLinearGradient(1, 0, length, 0);
  gradient.addColorStop(0, '#2f6b34');
  gradient.addColorStop(1, '#69a861');
  paint.beginPath();
  paint.moveTo(1, 0);
  paint.bezierCurveTo(length * .4, -width, length * .85, -width * .5, length, 0);
  paint.bezierCurveTo(length * .85, width * .5, length * .4, width, 1, 0);
  paint.fillStyle = gradient;
  paint.fill();
  paint.beginPath();
  paint.moveTo(2, 0);
  paint.lineTo(length * .88, 0);
  paint.setLineDash([3, 2.5]);
  paint.strokeStyle = '#f3e5c3b3';
  paint.lineWidth = 1.2;
  paint.stroke();
  paint.setLineDash([]);
  paint.restore();
}

function flowerSprite(index) {
  if (flowerSprites[index]) return flowerSprites[index];
  const variant = flowerVariants[index];
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = flowerSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(flowerSize / 2, flowerSize / 2);

  // Halo suau perquè la flor destaqui sobre l'herba a distància.
  const halo = paint.createRadialGradient(0, 0, 2, 0, 0, 22);
  halo.addColorStop(0, variant.mid + '40');
  halo.addColorStop(1, variant.mid + '00');
  paint.beginPath();
  paint.arc(0, 0, 22, 0, Math.PI * 2);
  paint.fillStyle = halo;
  paint.fill();

  ellipse(2, 5, 15, 9, '#07130a80', .3, paint);
  for (let leaf = 0; leaf < 3; leaf++) {
    paintLeaf(paint, leaf * Math.PI * 2 / 3 + index * .7 + .5, 19, 5.5);
  }
  for (let petal = 0; petal < variant.petals; petal++) {
    paintPetal(paint, petal * Math.PI * 2 / variant.petals + index, variant.length, variant.width, variant);
  }
  for (let petal = 0; petal < variant.petals; petal++) {
    paintPetal(paint, (petal + .5) * Math.PI * 2 / variant.petals + index, variant.length * .6, variant.width * .72, variant);
  }

  const center = paint.createRadialGradient(-2, -2, 1, 0, 0, 7);
  center.addColorStop(0, variant.center[0]);
  center.addColorStop(.65, variant.center[1]);
  center.addColorStop(1, variant.center[2]);
  paint.beginPath();
  paint.arc(0, 0, 6.6, 0, Math.PI * 2);
  paint.fillStyle = center;
  paint.fill();
  ellipse(-2, -2.4, 2.2, 1.3, '#ffffffa6', -.6, paint);
  // Centre com un botó cosit: una creu de fil i el vorell clar.
  paint.lineCap = 'round';
  paint.strokeStyle = variant.center[2];
  paint.lineWidth = 1.7;
  for (const [x1, y1, x2, y2] of [[-3.3, -3.3, 3.3, 3.3], [-3.3, 3.3, 3.3, -3.3]]) {
    paint.beginPath();
    paint.moveTo(x1, y1);
    paint.lineTo(x2, y2);
    paint.stroke();
  }
  paint.beginPath();
  paint.arc(0, 0, 6.1, 0, Math.PI * 2);
  paint.strokeStyle = variant.center[0] + 'cc';
  paint.lineWidth = 1.3;
  paint.stroke();

  // Una goteta de rosada sobre un pètal.
  const dewAngle = index * 1.3 + .8;
  ellipse(Math.cos(dewAngle) * variant.length * .72, Math.sin(dewAngle) * variant.length * .72, 1.7, 1.2, '#e7f5ffd9', dewAngle, paint);

  flowerSprites[index] = sprite;
  return sprite;
}

function flower(x, y, id) {
  const seed = Math.imul(id + 1, 2654435761) >>> 0;
  const index = ((id % 4) + 4) % 4;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((seed % 360) * Math.PI / 180);
  const scale = .92 + (seed % 17) / 100;
  ctx.scale(scale, scale);
  ctx.drawImage(flowerSprite(index), -flowerSize / 2, -flowerSize / 2, flowerSize, flowerSize);
  ctx.restore();
}

function roundedPolyPath(points) {
  const path = new Path2D();
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [sx, sy] = mid(points.at(-1), points[0]);
  path.moveTo(sx, sy);
  points.forEach((point, i) => {
    const [mx, my] = mid(point, points[(i + 1) % points.length]);
    path.quadraticCurveTo(point[0], point[1], mx, my);
  });
  path.closePath();
  return path;
}

function starOutline(scale) {
  return roundedPolyPath(Array.from({ length: 10 }, (_, i) => {
    const angle = i * Math.PI / 5 - Math.PI / 2;
    const radius = (i % 2 ? 8.5 : 17) * scale;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }));
}

const starVariants = [
  { light: '#ffe98a', mid: '#f5c542', deep: '#d99a16' },
  { light: '#fff6d8', mid: '#f2d38a', deep: '#c9a24a' },
  { light: '#d6ecff', mid: '#8ec9f5', deep: '#5b9bd5' },
  { light: '#ffd9e2', mid: '#f5a8c0', deep: '#d97595' },
];
const starSprites = [];

function starSprite(index) {
  if (starSprites[index]) return starSprites[index];
  const variant = starVariants[index];
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = flowerSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(flowerSize / 2, flowerSize / 2);
  const halo = paint.createRadialGradient(0, 0, 2, 0, 0, 23);
  halo.addColorStop(0, variant.mid + '59');
  halo.addColorStop(1, variant.mid + '00');
  paint.beginPath();
  paint.arc(0, 0, 23, 0, Math.PI * 2);
  paint.fillStyle = halo;
  paint.fill();
  ellipse(2, 5, 13, 8, 'rgba(10,12,28,.5)', .3, paint);
  const path = starOutline(1);
  const gradient = paint.createLinearGradient(-12, -13, 12, 13);
  gradient.addColorStop(0, variant.light);
  gradient.addColorStop(.55, variant.mid);
  gradient.addColorStop(1, variant.deep);
  paint.fillStyle = gradient;
  paint.fill(path);
  paint.strokeStyle = '#7a5514';
  paint.lineWidth = 2;
  paint.stroke(path);
  paint.save();
  paint.setLineDash([4, 3]);
  paint.strokeStyle = 'rgba(255,248,225,.9)';
  paint.lineWidth = 1.4;
  paint.stroke(starOutline(.68));
  paint.restore();
  ellipse(0, 0, 3.4, 3.4, '#fff8e1', 0, paint);
  // Destell petit sobre una punta.
  ellipse(9, -12, 1.5, 1.5, 'rgba(255,248,225,.9)', 0, paint);
  starSprites[index] = sprite;
  return sprite;
}

const crumbVariants = [
  { light: '#eec27f', mid: '#cf9a52', deep: '#9c6b32', speck: '#6d451d' },
  { light: '#d9a066', mid: '#b5763a', deep: '#7d4c22', speck: '#4e2e12' },
  { light: '#f0d29a', mid: '#d9b06c', deep: '#a97e3f', speck: '#7a5514' },
  { light: '#e5b978', mid: '#c98d49', deep: '#8f5e2a', speck: '#5d3a16' },
];
const crumbSprites = [];

function crumbSprite(index) {
  if (crumbSprites[index]) return crumbSprites[index];
  const variant = crumbVariants[index];
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = flowerSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(flowerSize / 2, flowerSize / 2);
  const halo = paint.createRadialGradient(0, 0, 2, 0, 0, 22);
  halo.addColorStop(0, variant.mid + '38');
  halo.addColorStop(1, variant.mid + '00');
  paint.beginPath();
  paint.arc(0, 0, 22, 0, Math.PI * 2);
  paint.fillStyle = halo;
  paint.fill();
  ellipse(2, 5, 13, 8, 'rgba(60,35,10,.45)', .3, paint);
  ellipse(-12, 8, 4, 3, variant.mid, .4, paint);
  ellipse(13, 9, 3, 2.2, variant.light, -.3, paint);
  const turn = index * .8;
  const jitter = [0, 1.5, -1, 2, -1.5, 1, 0, -2, 1.5];
  const points = jitter.map((value, i) => {
    const angle = i / jitter.length * Math.PI * 2 + turn;
    const x = Math.cos(angle) * (13.5 + value);
    const y = Math.sin(angle) * (10.5 + value * .7);
    return [x, y];
  });
  const path = roundedPolyPath(points);
  const gradient = paint.createLinearGradient(-10, -10, 11, 11);
  gradient.addColorStop(0, variant.light);
  gradient.addColorStop(.55, variant.mid);
  gradient.addColorStop(1, variant.deep);
  paint.fillStyle = gradient;
  paint.fill(path);
  paint.strokeStyle = '#7a4a21';
  paint.lineWidth = 2;
  paint.stroke(path);
  ellipse(-4, -4, 5, 3, 'rgba(255,244,214,.6)', -.5, paint);
  for (const [sx, sy] of [[-5, -1], [4, -5], [6, 3], [-2, 5]]) {
    const x = sx * Math.cos(turn) - sy * Math.sin(turn);
    const y = sx * Math.sin(turn) + sy * Math.cos(turn);
    ellipse(x, y, 1.4, 1.1, variant.speck, .4, paint);
  }
  crumbSprites[index] = sprite;
  return sprite;
}

const mushroomVariants = [
  { light: '#e8735f', mid: '#c23b2e', deep: '#8e2a20', spot: '#fff6e8' },
  { light: '#cf9a5e', mid: '#a9713a', deep: '#7d4c22', spot: '#e8cfa0' },
  { light: '#b9a0ff', mid: '#8a6fe8', deep: '#5f3dc4', spot: '#f0e9ff' },
  { light: '#b5bd63', mid: '#8a943e', deep: '#5f6b28', spot: '#eef0d0' },
];
const mushroomSprites = [];

function mushroomSprite(index) {
  if (mushroomSprites[index]) return mushroomSprites[index];
  const variant = mushroomVariants[index];
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = flowerSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(flowerSize / 2, flowerSize / 2);
  const halo = paint.createRadialGradient(0, 0, 2, 0, 0, 22);
  halo.addColorStop(0, variant.mid + '38');
  halo.addColorStop(1, variant.mid + '00');
  paint.beginPath();
  paint.arc(0, 0, 22, 0, Math.PI * 2);
  paint.fillStyle = halo;
  paint.fill();
  ellipse(1, 13, 14, 5, 'rgba(40,25,10,.45)', 0, paint);
  // Herba a la base de la tija.
  paint.lineCap = 'round';
  for (const [gx, tilt] of [[-9, -.4], [-4, -.15], [5, .2], [10, .45]]) {
    paint.beginPath();
    paint.moveTo(gx, 13);
    paint.quadraticCurveTo(gx + tilt * 6, 8, gx + tilt * 11, 6);
    paint.strokeStyle = '#5d8a4e';
    paint.lineWidth = 1.8;
    paint.stroke();
  }
  // Tija crema.
  const stemGradient = paint.createLinearGradient(-6, 0, 6, 14);
  stemGradient.addColorStop(0, '#f6ead2');
  stemGradient.addColorStop(1, '#d9c9a8');
  paint.beginPath();
  paint.moveTo(-6, -1);
  paint.bezierCurveTo(-7, 5, -8, 10, -7, 13);
  paint.quadraticCurveTo(0, 15.5, 7, 13);
  paint.bezierCurveTo(8, 10, 7, 5, 6, -1);
  paint.closePath();
  paint.fillStyle = stemGradient;
  paint.fill();
  paint.strokeStyle = '#4a3421';
  paint.lineWidth = 1.8;
  paint.stroke();
  // Barret amb taques.
  const capGradient = paint.createLinearGradient(-16, -14, 16, 4);
  capGradient.addColorStop(0, variant.light);
  capGradient.addColorStop(.55, variant.mid);
  capGradient.addColorStop(1, variant.deep);
  paint.beginPath();
  paint.moveTo(-17, 2);
  paint.bezierCurveTo(-13, -11, -6, -16, 0, -16);
  paint.bezierCurveTo(6, -16, 13, -11, 17, 2);
  paint.quadraticCurveTo(0, 7, -17, 2);
  paint.closePath();
  paint.fillStyle = capGradient;
  paint.fill();
  paint.strokeStyle = '#4a3421';
  paint.lineWidth = 2.2;
  paint.stroke();
  paint.save();
  paint.clip();
  paint.strokeStyle = variant.deep + '80';
  paint.lineWidth = 1.4;
  for (const gx of [-8, -3, 2, 7]) {
    paint.beginPath();
    paint.moveTo(gx, 2);
    paint.lineTo(gx * 1.4, 6);
    paint.stroke();
  }
  const turn = index * .7;
  for (const [sx, sy, sr] of [[-8, -8, 3.2], [5, -11, 2.6], [10, -3, 2], [-2, -3, 1.8]]) {
    const x = sx * Math.cos(turn) - sy * Math.sin(turn);
    const y = sx * Math.sin(turn) + sy * Math.cos(turn);
    ellipse(x, y, sr, sr * .72, variant.spot, .4, paint);
  }
  ellipse(-7, -9, 5, 2.6, 'rgba(255,255,255,.35)', -.5, paint);
  paint.restore();
  mushroomSprites[index] = sprite;
  return sprite;
}

function pickup(item) {
  const map = state?.map ?? 'meadow';
  if (map === 'meadow') {
    flower(item.x, item.y, item.id);
    return;
  }
  const index = ((item.id % 4) + 4) % 4;
  const sprite = map === 'moon' ? starSprite(index) : map === 'forest' ? mushroomSprite(index) : crumbSprite(index);
  const seed = Math.imul(item.id + 1, 2654435761) >>> 0;
  ctx.save();
  ctx.translate(item.x, item.y);
  // Els bolets són de perfil: només una lleugera inclinació, no cap per avall.
  const rotation = map === 'forest' ? (seed % 30) - 15 : seed % 360;
  ctx.rotate(rotation * Math.PI / 180);
  const scale = .92 + (seed % 17) / 100;
  ctx.scale(scale, scale);
  ctx.drawImage(sprite, -flowerSize / 2, -flowerSize / 2, flowerSize, flowerSize);
  ctx.restore();
}

function hitsObstacle(x, y, radius = 20) {
  return (state?.obstacles ?? []).some(obstacle => {
    if (obstacle.r !== undefined) return Math.hypot(x - obstacle.x, y - obstacle.y) < radius + obstacle.r;
    const cx = clamp(x, obstacle.x, obstacle.x + obstacle.w);
    const cy = clamp(y, obstacle.y, obstacle.y + obstacle.h);
    return Math.hypot(x - cx, y - cy) < radius;
  });
}

const snailSprites = new Map();
const snailSpriteSize = 84;

function paintSpecialShell(paint, color, shape) {
  // Closques especials com a aplicacions de feltre cosides: silueta
  // arrodonida amb degradat de llana, ombra i llum suaus retallats a la
  // silueta, i una costura discontinua interior que uneix tot el conjunt.
  const ink = '#4a3421';
  const cream = '#f6ead2';
  const felt = paint.createLinearGradient(-22, -24, 20, 22);
  felt.addColorStop(0, shade(color, .34));
  felt.addColorStop(.55, color);
  felt.addColorStop(1, shade(color, -.16));
  paint.save();
  paint.translate(-8, -2);
  paint.lineJoin = 'round';
  paint.lineCap = 'round';

  const roundedPath = points => {
    const path = new Path2D();
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const [sx, sy] = mid(points.at(-1), points[0]);
    path.moveTo(sx, sy);
    points.forEach((point, i) => {
      const [mx, my] = mid(point, points[(i + 1) % points.length]);
      path.quadraticCurveTo(point[0], point[1], mx, my);
    });
    path.closePath();
    return path;
  };
  const starPath = scale => roundedPath(Array.from({ length: 10 }, (_, i) => {
    const angle = i * Math.PI / 5 - Math.PI / 2;
    const radius = (i % 2 ? 11 : 23.5) * scale;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }));
  const blobPath = scale => roundedPath(Array.from({ length: 10 }, (_, i) => {
    const angle = i / 10 * Math.PI * 2 + .18;
    const jitter = [0, -2, 1.5, -1, 2, -1.5, 1, 0, -2, 1.5][i] * scale;
    return [Math.cos(angle) * (23 + jitter) * scale, Math.sin(angle) * (18 + jitter * .7) * scale];
  }));
  const shellPath = () => {
    const path = new Path2D();
    path.moveTo(0, 19);
    path.bezierCurveTo(-10, 14, -20, 10, -22, 0);
    path.bezierCurveTo(-23, -6, -21, -11, -17, -12);
    for (let i = 0; i < 4; i++) path.quadraticCurveTo(-17 + i * 8.5 + 4.25, -19, -17 + (i + 1) * 8.5, -12);
    path.bezierCurveTo(21, -11, 23, -6, 22, 0);
    path.bezierCurveTo(20, 10, 10, 14, 0, 19);
    path.closePath();
    return path;
  };
  const capPath = () => {
    const path = new Path2D();
    path.moveTo(-24, 4);
    path.bezierCurveTo(-20, -14, -10, -20, 0, -20);
    path.bezierCurveTo(10, -20, 20, -14, 24, 4);
    path.quadraticCurveTo(12, 9, 0, 9);
    path.quadraticCurveTo(-12, 9, -24, 4);
    path.closePath();
    return path;
  };
  const feltShape = (path, details) => {
    paint.fillStyle = felt;
    paint.strokeStyle = ink;
    paint.lineWidth = 2.6;
    paint.fill(path);
    paint.stroke(path);
    paint.save();
    paint.clip(path);
    ellipse(-11, -13, 15, 8, 'rgba(255,255,255,.18)', -.5, paint);
    ellipse(0, 19, 24, 10, 'rgba(0,0,0,.13)', 0, paint);
    details?.();
    paint.restore();
  };
  const stitch = (path, scale = .84, cx = 0, cy = 0) => {
    paint.save();
    paint.translate(cx, cy);
    paint.scale(scale, scale);
    paint.translate(-cx, -cy);
    paint.setLineDash([5, 4]);
    paint.strokeStyle = 'rgba(255,244,214,.9)';
    paint.lineWidth = 1.9;
    paint.stroke(path);
    paint.setLineDash([]);
    paint.restore();
  };
  const button = (x, y, r) => {
    ellipse(x, y, r, r, cream, 0, paint);
    paint.beginPath();
    paint.arc(x, y, r - .7, 0, Math.PI * 2);
    paint.strokeStyle = ink;
    paint.lineWidth = 1.6;
    paint.stroke();
    paint.lineWidth = 1.4;
    for (const [x1, y1, x2, y2] of [[-1, -1, 1, 1], [-1, 1, 1, -1]]) {
      paint.beginPath();
      paint.moveTo(x + x1 * r * .45, y + y1 * r * .45);
      paint.lineTo(x + x2 * r * .45, y + y2 * r * .45);
      paint.stroke();
    }
  };

  switch (shape) {
    case 'star': {
      const path = starPath(1);
      feltShape(path, () => button(0, 0, 6));
      stitch(starPath(1), .68);
      break;
    }
    case 'seashell': {
      const path = shellPath();
      feltShape(path, () => {
        for (const [ex, ey] of [[-18, -8], [-12, -14], [-4, -16], [4, -16], [12, -14], [18, -8]]) {
          paint.beginPath();
          paint.moveTo(0, 15);
          paint.quadraticCurveTo(ex * .45, 2, ex, ey);
          paint.strokeStyle = shade(color, -.28, .6);
          paint.lineWidth = 2.3;
          paint.stroke();
          paint.beginPath();
          paint.moveTo(-1, 15);
          paint.quadraticCurveTo(ex * .45 - 1, 2, ex - 1, ey);
          paint.strokeStyle = 'rgba(255,244,214,.4)';
          paint.lineWidth = 1;
          paint.stroke();
        }
        ellipse(0, 15, 6, 4, shade(color, -.25), 0, paint);
      });
      stitch(path, .82, 0, 2);
      break;
    }
    case 'tv': {
      paint.strokeStyle = ink;
      paint.lineWidth = 3;
      for (const [tx, ty] of [[-14, -24], [8, -24]]) {
        paint.beginPath();
        paint.moveTo(0, -13);
        paint.lineTo(tx, ty);
        paint.stroke();
        ellipse(tx, ty, 3.4, 3.4, cream, 0, paint);
        paint.beginPath();
        paint.arc(tx, ty, 2.1, 0, Math.PI * 2);
        paint.strokeStyle = ink;
        paint.lineWidth = 1.2;
        paint.stroke();
        paint.strokeStyle = ink;
        paint.lineWidth = 3;
      }
      for (const fx of [-16, 7]) {
        paint.beginPath();
        paint.roundRect(fx, 15, 9, 7, 3);
        paint.fillStyle = ink;
        paint.fill();
      }
      const body = new Path2D();
      body.roundRect(-22, -14, 44, 33, 9);
      feltShape(body, () => {
        paint.beginPath();
        paint.roundRect(-16, -8, 26, 21, 7);
        paint.fillStyle = '#2e2620';
        paint.fill();
        paint.beginPath();
        paint.moveTo(-12, -6);
        paint.lineTo(-3, -6);
        paint.lineTo(-9, 10);
        paint.lineTo(-14, 10);
        paint.closePath();
        paint.fillStyle = 'rgba(255,255,255,.16)';
        paint.fill();
        ellipse(-4, -2, 2, 1.4, 'rgba(255,255,255,.35)', -.5, paint);
        for (const by of [-3, 4]) {
          ellipse(14.5, by, 2.7, 2.7, cream, 0, paint);
          ellipse(14.5, by, .9, .9, ink, 0, paint);
        }
        paint.strokeStyle = 'rgba(246,234,210,.75)';
        paint.lineWidth = 1.6;
        for (const sy of [10, 14]) {
          paint.beginPath();
          paint.moveTo(12, sy);
          paint.lineTo(18, sy);
          paint.stroke();
        }
      });
      const inset = new Path2D();
      inset.roundRect(-18.5, -10.5, 37, 26, 7);
      stitch(inset, 1);
      break;
    }
    case 'sponge': {
      const path = blobPath(1);
      feltShape(path, () => {
        for (const [x, y, r] of [[-13, -7, 4.6], [-4, 7, 3.4], [3, -10, 3], [11, -2, 4.2], [-11, 9, 2.8], [6, 10, 2.4], [14, 8, 2]]) {
          ellipse(x, y, r, r * .78, shade(color, -.3, .55), .3, paint);
          ellipse(x - r * .25, y - r * .25, r * .42, r * .34, shade(color, -.45, .6), .3, paint);
        }
      });
      stitch(path, .85);
      break;
    }
    case 'frog': {
      // Contorn únic: cap ample amb dues protuberàncies per als ulls.
      const path = roundedPath([
        [-11, -19], [-4, -15], [0, -12], [4, -15],
        [11, -19], [18, -16], [22, -8], [23, 2], [20, 11], [12, 18],
        [0, 20], [-12, 18], [-20, 11], [-23, 2], [-22, -8], [-18, -16],
      ]);
      feltShape(path, () => {
        for (const side of [-1, 1]) {
          ellipse(side * 11, -11, 5.4, 5.4, '#fff6dd', 0, paint);
          paint.beginPath();
          paint.arc(side * 11, -11, 5, 0, Math.PI * 2);
          paint.strokeStyle = ink;
          paint.lineWidth = 1.5;
          paint.stroke();
          ellipse(side * 11, -12, 2.7, 2.7, ink, 0, paint);
          ellipse(side * 11 - 1, -13.2, 1, 1, '#ffffff', 0, paint);
          ellipse(side * 15, 4, 3.8, 2.3, 'rgba(232,154,122,.55)', .2, paint);
        }
        ellipse(-3, 1, 1, 1.4, 'rgba(74,52,33,.65)', 0, paint);
        ellipse(3, 1, 1, 1.4, 'rgba(74,52,33,.65)', 0, paint);
        paint.beginPath();
        paint.moveTo(-9, 6);
        paint.quadraticCurveTo(0, 12.5, 9, 6);
        paint.strokeStyle = ink;
        paint.lineWidth = 2;
        paint.stroke();
      });
      // Costura només a la part baixa de la cara, sense travessar els ulls.
      const inset = new Path2D();
      inset.ellipse(0, 2, 19, 15, 0, Math.PI * .15, Math.PI * .85);
      stitch(inset, 1);
      break;
    }
    case 'mushroom': {
      const stalk = new Path2D();
      stalk.moveTo(-8, 3);
      stalk.lineTo(8, 3);
      stalk.quadraticCurveTo(11, 13, 9, 20);
      stalk.quadraticCurveTo(0, 23, -9, 20);
      stalk.quadraticCurveTo(-11, 13, -8, 3);
      stalk.closePath();
      paint.fillStyle = cream;
      paint.strokeStyle = ink;
      paint.lineWidth = 2.6;
      paint.fill(stalk);
      paint.stroke(stalk);
      paint.save();
      paint.setLineDash([4, 3]);
      paint.strokeStyle = '#b39b6b';
      paint.lineWidth = 1.5;
      paint.beginPath();
      paint.moveTo(0, 8);
      paint.lineTo(0, 19);
      paint.stroke();
      paint.restore();
      const cap = capPath();
      feltShape(cap, () => {
        for (const [x, y, r] of [[-11, -7, 4.6], [3, -12, 5.4], [13, -4, 3.4], [-2, -2, 3]]) {
          ellipse(x, y, r, r * .82, cream, .2, paint);
        }
        paint.beginPath();
        paint.moveTo(-22, 3);
        paint.quadraticCurveTo(0, 11, 22, 3);
        paint.strokeStyle = shade(color, -.32, .7);
        paint.lineWidth = 2.2;
        paint.stroke();
      });
      stitch(cap, .84, 0, 1);
      break;
    }
  }
  paint.restore();
}

function paintSnail(color, shape) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = snailSpriteSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(snailSpriteSize / 2, snailSpriteSize / 2);
  const body = '#e6d7b4';
  ellipse(-1, 5, 33, 17, '#1d130980', 0, paint);
  yarnTrail(paint, color);

  paint.beginPath();
  paint.moveTo(-33, 4);
  paint.bezierCurveTo(-31, -3, -19, -8, -8, -9);
  paint.bezierCurveTo(5, -11, 12, -16, 23, -12);
  paint.bezierCurveTo(36, -10, 37, 8, 25, 13);
  paint.bezierCurveTo(13, 19, -21, 12, -33, 4);
  paint.fillStyle = body;
  paint.fill();

  // Costura de feltre vora la base del cos i galta rosada.
  paint.beginPath();
  paint.moveTo(-27, 9);
  paint.quadraticCurveTo(0, 19, 26, 10);
  paint.setLineDash([5, 4]);
  paint.strokeStyle = '#b39b6b';
  paint.lineWidth = 1.6;
  paint.stroke();
  paint.setLineDash([]);
  ellipse(29, 4, 4, 2.5, '#e89a7a59', 0, paint);

  paint.strokeStyle = body;
  paint.lineWidth = 3.8;
  paint.lineCap = 'round';
  for (const side of [-1, 1]) {
    paint.beginPath();
    paint.moveTo(23, side * 8);
    paint.quadraticCurveTo(30, side * 10, 35, side * 17);
    paint.stroke();
    ellipse(26, side * 5, 1.8, 1.8, '#454a29', 0, paint);
  }
  ellipse(32, 0, .9, 2, '#66683b', 0, paint);

  if (shape !== 'normal') {
    paintSpecialShell(paint, color, shape);
    // Fibres de llana sobre les closques especials, com si fossin de feltre.
    paint.save();
    paint.translate(-8, -2);
    paint.beginPath();
    paint.ellipse(0, 0, 25, 22, 0, 0, Math.PI * 2);
    paint.clip();
    paint.lineCap = 'round';
    for (let i = 0; i < 22; i++) {
      const seed = hash2(i, 7);
      const px = seed % 49 - 24;
      const py = (seed >>> 8) % 43 - 21;
      paint.beginPath();
      paint.moveTo(px, py);
      paint.lineTo(px + 4, py + 2);
      paint.strokeStyle = i % 2 ? 'rgba(255,255,255,.16)' : 'rgba(0,0,0,.12)';
      paint.lineWidth = 1.1;
      paint.stroke();
    }
    paint.restore();
    return sprite;
  }

  yarnBall(paint, -8, -2, 21.5, color, 1);
  return sprite;
}

function shellSprite(color, shape) {
  const key = `${color}:${shape}`;
  if (!snailSprites.has(key)) {
    if (snailSprites.size >= 16) snailSprites.delete(snailSprites.keys().next().value);
    snailSprites.set(key, paintSnail(color, shape));
  }
  return snailSprites.get(key);
}

function paintShellPreview(preview, color, shape) {
  const key = `${color}:${shape}`;
  if (preview.dataset.shell === key) return;
  preview.dataset.shell = key;
  const paint = preview.getContext('2d');
  paint.clearRect(0, 0, preview.width, preview.height);
  paint.drawImage(shellSprite(color, shape), 13, -19, 142, 142);
}

function drawShellPreview() {
  paintShellPreview($('shell-preview'), $('shell-color').value, $('shell-shape').value);
}

function drawPracticePreview() {
  paintShellPreview($('practice-preview'), $('practice-color').value, $('practice-shape').value);
}

function snail(x, y, angle, color, protectedShell, shape = 'normal') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (protectedShell) ellipse(0, 0, 37, 28, '#ffdf8a59');
  const offset = -snailSpriteSize / 2;
  ctx.drawImage(shellSprite(color, shape), offset, offset, snailSpriteSize, snailSpriteSize);
  ctx.restore();
}

function ground(left, top, width, height, surface = ctx, map = 'meadow') {
  if (map === 'house') return groundHouse(left, top, width, height, surface);
  if (map === 'forest') return groundForest(left, top, width, height, surface);
  if (map === 'moon') return groundMoon(left, top, width, height, surface);
  return groundMeadow(left, top, width, height, surface);
}

function groundMeadow(left, top, width, height, surface = ctx) {
  // La manta: base de llana verda en degradat diagonal amb puntades de punt.
  const base = surface.createLinearGradient(left, top, left + width, top + height);
  base.addColorStop(0, '#2e4a2c');
  base.addColorStop(.5, '#243d24');
  base.addColorStop(1, '#334f2e');
  surface.fillStyle = base;
  surface.fillRect(left, top, width, height);

  surface.lineCap = 'round';
  surface.lineJoin = 'round';
  const stitchW = 18;
  const stitchH = 20;
  let rowIndex = Math.floor(top / stitchH);
  for (let y = Math.floor(top / stitchH) * stitchH; y < top + height; y += stitchH, rowIndex++) {
    const offset = rowIndex % 2 ? stitchW / 2 : 0;
    for (let x = Math.floor(left / stitchW) * stitchW + offset; x < left + width; x += stitchW) {
      for (const [dy, style] of [[1.5, 'rgba(0,0,0,.10)'], [0, 'rgba(255,255,255,.055)']]) {
        surface.beginPath();
        surface.moveTo(x - 5, y + dy);
        surface.lineTo(x, y + 5 + dy);
        surface.lineTo(x + 5, y + dy);
        surface.strokeStyle = style;
        surface.lineWidth = 3.2;
        surface.stroke();
      }
    }
  }

  // Grans taques de vegetació amb vores difuses per donar-hi profunditat.
  const tile = 128;
  const patches = ['38,64,36', '48,72,40', '32,54,32', '54,78,44'];
  for (let y = Math.floor(top / tile); y * tile < top + height; y++) {
    for (let x = Math.floor(left / tile); x * tile < left + width; x++) {
      const seed = hash2(x, y);
      const px = x * tile + 24 + seed % 80;
      const py = y * tile + 24 + (seed >>> 8) % 80;
      const rx = 58 + (seed >>> 3) % 38;
      const ry = 32 + (seed >>> 6) % 24;
      const fade = surface.createRadialGradient(0, 0, 0, 0, 0, rx);
      fade.addColorStop(0, `rgba(${patches[seed % 4]},.5)`);
      fade.addColorStop(1, `rgba(${patches[seed % 4]},0)`);
      surface.save();
      surface.translate(px, py);
      surface.rotate(((seed >>> 9) % 628) / 100);
      surface.scale(1, ry / rx);
      surface.beginPath();
      surface.arc(0, 0, rx, 0, Math.PI * 2);
      surface.fillStyle = fade;
      surface.fill();
      surface.restore();
    }
  }

  // Detall fi: bucles d'herba de llana i, de tant en tant, trèvol de
  // feltre, botons, un pegat cosit, rosada o una fulla caiguda.
  surface.lineCap = 'round';
  const bladeColors = ['#335433cc', '#3d6339cc', '#2a472ecc', '#4a7340cc'];
  for (let y = Math.floor(top / 64); y * 64 < top + height; y++) {
    for (let x = Math.floor(left / 64); x * 64 < left + width; x++) {
      const seed = hash2(x * 7 + 13, y * 7 + 29);
      const px = x * 64 + 8 + seed % 48;
      const py = y * 64 + 12 + (seed >>> 8) % 42;

      if (seed % 4 !== 0) {
        // Flocs d'herba com bucles de fil de llana verds.
        const blades = 3 + (seed % 2);
        for (let blade = 0; blade < blades; blade++) {
          const offset = (blade - (blades - 1) / 2) * 4;
          const lean = ((seed >>> (3 + blade * 3)) % 7) - 3;
          const tipY = py - 13 - ((seed >>> blade) % 7);
          surface.beginPath();
          surface.moveTo(px + offset, py);
          surface.quadraticCurveTo(px + offset + lean, tipY, px + offset + lean * 1.6 + 3, py);
          surface.strokeStyle = blade === 1 ? '#5d8a4ecc' : bladeColors[(seed >>> (6 + blade)) % 4];
          surface.lineWidth = 2.4;
          surface.stroke();
        }
      }

      const kind = seed % 10;
      if (kind === 0) {
        // Trèvol de feltre
        for (let leaf = 0; leaf < 3; leaf++) {
          const angle = leaf * Math.PI * 2 / 3 + seed % 3;
          ellipse(px + 14 + Math.cos(angle) * 4, py - 9 + Math.sin(angle) * 3, 4, 3.2,
            leaf % 2 ? '#3f6b3a' : '#4d7d45', angle, surface);
        }
        ellipse(px + 14, py - 9, 1.2, 1.2, '#f3e5c3', 0, surface);
      } else if (kind === 1) {
        // Botons cosits a la manta
        for (const [bx, by, br] of [[13, -9, 4.6], [20, -6, 3]]) {
          ellipse(px + bx, py + by, br, br * .82, '#cbb590', .4, surface);
          surface.beginPath();
          surface.ellipse(px + bx, py + by, br - .8, br * .82 - .7, .4, 0, Math.PI * 2);
          surface.strokeStyle = '#8a7350';
          surface.lineWidth = 1.1;
          surface.stroke();
          for (const [hx, hy] of [[-1.4, -1], [1.4, -1], [-1.4, 1], [1.4, 1]]) {
            ellipse(px + bx + hx, py + by + hy, .8, .8, '#5d4c33', 0, surface);
          }
        }
      } else if (kind === 2 && (seed >>> 12) % 2 === 0) {
        // Pegat de feltre marró amb costura discontinua
        const cx = px + 14;
        const cy = py - 10;
        ellipse(cx, cy, 12, 7.5, '#6b513980', seed % 3, surface);
        surface.beginPath();
        surface.ellipse(cx, cy, 9.8, 5.6, seed % 3, 0, Math.PI * 2);
        surface.setLineDash([4, 3]);
        surface.strokeStyle = '#f3e5c3b3';
        surface.lineWidth = 1.3;
        surface.stroke();
        surface.setLineDash([]);
      } else if (kind === 3) {
        // Rosada
        ellipse(px + 12, py - 12, 1.8, 1.2, '#dff3ff99', -.4, surface);
        ellipse(px + 17, py - 7, 1.3, .9, '#dff3ff80', .5, surface);
      } else if (kind === 4) {
        // Fulla caiguda
        const angle = (seed % 628) / 100;
        ellipse(px + 13, py - 10, 7, 3.2, '#7d9b57a6', angle, surface);
        surface.beginPath();
        surface.moveTo(px + 13 - Math.cos(angle) * 6, py - 10 - Math.sin(angle) * 6);
        surface.lineTo(px + 13 + Math.cos(angle) * 6, py - 10 + Math.sin(angle) * 6);
        surface.setLineDash([3, 2.5]);
        surface.strokeStyle = '#f3e5c3a6';
        surface.lineWidth = 1.1;
        surface.stroke();
        surface.setLineDash([]);
      }
    }
  }
}

function blanketEdge(width, height, surface = ctx) {
  // Vora trenada de la manta que marca el límit jugable del mapa:
  // banda mostassa, costures discontinues i nusos de llana periòdics.
  surface.save();
  surface.strokeStyle = '#7a5c33';
  surface.lineWidth = 30;
  surface.strokeRect(0, 0, width, height);
  surface.strokeStyle = '#c9a24a';
  surface.lineWidth = 22;
  surface.strokeRect(0, 0, width, height);

  const knot = (x, y, radius, seed) => {
    ellipse(x, y, radius, radius * .85, seed % 2 ? '#e8cf9a' : '#dcb566', seed % 3, surface);
    surface.beginPath();
    surface.moveTo(x - radius, y - radius * .2);
    surface.quadraticCurveTo(x, y + radius * .5, x + radius, y - radius * .3);
    surface.strokeStyle = '#8a6d3b';
    surface.lineWidth = 1.6;
    surface.stroke();
  };
  for (let x = 24; x <= width; x += 44) {
    knot(x, 9, 7, hash2(x, 1));
    knot(x, height - 9, 7, hash2(x, 3));
  }
  for (let y = 40; y < height; y += 44) {
    knot(9, y, 7, hash2(y, 5));
    knot(width - 9, y, 7, hash2(y, 7));
  }
  knot(11, 11, 13, hash2(1, 1));
  knot(width - 11, 11, 13, hash2(2, 2));
  knot(11, height - 11, 13, hash2(3, 3));
  knot(width - 11, height - 11, 13, hash2(4, 4));

  surface.setLineDash([12, 9]);
  surface.strokeStyle = '#f3e5c3cc';
  surface.lineWidth = 3;
  surface.strokeRect(21, 21, width - 42, height - 42);
  surface.setLineDash([6, 7]);
  surface.strokeStyle = 'rgba(255,255,255,.35)';
  surface.lineWidth = 2;
  surface.strokeRect(31, 31, width - 62, height - 62);
  surface.setLineDash([]);
  surface.restore();
}

function drawFurniture(surface, obstacle) {
  const ink = '#4a3421';
  const rrect = (x, y, w, h, r) => {
    surface.beginPath();
    surface.roundRect(x, y, w, h, r);
  };
  const panel = (x, y, w, h, r, light, dark) => {
    const gradient = surface.createLinearGradient(x, y, x + w, y + h);
    gradient.addColorStop(0, light);
    gradient.addColorStop(1, dark);
    rrect(x, y, w, h, r);
    surface.fillStyle = gradient;
    surface.fill();
    surface.strokeStyle = ink;
    surface.lineWidth = 3;
    surface.stroke();
  };
  const stitchRect = (x, y, w, h, r) => {
    surface.save();
    surface.setLineDash([6, 5]);
    surface.strokeStyle = 'rgba(255,244,214,.85)';
    surface.lineWidth = 2;
    rrect(x, y, w, h, r);
    surface.stroke();
    surface.restore();
  };

  if (obstacle.r !== undefined) {
    ellipse(obstacle.x + 6, obstacle.y + 8, obstacle.r, obstacle.r * .82, 'rgba(40,20,8,.25)', 0, surface);
  } else {
    rrect(obstacle.x + 7, obstacle.y + 9, obstacle.w, obstacle.h, 16);
    surface.fillStyle = 'rgba(40,20,8,.25)';
    surface.fill();
  }

  const sofaFamily = (x, y, w, h, withPillows) => {
    panel(x, y, w, h, 22, '#5b8399', '#3e5e73');
    panel(x + 9, y + 9, w - 18, h * .34, 14, '#456b80', '#2f4b5c');
    panel(x + 9, y + h * .42, w - 18, h * .5, 14, '#6b93a8', '#527d94');
    panel(x + 5, y + 9, 25, h - 18, 11, '#456b80', '#2f4b5c');
    panel(x + w - 30, y + 9, 25, h - 18, 11, '#456b80', '#2f4b5c');
    if (w > 200) {
      surface.beginPath();
      surface.moveTo(x + w / 2, y + h * .46);
      surface.lineTo(x + w / 2, y + h * .9);
      surface.strokeStyle = 'rgba(74,52,33,.55)';
      surface.lineWidth = 2.5;
      surface.stroke();
    }
    if (withPillows) {
      for (const [px, py, color, tilt] of [[x + 58, y + h * .66, '#f0c75e', -.2], [x + w - 58, y + h * .66, '#f6ead2', .18]]) {
        surface.save();
        surface.translate(px, py);
        surface.rotate(tilt);
        rrect(-22, -15, 44, 30, 9);
        surface.fillStyle = color;
        surface.fill();
        surface.strokeStyle = ink;
        surface.lineWidth = 2.4;
        surface.stroke();
        surface.restore();
      }
    }
    stitchRect(x + 12, y + 12, w - 24, h - 24, 16);
  };

  if (obstacle.r !== undefined) {
    const { x: cx, y: cy, r } = obstacle;
    if (obstacle.type === 'lamp') {
      const glow = surface.createRadialGradient(cx, cy, r * .4, cx, cy, r * 2.8);
      glow.addColorStop(0, 'rgba(255,214,120,.32)');
      glow.addColorStop(1, 'rgba(255,214,120,0)');
      surface.beginPath();
      surface.arc(cx, cy, r * 2.8, 0, Math.PI * 2);
      surface.fillStyle = glow;
      surface.fill();
      ellipse(cx, cy, r, r * .88, '#f3d98a', 0, surface);
      surface.beginPath();
      surface.arc(cx, cy, r - 1.2, 0, Math.PI * 2);
      surface.strokeStyle = ink;
      surface.lineWidth = 2.6;
      surface.stroke();
      ellipse(cx, cy, r * .62, r * .52, '#e5b95e', 0, surface);
      ellipse(cx, cy, 3.5, 3.5, ink, 0, surface);
    } else if (obstacle.type === 'stump') {
      ellipse(cx, cy, r, r, '#7a5638', 0, surface);
      surface.beginPath();
      surface.arc(cx, cy, r - 1, 0, Math.PI * 2);
      surface.strokeStyle = ink;
      surface.lineWidth = 2.6;
      surface.stroke();
      ellipse(cx, cy, r * .72, r * .72, '#c9a877', 0, surface);
      for (const fraction of [.52, .34]) {
        surface.beginPath();
        surface.arc(cx, cy, r * fraction, 0, Math.PI * 2);
        surface.strokeStyle = 'rgba(122,85,20,.6)';
        surface.lineWidth = 1.8;
        surface.stroke();
      }
      ellipse(cx, cy, r * .12, r * .12, '#8a6d3b', 0, surface);
      ellipse(cx - r * .42, cy - r * .36, r * .26, r * .16, 'rgba(90,120,70,.85)', -.6, surface);
    } else {
      surface.save();
      surface.lineCap = 'round';
      for (let i = 0; i < 7; i++) {
        surface.save();
        surface.translate(cx, cy);
        surface.rotate(i * Math.PI * 2 / 7 + .4);
        ellipse(r * .52, 0, r * .55, r * .22, i % 2 ? '#4d7d45' : '#63945a', 0, surface);
        surface.restore();
      }
      surface.restore();
      ellipse(cx, cy, r, r, '#b0633a', 0, surface);
      surface.beginPath();
      surface.arc(cx, cy, r - 1, 0, Math.PI * 2);
      surface.strokeStyle = ink;
      surface.lineWidth = 2.6;
      surface.stroke();
      ellipse(cx, cy, r * .68, r * .68, '#4a3421', 0, surface);
      ellipse(cx, cy, r * .3, r * .24, '#63945a', 0, surface);
    }
    return;
  }

  const { x, y, w, h } = obstacle;
  switch (obstacle.type) {
    case 'sofa':
      sofaFamily(x, y, w, h, true);
      break;
    case 'armchair':
      sofaFamily(x, y, w, h, false);
      break;
    case 'log': {
      const horizontal = w > h;
      panel(x, y, w, h, Math.min(w, h) / 2, '#8a5f36', '#5d3f27');
      surface.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const off = (i + 1) * (Math.min(w, h) / 4);
        surface.beginPath();
        if (horizontal) {
          surface.moveTo(x + 18, y + off);
          surface.quadraticCurveTo(x + w / 2, y + off + (i % 2 ? 2 : -2), x + w - 18, y + off);
        } else {
          surface.moveTo(x + off, y + 18);
          surface.quadraticCurveTo(x + off + (i % 2 ? 2 : -2), y + h / 2, x + off, y + h - 18);
        }
        surface.strokeStyle = i % 2 ? 'rgba(255,240,214,.16)' : 'rgba(46,29,14,.3)';
        surface.lineWidth = 2.4;
        surface.stroke();
      }
      const knots = horizontal
        ? [[x + w * .3, y + h / 2], [x + w * .68, y + h * .4]]
        : [[x + w * .42, y + h * .32], [x + w * .58, y + h * .66]];
      for (const [kx, ky] of knots) {
        ellipse(kx, ky, horizontal ? 5 : 4, horizontal ? 3.5 : 4, 'rgba(46,29,14,.5)', 0, surface);
        ellipse(kx, ky, 2, 1.6, '#3a2817', 0, surface);
      }
      const radius = Math.min(w, h) / 2;
      const ends = horizontal
        ? [[x + radius, y + h / 2], [x + w - radius, y + h / 2]]
        : [[x + w / 2, y + radius], [x + w / 2, y + h - radius]];
      for (const [ex, ey] of ends) {
        const er = radius - 4;
        ellipse(ex, ey, er, er, '#c9a877', 0, surface);
        surface.beginPath();
        surface.arc(ex, ey, er - 1, 0, Math.PI * 2);
        surface.strokeStyle = ink;
        surface.lineWidth = 2;
        surface.stroke();
        surface.beginPath();
        surface.arc(ex, ey, er * .62, 0, Math.PI * 2);
        surface.strokeStyle = 'rgba(122,85,20,.55)';
        surface.lineWidth = 1.6;
        surface.stroke();
        surface.beginPath();
        surface.arc(ex, ey, er * .32, 0, Math.PI * 2);
        surface.stroke();
      }
      break;
    }
    case 'coffeeTable': {
      panel(x, y, w, h, 14, '#96683e', '#6d452a');
      stitchRect(x + 9, y + 9, w - 18, h - 18, 10);
      surface.save();
      surface.translate(x + 50, y + h / 2);
      surface.rotate(-.18);
      rrect(-26, -18, 52, 36, 5);
      surface.fillStyle = '#a33b32';
      surface.fill();
      surface.strokeStyle = ink;
      surface.lineWidth = 2.2;
      surface.stroke();
      rrect(-19, -12, 38, 24, 3);
      surface.fillStyle = '#f6ead2';
      surface.fill();
      surface.restore();
      ellipse(x + w - 42, y + h / 2, 13, 13, '#f6ead2', 0, surface);
      surface.beginPath();
      surface.arc(x + w - 42, y + h / 2, 12, 0, Math.PI * 2);
      surface.strokeStyle = ink;
      surface.lineWidth = 2.2;
      surface.stroke();
      ellipse(x + w - 42, y + h / 2, 8, 8, '#6d452a', 0, surface);
      break;
    }
    case 'bookshelf': {
      panel(x, y, w, h, 12, '#6d4c2f', '#4e3520');
      panel(x + 10, y + 10, w - 20, h - 20, 8, '#86603c', '#64462a');
      const palette = ['#a33b32', '#dfa03c', '#4f7285', '#6b8f5a', '#9775fa', '#e8dcc3', '#c97b4a'];
      const rowH = (h - 20) / 3;
      for (let shelf = 0; shelf < 3; shelf++) {
        const ry = y + 10 + shelf * rowH;
        let bx = x + 16;
        let i = shelf * 7;
        while (bx < x + w - 24) {
          const bw = 10 + (hash2(i, shelf) % 3) * 4;
          const bh = rowH - 9;
          rrect(bx, ry + rowH - bh - 3, bw, bh, 3);
          surface.fillStyle = palette[i % palette.length];
          surface.fill();
          bx += bw + 3;
          i++;
        }
        surface.beginPath();
        surface.moveTo(x + 10, ry + rowH);
        surface.lineTo(x + w - 10, ry + rowH);
        surface.strokeStyle = 'rgba(74,52,33,.7)';
        surface.lineWidth = 2.5;
        surface.stroke();
      }
      break;
    }
    case 'diningTable': {
      panel(x, y, w, h, 18, '#b08254', '#86603a');
      stitchRect(x + 10, y + 10, w - 20, h - 20, 13);
      rrect(x + 18, y + h / 2 - 17, w - 36, 34, 8);
      surface.fillStyle = '#9c4438';
      surface.fill();
      surface.save();
      surface.setLineDash([8, 6]);
      surface.strokeStyle = 'rgba(246,234,210,.85)';
      surface.lineWidth = 2;
      surface.beginPath();
      surface.moveTo(x + 26, y + h / 2);
      surface.lineTo(x + w - 26, y + h / 2);
      surface.stroke();
      surface.restore();
      for (const [px, py] of [[x + 64, y + 44], [x + w - 64, y + 44], [x + 64, y + h - 44], [x + w - 64, y + h - 44]]) {
        ellipse(px, py, 21, 21, '#f6ead2', 0, surface);
        surface.beginPath();
        surface.arc(px, py, 20, 0, Math.PI * 2);
        surface.strokeStyle = ink;
        surface.lineWidth = 2.2;
        surface.stroke();
        ellipse(px, py, 13, 13, '#e3d3ae', 0, surface);
      }
      ellipse(x + w / 2, y + h / 2, 24, 16, '#47677a', 0, surface);
      ellipse(x + w / 2, y + h / 2, 15, 9, '#2f4b5c', 0, surface);
      break;
    }
    case 'bed': {
      panel(x, y, w, h, 18, '#5d8a7d', '#3f665c');
      panel(x, y, w, 28, 10, '#7a5638', '#573d24');
      rrect(x + 18, y + 36, w - 36, 38, 12);
      surface.fillStyle = '#f6ead2';
      surface.fill();
      surface.strokeStyle = ink;
      surface.lineWidth = 2.4;
      surface.stroke();
      surface.save();
      surface.setLineDash([6, 5]);
      surface.strokeStyle = '#b39b6b';
      surface.lineWidth = 1.8;
      rrect(x + 24, y + 42, w - 48, 26, 9);
      surface.stroke();
      surface.restore();
      surface.beginPath();
      surface.moveTo(x + 12, y + 92);
      surface.lineTo(x + w - 12, y + 92);
      surface.strokeStyle = 'rgba(255,244,214,.65)';
      surface.lineWidth = 2.5;
      surface.stroke();
      for (let gx = x + 30; gx < x + w - 20; gx += 42) {
        for (let gy = y + 112; gy < y + h - 18; gy += 42) {
          ellipse(gx, gy, 2.6, 2.6, 'rgba(246,234,210,.5)', 0, surface);
        }
      }
      stitchRect(x + 10, y + 10, w - 20, h - 20, 13);
      break;
    }
    case 'wardrobe': {
      panel(x, y, w, h, 14, '#7d5a38', '#5d3f27');
      surface.beginPath();
      surface.moveTo(x + w / 2, y + 8);
      surface.lineTo(x + w / 2, y + h - 8);
      surface.strokeStyle = ink;
      surface.lineWidth = 3;
      surface.stroke();
      stitchRect(x + 12, y + 12, w / 2 - 20, h - 24, 8);
      stitchRect(x + w / 2 + 8, y + 12, w / 2 - 20, h - 24, 8);
      ellipse(x + w / 2 - 10, y + h / 2, 4, 4, '#f0c75e', 0, surface);
      ellipse(x + w / 2 + 10, y + h / 2, 4, 4, '#f0c75e', 0, surface);
      break;
    }
    case 'fireplace': {
      panel(x, y, w, h, 12, '#9a9184', '#756c60');
      panel(x + 12, y + 8, w - 24, 15, 7, '#7a5638', '#573d24');
      const fx = x + w / 2;
      const fy = y + 30;
      rrect(fx - 52, fy - 10, 104, h - 22, 14);
      surface.fillStyle = '#33231d';
      surface.fill();
      surface.strokeStyle = ink;
      surface.lineWidth = 2.4;
      surface.stroke();
      for (const tilt of [.25, -.25]) {
        surface.save();
        surface.translate(fx, fy + h - 34);
        surface.rotate(tilt);
        rrect(-30, -6, 60, 12, 6);
        surface.fillStyle = '#7a4a21';
        surface.fill();
        surface.restore();
      }
      for (const [off, flameH, color] of [[-20, 26, '#e8732a'], [0, 36, '#f5c542'], [20, 26, '#e8732a']]) {
        const bx = fx + off;
        const by = fy + h - 32;
        surface.beginPath();
        surface.moveTo(bx, by - flameH);
        surface.bezierCurveTo(bx + flameH * .4, by - flameH * .35, bx + flameH * .42, by - flameH * .12, bx + flameH * .22, by);
        surface.quadraticCurveTo(bx, by + 5, bx - flameH * .22, by);
        surface.bezierCurveTo(bx - flameH * .42, by - flameH * .12, bx - flameH * .4, by - flameH * .35, bx, by - flameH);
        surface.fillStyle = color;
        surface.fill();
      }
      break;
    }
    case 'counter': {
      panel(x, y, w, h, 12, '#ded2b8', '#bfae8e');
      rrect(x + 8, y + 8, w - 16, h - 16, 9);
      surface.fillStyle = '#f2e9d5';
      surface.fill();
      surface.strokeStyle = ink;
      surface.lineWidth = 2.2;
      surface.stroke();
      rrect(x + 16, y + 18, 84, h - 36, 8);
      surface.fillStyle = '#9aa3a8';
      surface.fill();
      surface.stroke();
      rrect(x + 22, y + 24, 72, h - 48, 6);
      surface.fillStyle = '#7d878e';
      surface.fill();
      rrect(x + 108, y + 20, 42, 28, 6);
      surface.fillStyle = '#d9a05b';
      surface.fill();
      surface.stroke();
      ellipse(x + 122, y + 34, 5, 5, '#c23b2e', 0, surface);
      ellipse(x + 136, y + 42, 4, 4, '#c23b2e', 0, surface);
      for (const [bx, by, br] of [[x + w - 62, y + 28, 11], [x + w - 34, y + 28, 8], [x + w - 62, y + 58, 8], [x + w - 34, y + 58, 11]]) {
        ellipse(bx, by, br, br, '#4a4238', 0, surface);
        surface.beginPath();
        surface.arc(bx, by, br - 1.5, 0, Math.PI * 2);
        surface.strokeStyle = '#2e2620';
        surface.lineWidth = 1.8;
        surface.stroke();
      }
      break;
    }
  }
}

function groundHouse(left, top, width, height, surface = ctx) {
  // Terra de parquet amb catifa i zona de rajoles; els mobles els dibuixa
  // drawFurniture a partir dels obstacles que envia el servidor.
  const base = surface.createLinearGradient(left, top, left + width, top + height);
  base.addColorStop(0, '#9c7350');
  base.addColorStop(.5, '#86603f');
  base.addColorStop(1, '#97704c');
  surface.fillStyle = base;
  surface.fillRect(left, top, width, height);

  const plankH = 64;
  let row = Math.floor(top / plankH);
  for (let y = Math.floor(top / plankH) * plankH; y < top + height; y += plankH, row++) {
    surface.fillStyle = row % 2 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.06)';
    surface.fillRect(left, y, width, plankH);
    surface.beginPath();
    surface.moveTo(left, y);
    surface.lineTo(left + width, y);
    surface.strokeStyle = 'rgba(60,38,20,.55)';
    surface.lineWidth = 3;
    surface.stroke();
    surface.strokeStyle = 'rgba(60,38,20,.35)';
    surface.lineWidth = 2;
    for (const off of [hash2(row, 1) % 500, 700 + hash2(row, 2) % 600, 1300 + hash2(row, 3) % 400]) {
      const jx = left + off;
      if (jx > left + width) continue;
      surface.beginPath();
      surface.moveTo(jx, y);
      surface.lineTo(jx, y + plankH);
      surface.stroke();
    }
  }

  surface.lineCap = 'round';
  for (let gy = Math.floor(top / 128); gy * 128 < top + height; gy++) {
    for (let gx = Math.floor(left / 128); gx * 128 < left + width; gx++) {
      const seed = hash2(gx * 3 + 5, gy * 5 + 11);
      for (let grain = 0; grain < 2; grain++) {
        const px = gx * 128 + (seed >>> (grain * 6)) % 80 + 14;
        const py = gy * 128 + (seed >>> (4 + grain * 6)) % 90 + 18;
        surface.beginPath();
        surface.moveTo(px, py);
        surface.quadraticCurveTo(px + 14, py - 3, px + 28, py);
        surface.strokeStyle = (seed + grain) % 2 ? 'rgba(60,38,20,.14)' : 'rgba(255,240,214,.1)';
        surface.lineWidth = 2;
        surface.stroke();
      }
    }
  }

  // Zona de rajoles de la cuina (decoració sota el taulell).
  surface.fillStyle = '#d9cfb8';
  surface.fillRect(left + 56, top + 470, 340, 190);
  for (let ty = 0; ty < 190; ty += 42) {
    for (let tx = 0; tx < 340; tx += 42) {
      if ((tx + ty) % 84 === 0) {
        surface.fillStyle = 'rgba(71,109,112,.3)';
        surface.fillRect(left + 56 + tx, top + 470 + ty, 42, 42);
      }
    }
  }
  surface.beginPath();
  surface.roundRect(left + 56, top + 470, 340, 190, 10);
  surface.strokeStyle = '#476d70';
  surface.lineWidth = 4;
  surface.stroke();

  // Catifa del menjador, sota la taula de centre.
  surface.beginPath();
  surface.roundRect(left + 235, top + 295, 360, 190, 18);
  surface.fillStyle = '#8e3b34';
  surface.fill();
  surface.beginPath();
  surface.roundRect(left + 251, top + 311, 328, 158, 12);
  surface.strokeStyle = '#c9a24a';
  surface.lineWidth = 4;
  surface.stroke();
  for (let gx = left + 285; gx < left + 560; gx += 44) {
    for (let gy = top + 335; gy < top + 455; gy += 44) {
      surface.beginPath();
      surface.moveTo(gx, gy - 7);
      surface.lineTo(gx + 7, gy);
      surface.lineTo(gx, gy + 7);
      surface.lineTo(gx - 7, gy);
      surface.closePath();
      surface.fillStyle = 'rgba(232,220,195,.7)';
      surface.fill();
    }
  }

  for (const obstacle of state?.obstacles ?? []) drawFurniture(surface, obstacle);
}

function groundMoon(left, top, width, height, surface = ctx) {
  // Superfície lunar: tons grisos blavosos, cràters i roques.
  const base = surface.createLinearGradient(left, top, left + width, top + height);
  base.addColorStop(0, '#434b5e');
  base.addColorStop(.5, '#343b4c');
  base.addColorStop(1, '#4b5468');
  surface.fillStyle = base;
  surface.fillRect(left, top, width, height);

  const tile = 128;
  const patches = ['90,100,120', '70,78,96', '105,114,134'];
  for (let y = Math.floor(top / tile); y * tile < top + height; y++) {
    for (let x = Math.floor(left / tile); x * tile < left + width; x++) {
      const seed = hash2(x, y);
      const px = x * tile + 24 + seed % 80;
      const py = y * tile + 24 + (seed >>> 8) % 80;
      const rx = 58 + (seed >>> 3) % 38;
      const ry = 32 + (seed >>> 6) % 24;
      const fade = surface.createRadialGradient(0, 0, 0, 0, 0, rx);
      fade.addColorStop(0, `rgba(${patches[seed % 3]},.32)`);
      fade.addColorStop(1, `rgba(${patches[seed % 3]},0)`);
      surface.save();
      surface.translate(px, py);
      surface.rotate(((seed >>> 9) % 628) / 100);
      surface.scale(1, ry / rx);
      surface.beginPath();
      surface.arc(0, 0, rx, 0, Math.PI * 2);
      surface.fillStyle = fade;
      surface.fill();
      surface.restore();
    }
  }

  const crater = (cx, cy, r) => {
    // Depressió: sòl enfosquit, ombra a la paret superior, llum a la
    // inferior i un fil de llum a la vora superior esquerra.
    ellipse(cx, cy, r, r * .78, 'rgba(255,255,255,.05)', 0, surface);
    ellipse(cx, cy + r * .06, r * .8, r * .6, 'rgba(18,22,34,.32)', 0, surface);
    surface.lineCap = 'round';
    surface.beginPath();
    surface.ellipse(cx, cy + r * .04, r * .72, r * .52, 0, Math.PI * 1.08, Math.PI * 1.72);
    surface.strokeStyle = 'rgba(10,14,24,.4)';
    surface.lineWidth = Math.max(2, r * .16);
    surface.stroke();
    surface.beginPath();
    surface.ellipse(cx, cy + r * .04, r * .74, r * .54, 0, Math.PI * .12, Math.PI * .55);
    surface.strokeStyle = 'rgba(235,242,255,.5)';
    surface.lineWidth = Math.max(2, r * .12);
    surface.stroke();
    surface.beginPath();
    surface.ellipse(cx, cy, r * .97, r * .74, 0, Math.PI * 1.08, Math.PI * 1.48);
    surface.strokeStyle = 'rgba(235,242,255,.65)';
    surface.lineWidth = Math.max(1.5, r * .045);
    surface.stroke();
    ellipse(cx - r * .25, cy + r * .18, r * .07, r * .05, 'rgba(255,255,255,.18)', 0, surface);
    ellipse(cx + r * .3, cy + r * .28, r * .05, r * .04, 'rgba(0,0,0,.25)', 0, surface);
  };
  for (const [cx, cy, r] of [[300, 260, 78], [760, 180, 50], [1250, 300, 98], [520, 620, 66], [1050, 760, 82], [1500, 620, 58], [240, 920, 58], [880, 980, 46]]) {
    crater(left + cx, top + cy, r);
  }
  for (let y = Math.floor(top / 180); y * 180 < top + height; y++) {
    for (let x = Math.floor(left / 180); x * 180 < left + width; x++) {
      const seed = hash2(x * 11 + 3, y * 11 + 7);
      if (seed % 3 === 0) crater(x * 180 + 30 + seed % 110, y * 180 + 30 + (seed >>> 8) % 110, 16 + seed % 18);
    }
  }

  for (let y = Math.floor(top / 90); y * 90 < top + height; y++) {
    for (let x = Math.floor(left / 90); x * 90 < left + width; x++) {
      const seed = hash2(x * 5 + 31, y * 5 + 17);
      if (seed % 2 !== 0) continue;
      const px = x * 90 + 10 + seed % 64;
      const py = y * 90 + 12 + (seed >>> 8) % 62;
      ellipse(px, py, 5 + seed % 4, 3.5 + seed % 3, '#6a7387', seed % 3, surface);
      ellipse(px + 8, py + 5, 3.5, 2.5, '#596274', seed % 2, surface);
      ellipse(px - 1, py - 1.5, 1.6, 1.1, 'rgba(235,242,255,.5)', -.4, surface);
    }
  }
  for (let y = Math.floor(top / 120); y * 120 < top + height; y++) {
    for (let x = Math.floor(left / 120); x * 120 < left + width; x++) {
      const seed = hash2(x * 13 + 41, y * 13 + 23);
      ellipse(x * 120 + 16 + seed % 84, y * 120 + 16 + (seed >>> 8) % 84, 1.3, 1.3, 'rgba(255,255,255,.45)', 0, surface);
      ellipse(x * 120 + 20 + (seed >>> 5) % 80, y * 120 + 24 + (seed >>> 11) % 76, 1, 1, 'rgba(255,255,255,.3)', 0, surface);
    }
  }
}

function groundForest(left, top, width, height, surface = ctx) {
  // Sòl de bosc: molsa fosca, fullaraca, terra, falgueres i pedres.
  // Els troncs i les soques obstacles els dibuixa drawFurniture.
  const base = surface.createLinearGradient(left, top, left + width, top + height);
  base.addColorStop(0, '#35452c');
  base.addColorStop(.5, '#2a3826');
  base.addColorStop(1, '#3d4c2e');
  surface.fillStyle = base;
  surface.fillRect(left, top, width, height);

  const tile = 128;
  const patches = ['74,64,38', '52,66,40', '90,74,44', '44,58,36'];
  for (let y = Math.floor(top / tile); y * tile < top + height; y++) {
    for (let x = Math.floor(left / tile); x * tile < left + width; x++) {
      const seed = hash2(x, y);
      const px = x * tile + 24 + seed % 80;
      const py = y * tile + 24 + (seed >>> 8) % 80;
      const rx = 58 + (seed >>> 3) % 38;
      const ry = 32 + (seed >>> 6) % 24;
      const fade = surface.createRadialGradient(0, 0, 0, 0, 0, rx);
      fade.addColorStop(0, `rgba(${patches[seed % 4]},.38)`);
      fade.addColorStop(1, `rgba(${patches[seed % 4]},0)`);
      surface.save();
      surface.translate(px, py);
      surface.rotate(((seed >>> 9) % 628) / 100);
      surface.scale(1, ry / rx);
      surface.beginPath();
      surface.arc(0, 0, rx, 0, Math.PI * 2);
      surface.fillStyle = fade;
      surface.fill();
      surface.restore();
    }
  }

  surface.lineCap = 'round';
  // Agulles de pi i branquetes.
  for (let y = Math.floor(top / 90); y * 90 < top + height; y++) {
    for (let x = Math.floor(left / 90); x * 90 < left + width; x++) {
      const seed = hash2(x * 3 + 21, y * 3 + 9);
      const px = x * 90 + 14 + seed % 56;
      const py = y * 90 + 16 + (seed >>> 8) % 52;
      const angle = (seed >>> 4) % 628 / 100;
      surface.beginPath();
      surface.moveTo(px - Math.cos(angle) * 13, py - Math.sin(angle) * 13);
      surface.lineTo(px + Math.cos(angle) * 13, py + Math.sin(angle) * 13);
      surface.strokeStyle = (seed >>> 12) % 2 ? 'rgba(90,74,44,.5)' : 'rgba(46,29,14,.45)';
      surface.lineWidth = 2;
      surface.stroke();
      surface.beginPath();
      surface.moveTo(px - Math.cos(angle + .5) * 9, py - Math.sin(angle + .5) * 9);
      surface.quadraticCurveTo(px, py, px + Math.cos(angle + .5) * 9, py + Math.sin(angle + .5) * 9);
      surface.strokeStyle = 'rgba(120,98,58,.4)';
      surface.stroke();
    }
  }

  // Falgueres decoratives.
  for (let y = Math.floor(top / 180); y * 180 < top + height; y++) {
    for (let x = Math.floor(left / 180); x * 180 < left + width; x++) {
      const seed = hash2(x * 7 + 43, y * 7 + 29);
      if (seed % 4 !== 0) continue;
      const px = x * 180 + 40 + seed % 90;
      const py = y * 180 + 50 + (seed >>> 8) % 80;
      for (let frond = 0; frond < 6; frond++) {
        const angle = frond * Math.PI / 3 + (seed % 100) / 100;
        const length = 20 + ((seed >>> (frond * 2)) % 9);
        const bend = angle + .55;
        surface.beginPath();
        surface.moveTo(px, py);
        surface.quadraticCurveTo(px + Math.cos(angle) * length * .45, py + Math.sin(angle) * length * .45 - 3,
          px + Math.cos(bend) * length, py + Math.sin(bend) * length + 5);
        surface.strokeStyle = frond % 2 ? 'rgba(77,125,69,.6)' : 'rgba(99,148,90,.6)';
        surface.lineWidth = 2.2;
        surface.stroke();
      }
      ellipse(px, py, 3, 2.2, '#4d7d45', 0, surface);
    }
  }

  // Terra descoberta i pedres petites.
  for (let y = Math.floor(top / 160); y * 160 < top + height; y++) {
    for (let x = Math.floor(left / 160); x * 160 < left + width; x++) {
      const seed = hash2(x * 11 + 7, y * 11 + 13);
      const px = x * 160 + 30 + seed % 100;
      const py = y * 160 + 36 + (seed >>> 8) % 92;
      if (seed % 3 === 0) {
        ellipse(px, py, 17 + seed % 10, 10 + seed % 6, 'rgba(90,74,44,.35)', seed % 3, surface);
      } else if (seed % 3 === 1) {
        ellipse(px, py, 6, 4.5, '#6a7387', seed % 3, surface);
        ellipse(px + 9, py + 4, 4, 3, '#596274', seed % 2, surface);
        ellipse(px - 1, py - 1.5, 1.8, 1.2, 'rgba(255,244,214,.4)', -.4, surface);
      }
    }
  }

  for (const obstacle of state?.obstacles ?? []) drawFurniture(surface, obstacle);
}

function mapBorder(map, width, height, surface = ctx) {
  if (map === 'forest') {
    // Vora d'arbres: copes fosques al voltant del clar del bosc.
    surface.save();
    surface.strokeStyle = '#2f4429';
    surface.lineWidth = 30;
    surface.strokeRect(0, 0, width, height);
    const canopy = (x, y, radius, seed) => {
      ellipse(x, y, radius, radius * .85, seed % 2 ? '#3d5c34' : '#2c4527', seed % 3, surface);
      ellipse(x - radius * .3, y - radius * .35, radius * .45, radius * .28, 'rgba(122,158,102,.55)', -.5, surface);
    };
    for (let x = 16; x <= width; x += 36) {
      canopy(x, 8, 12 + hash2(x, 1) % 6, hash2(x, 2));
      canopy(x, height - 8, 12 + hash2(x, 3) % 6, hash2(x, 4));
    }
    for (let y = 36; y < height; y += 36) {
      canopy(8, y, 12 + hash2(y, 5) % 6, hash2(y, 6));
      canopy(width - 8, y, 12 + hash2(y, 7) % 6, hash2(y, 8));
    }
    canopy(10, 10, 19, hash2(1, 1));
    canopy(width - 10, 10, 19, hash2(2, 2));
    canopy(10, height - 10, 19, hash2(3, 3));
    canopy(width - 10, height - 10, 19, hash2(4, 4));
    surface.strokeStyle = 'rgba(214,232,190,.4)';
    surface.lineWidth = 3;
    surface.strokeRect(19, 19, width - 38, height - 38);
    surface.restore();
    return;
  }
  if (map === 'house') {
    // Rodapeu de fusta i paret clara.
    surface.save();
    surface.strokeStyle = '#5d3f27';
    surface.lineWidth = 34;
    surface.strokeRect(0, 0, width, height);
    surface.strokeStyle = '#e8dcc3';
    surface.lineWidth = 10;
    surface.strokeRect(18, 18, width - 36, height - 36);
    surface.setLineDash([9, 7]);
    surface.strokeStyle = '#a97c50';
    surface.lineWidth = 2.5;
    surface.strokeRect(30, 30, width - 60, height - 60);
    surface.setLineDash([]);
    surface.restore();
    return;
  }
  if (map === 'moon') {
    // Vora rocosa del cràter.
    surface.save();
    surface.strokeStyle = '#6e7789';
    surface.lineWidth = 30;
    surface.strokeRect(0, 0, width, height);
    for (let x = 22; x <= width; x += 38) {
      ellipse(x, 12, 3 + hash2(x, 1) % 3, 2.5 + hash2(x, 2) % 2, '#596274', 0, surface);
      ellipse(x, height - 12, 3 + hash2(x, 3) % 3, 2.5 + hash2(x, 4) % 2, '#596274', 0, surface);
    }
    for (let y = 40; y < height; y += 38) {
      ellipse(12, y, 2.5 + hash2(y, 5) % 2, 3 + hash2(y, 6) % 3, '#596274', 0, surface);
      ellipse(width - 12, y, 2.5 + hash2(y, 7) % 2, 3 + hash2(y, 8) % 3, '#596274', 0, surface);
    }
    surface.strokeStyle = 'rgba(230,238,255,.45)';
    surface.lineWidth = 3;
    surface.strokeRect(19, 19, width - 38, height - 38);
    surface.restore();
    return;
  }
  blanketEdge(width, height, surface);
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function updatePoses(time, seconds) {
  const age = Math.max(0, time - receivedAt);
  const elapsed = Math.min(age + networkLead, 220) / 1000;
  const canMove = state.phase === 'play' && time < deadline;
  const { x, y } = canMove ? direction() : { x: 0, y: 0 };
  const length = Math.hypot(x, y) || 1;
  const localX = x / length;
  const localY = y / length;
  // Render the other players between received positions, with a small buffer for network jitter.
  const renderTime = time - (polling ? 240 : 100);
  while (motionFrames.length > 2 && motionFrames[1].time <= renderTime) motionFrames.shift();
  const [earlier, later] = motionFrames;
  const fraction = earlier && later ? clamp((renderTime - earlier.time) / (later.time - earlier.time || 1), 0, 1) : 0;
  const activeIds = new Set(state.players.map(player => player.id));
  for (const id of poses.keys()) if (!activeIds.has(id)) poses.delete(id);

  for (const player of state.players) {
    if (!poses.has(player.id)) poses.set(player.id, { x: player.x, y: player.y, angle: player.angle });
    const pose = poses.get(player.id);
    const local = player.id === session.id;
    if (!local && canMove && earlier) {
      const from = earlier.players.get(player.id) ?? player;
      const to = later?.players.get(player.id) ?? from;
      pose.x = from.x + (to.x - from.x) * fraction;
      pose.y = from.y + (to.y - from.y) * fraction;
      const turn = Math.atan2(Math.sin(to.angle - from.angle), Math.cos(to.angle - from.angle));
      pose.angle = from.angle + turn * fraction;
      continue;
    }
    const vx = canMove ? player.vx : 0;
    const vy = canMove ? player.vy : 0;
    const targetX = clamp(player.x + vx * state.speed * elapsed, state.edge, state.width - state.edge);
    const targetY = clamp(player.y + vy * state.speed * elapsed, state.edge, state.height - state.edge);
    const predict = local && canMove && age < 500 && player.connected;
    let angle = player.angle;

    if (predict) {
      const prevX = pose.x;
      const prevY = pose.y;
      const stepX = localX * state.speed * seconds;
      const stepY = localY * state.speed * seconds;
      pose.x += stepX;
      pose.y += stepY;
      if (hitsObstacle(pose.x, pose.y)) {
        let low = 0;
        let high = 1;
        for (let i = 0; i < 10; i++) {
          const mid = (low + high) / 2;
          if (hitsObstacle(prevX + stepX * mid, prevY + stepY * mid)) high = mid;
          else low = mid;
        }
        pose.x = prevX + stepX * low;
        pose.y = prevY + stepY * low;
      }
      if (x || y) angle = Math.atan2(y, x);
    }

    // While input is in flight, keep displaying the player's new direction.
    const matchesInput = localX === vx && localY === vy;
    const gap = Math.hypot(targetX - pose.x, targetY - pose.y);
    if (!predict || matchesInput || gap > state.speed * .32) {
      const smoothing = local && (x || y) ? .22 : .09;
      const weight = 1 - Math.exp(-seconds / smoothing);
      const correctionLimit = predict && (x || y) ? state.speed * seconds * .10 : Infinity;
      pose.x += clamp((targetX - pose.x) * weight, -correctionLimit, correctionLimit);
      pose.y += clamp((targetY - pose.y) * weight, -correctionLimit, correctionLimit);
    }
    pose.x = clamp(pose.x, state.edge, state.width - state.edge);
    pose.y = clamp(pose.y, state.edge, state.height - state.edge);
    const turn = Math.atan2(Math.sin(angle - pose.angle), Math.cos(angle - pose.angle));
    pose.angle += turn * (1 - Math.exp(-seconds / .065));
  }
}

let yarnNamePattern;

function yarnPatternForNames() {
  if (yarnNamePattern) return yarnNamePattern;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 10;
  const paint = tile.getContext('2d');
  paint.fillStyle = '#e6d7b4';
  paint.fillRect(0, 0, 10, 10);
  paint.lineCap = 'round';
  paint.strokeStyle = '#bfa77e';
  paint.lineWidth = 2.4;
  for (let i = -10; i < 20; i += 5) {
    paint.beginPath();
    paint.moveTo(i, 10);
    paint.lineTo(i + 10, 0);
    paint.stroke();
  }
  paint.strokeStyle = 'rgba(74,52,21,.55)';
  paint.lineWidth = 1;
  for (let i = -10; i < 20; i += 5) {
    paint.beginPath();
    paint.moveTo(i + 1.6, 10);
    paint.lineTo(i + 11.6, 0);
    paint.stroke();
  }
  yarnNamePattern = ctx.createPattern(tile, 'repeat');
  return yarnNamePattern;
}

function draw(time) {
  requestAnimationFrame(draw);
  const seconds = clamp((time - (lastFrame ?? time)) / 1000, 0, .05);
  lastFrame = time;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  const playing = state?.phase === 'play' || state?.phase === 'salt';
  if (!playing) {
    // El fons del menú es prerenderitza un sol cop per mida de finestra.
    const backdropWidth = Math.ceil(viewWidth * ratio);
    const backdropHeight = Math.ceil(viewHeight * ratio);
    if (backdrop.width !== backdropWidth || backdrop.height !== backdropHeight) {
      backdrop.width = backdropWidth;
      backdrop.height = backdropHeight;
      const paint = backdrop.getContext('2d');
      paint.setTransform(ratio, 0, 0, ratio, 0, 0);
      ground(0, 0, viewWidth, viewHeight, paint);
    }
    ctx.drawImage(backdrop, 0, 0, viewWidth, viewHeight);
    for (let i = 0; i < 22; i++) flower((i * 137 + 53) % viewWidth, (i * 89 + 81) % viewHeight, i);
    const size = Math.min(viewWidth, viewHeight);
    for (const [x, y, angle, color] of [[.17, .35, .5, '#d8ff67'], [.84, .64, -2.6, '#ffc478']]) {
      ctx.save();
      ctx.translate(viewWidth * x, viewHeight * y + Math.sin(time / 850 + x * 6) * 6);
      ctx.scale(size / 300, size / 300);
      snail(0, 0, angle, color, false);
      ctx.restore();
    }
    return;
  }

  updatePoses(time, seconds);
  const me = poses.get(session.id);
  const left = Math.max(0, Math.min(state.width - viewWidth, me.x - viewWidth / 2));
  const top = Math.max(0, Math.min(state.height - viewHeight, me.y - viewHeight / 2));
  ctx.fillStyle = '#211712';
  ctx.fillRect(0, 0, viewWidth, viewHeight);
  ctx.save();
  ctx.translate(-left, -top);
  ctx.beginPath();
  ctx.rect(0, 0, state.width, state.height);
  ctx.clip();
  if (terrain.width !== Math.ceil(state.width * ratio) || terrain.height !== Math.ceil(state.height * ratio) || terrainMap !== state.map) {
    terrain.width = Math.ceil(state.width * ratio);
    terrain.height = Math.ceil(state.height * ratio);
    terrainMap = state.map;
    const paint = terrain.getContext('2d');
    paint.setTransform(ratio, 0, 0, ratio, 0, 0);
    ground(0, 0, state.width, state.height, paint, state.map);
  }
  ctx.drawImage(terrain, 0, 0, state.width, state.height);
  mapBorder(state.map, state.width, state.height);
  for (const item of state.flowers) pickup(item);
  for (const bolt of state.lightning ?? []) {
    ctx.save();
    ctx.translate(bolt.x, bolt.y);
    ctx.rotate(Math.atan2(bolt.vy, bolt.vx));
    ctx.beginPath();
    ctx.moveTo(-14, 3);
    ctx.lineTo(-5, -4);
    ctx.lineTo(1, 3);
    ctx.lineTo(8, -3);
    ctx.strokeStyle = '#e8b84b33';
    ctx.lineWidth = 28;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#f0c75e';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = '#fff3d6';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#b07d1e';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }
  for (const player of state.players) {
    const { x, y, angle } = poses.get(player.id);
    ctx.globalAlpha = player.survived === false || !player.connected ? .45 : 1;
    snail(x, y, angle, player.color, BigInt(player.defense) >= BigInt(state.damage), player.shape);
    ctx.font = '600 14px Fredoka, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = yarnPatternForNames() || '#fff7e0';
    ctx.shadowColor = 'rgba(60,35,10,.6)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;
    ctx.fillText(player.name, x, y - 33);
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }
  ctx.restore();
  if (state.phase === 'salt') {
    ctx.fillStyle = '#91acdb30';
    ctx.fillRect(0, 0, viewWidth, viewHeight);
    ctx.strokeStyle = '#d8e6ff97';
    ctx.beginPath();
    for (let i = 0; i < 130; i++) {
      const x = (i * 187 + time * .24) % viewWidth;
      const y = (i * 117 + time * .83) % viewHeight;
      ctx.moveTo(x, y);
      ctx.lineTo(x - 5, y - 16);
    }
    ctx.stroke();
  }
  const remainingSeconds = Math.ceil(Math.max(0, deadline - time) / 1000);
  $('timer').textContent = state.phase === 'salt' ? 'Sal!' : `${remainingSeconds} s`;
}

requestAnimationFrame(draw);
if (session) connect();
