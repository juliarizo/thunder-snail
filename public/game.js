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
let shownColor;
let lastFrame;
let viewWidth = 0;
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
  const previous = state?.players.find(player => player.id === session?.id);
  const current = update.players.find(player => player.id === session?.id);
  if (changed && update.phase === 'play') {
    heading = current && (current.vx || current.vy) ? { x: current.vx, y: current.vy } : right;
  }
  if (update.round !== state?.round) poses.clear();
  if (changed) {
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
  paint.save();
  paint.rotate(angle);
  const gradient = paint.createLinearGradient(2, 0, length, 0);
  gradient.addColorStop(0, variant.deep);
  gradient.addColorStop(.55, variant.mid);
  gradient.addColorStop(1, variant.light);
  paint.beginPath();
  paint.moveTo(2, 0);
  paint.bezierCurveTo(length * .35, -width, length * .8, -width * .72, length, 0);
  paint.bezierCurveTo(length * .8, width * .72, length * .35, width, 2, 0);
  paint.fillStyle = gradient;
  paint.fill();
  paint.strokeStyle = variant.deep + '59';
  paint.lineWidth = 1;
  paint.stroke();
  paint.beginPath();
  paint.moveTo(4, 0);
  paint.quadraticCurveTo(length * .5, -width * .12, length * .82, 0);
  paint.strokeStyle = '#ffffff73';
  paint.lineWidth = 1.3;
  paint.stroke();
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
  paint.strokeStyle = '#20491f73';
  paint.lineWidth = 1;
  paint.stroke();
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
  paint.fillStyle = variant.pollen;
  for (let dot = 0; dot < 9; dot++) {
    const angle = dot * Math.PI * 2 / 9 + index;
    paint.beginPath();
    paint.arc(Math.cos(angle) * 4.1, Math.sin(angle) * 4.1, 1.05, 0, Math.PI * 2);
    paint.fill();
  }
  ellipse(-2, -2.4, 2.2, 1.3, '#ffffffa6', -.6, paint);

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

const snailSprites = new Map();
const snailSpriteSize = 84;

function paintSpecialShell(paint, color, shape) {
  const ink = '#333a2b';
  const light = '#f2e9bfbb';
  paint.save();
  paint.translate(-8, -2);
  paint.fillStyle = color;
  paint.strokeStyle = ink;
  paint.lineWidth = 2;
  paint.beginPath();
  switch (shape) {
    case 'star':
      for (let point = 0; point < 10; point++) {
        const angle = point * Math.PI / 5 - Math.PI / 2;
        const radius = point % 2 ? 11 : 24;
        paint.lineTo(Math.cos(angle) * radius, Math.sin(angle) * radius);
      }
      paint.closePath();
      paint.fill();
      paint.stroke();
      ellipse(0, 0, 5, 5, light, 0, paint);
      break;
    case 'seashell':
      paint.moveTo(0, 19);
      paint.bezierCurveTo(-31, 4, -26, -16, -12, -16);
      paint.bezierCurveTo(-7, -25, 7, -25, 12, -16);
      paint.bezierCurveTo(26, -16, 31, 4, 0, 19);
      paint.fill();
      paint.stroke();
      paint.strokeStyle = light;
      for (const rib of [-14, -7, 0, 7, 14]) {
        paint.beginPath();
        paint.moveTo(rib, -11 - (14 - Math.abs(rib)) / 3);
        paint.quadraticCurveTo(rib, 3, 0, 14);
        paint.stroke();
      }
      break;
    case 'tv':
      paint.moveTo(-2, -15);
      paint.lineTo(-10, -24);
      paint.moveTo(-2, -15);
      paint.lineTo(7, -24);
      paint.stroke();
      paint.beginPath();
      paint.roundRect(-22, -15, 44, 34, 7);
      paint.fill();
      paint.stroke();
      paint.beginPath();
      paint.roundRect(-17, -10, 28, 24, 5);
      paint.fillStyle = ink;
      paint.fill();
      ellipse(16, 1, 2, 2, light, 0, paint);
      ellipse(16, 8, 2, 2, light, 0, paint);
      break;
    case 'sponge':
      paint.moveTo(-23, -10);
      paint.bezierCurveTo(-21, -25, -5, -12, 4, -21);
      paint.bezierCurveTo(21, -26, 16, -11, 23, -2);
      paint.bezierCurveTo(27, 8, 11, 22, -6, 19);
      paint.bezierCurveTo(-26, 21, -18, 5, -23, -10);
      paint.fill();
      paint.stroke();
      for (const [x, y, radius] of [[-13,-8,3],[-9,9,4],[2,-10,2],[12,3,4],[1,11,2]]) {
        ellipse(x, y, radius, radius * .7, '#333a2b66', .3, paint);
      }
      break;
    case 'frog':
      ellipse(-12, -12, 10, 10, color, 0, paint);
      ellipse(12, -12, 10, 10, color, 0, paint);
      ellipse(0, 3, 24, 17, color, 0, paint);
      for (const side of [-1, 1]) {
        ellipse(side * 12, -13, 5, 5, '#fff3d4', 0, paint);
        ellipse(side * 12, -13, 2.4, 3, ink, 0, paint);
      }
      paint.beginPath();
      paint.moveTo(-8, 5);
      paint.quadraticCurveTo(0, 12, 8, 5);
      paint.stroke();
      break;
    case 'mushroom':
      ellipse(0, 9, 8, 13, '#f2e9bf', 0, paint);
      paint.beginPath();
      paint.fillStyle = color;
      paint.moveTo(-24, 0);
      paint.bezierCurveTo(-18, -29, 18, -29, 24, 0);
      paint.quadraticCurveTo(0, 9, -24, 0);
      paint.fill();
      paint.stroke();
      for (const [x, y, radius] of [[-12,-6,3],[2,-13,4],[12,-5,2.5]]) ellipse(x, y, radius, radius, light, 0, paint);
      break;
  }
  paint.restore();
}

function paintSnail(color, shape) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = snailSpriteSize * 3;
  const paint = sprite.getContext('2d');
  paint.scale(3, 3);
  paint.translate(snailSpriteSize / 2, snailSpriteSize / 2);
  const body = '#c9ca82';
  ellipse(-1, 5, 33, 17, '#09120d80', 0, paint);

  paint.beginPath();
  paint.moveTo(-33, 4);
  paint.bezierCurveTo(-31, -3, -19, -8, -8, -9);
  paint.bezierCurveTo(5, -11, 12, -16, 23, -12);
  paint.bezierCurveTo(36, -10, 37, 8, 25, 13);
  paint.bezierCurveTo(13, 19, -21, 12, -33, 4);
  paint.fillStyle = body;
  paint.fill();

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
    return sprite;
  }

  ellipse(-8, -2, 22, 21, color, -.2, paint);
  ellipse(-8, -2, 22, 21, '#48503286', -.2, paint);
  paint.beginPath();
  paint.moveTo(-24, -4);
  paint.bezierCurveTo(-16, -12, -7, 9, 3, 6);
  paint.bezierCurveTo(14, 3, 8, -13, -2, -13);
  paint.bezierCurveTo(-11, -13, -10, -2, -3, -3);
  paint.strokeStyle = '#f2e9bf9c';
  paint.lineWidth = 3.6;
  paint.stroke();
  for (let i = 0; i < 44; i++) {
    const grainX = (i * 43 % 39) - 27;
    const grainY = (i * 31 % 37) - 20;
    if (Math.hypot(grainX + 8, grainY + 2) < 20) {
      ellipse(grainX, grainY, .35 + (i % 3) * .17, .45, '#fff3d436', i, paint);
    }
  }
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

function drawShellPreview() {
  const preview = $('shell-preview');
  const color = $('shell-color').value;
  const shape = $('shell-shape').value;
  const key = `${color}:${shape}`;
  if (preview.dataset.shell === key) return;
  preview.dataset.shell = key;
  const paint = preview.getContext('2d');
  paint.clearRect(0, 0, preview.width, preview.height);
  paint.drawImage(shellSprite(color, shape), 13, -19, 142, 142);
}

function snail(x, y, angle, color, protectedShell, shape = 'normal') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (protectedShell) ellipse(0, 0, 37, 28, '#d8ff6745');
  const offset = -snailSpriteSize / 2;
  ctx.drawImage(shellSprite(color, shape), offset, offset, snailSpriteSize, snailSpriteSize);
  ctx.restore();
}

function ground(left, top, width, height, surface = ctx) {
  // Base en degradat diagonal: el prat no és un color pla.
  const base = surface.createLinearGradient(left, top, left + width, top + height);
  base.addColorStop(0, '#223c25');
  base.addColorStop(.5, '#1c3320');
  base.addColorStop(1, '#263f27');
  surface.fillStyle = base;
  surface.fillRect(left, top, width, height);

  // Grans taques de vegetació amb vores difuses per donar-hi profunditat.
  const tile = 128;
  const patches = ['30,56,34', '38,63,39', '26,47,31', '42,68,41'];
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

  // Detall fi: flocs d'herba i, de tant en tant, trèvol, pedretes,
  // terra, rosada o una fulla caiguda. Tot determinista per cel·la.
  surface.lineCap = 'round';
  const bladeColors = ['#335433cc', '#3d6339cc', '#2a472ecc', '#4a7340cc'];
  for (let y = Math.floor(top / 64); y * 64 < top + height; y++) {
    for (let x = Math.floor(left / 64); x * 64 < left + width; x++) {
      const seed = hash2(x * 7 + 13, y * 7 + 29);
      const px = x * 64 + 8 + seed % 48;
      const py = y * 64 + 12 + (seed >>> 8) % 42;

      if (seed % 4 !== 0) {
        const blades = 3 + (seed % 2);
        for (let blade = 0; blade < blades; blade++) {
          const offset = (blade - (blades - 1) / 2) * 3.5;
          const lean = ((seed >>> (3 + blade * 3)) % 7) - 3;
          surface.beginPath();
          surface.moveTo(px + offset, py);
          surface.quadraticCurveTo(px + offset + lean, py - 9,
            px + offset + lean * 2.6, py - 14 - ((seed >>> blade) % 7));
          surface.strokeStyle = blade === 1 ? '#5d8a4ecc' : bladeColors[(seed >>> (6 + blade)) % 4];
          surface.lineWidth = 2.2;
          surface.stroke();
        }
      }

      const kind = seed % 10;
      if (kind === 0) {
        // Trèvol
        for (let leaf = 0; leaf < 3; leaf++) {
          const angle = leaf * Math.PI * 2 / 3 + seed % 3;
          ellipse(px + 14 + Math.cos(angle) * 4, py - 9 + Math.sin(angle) * 3, 4, 3.2,
            leaf % 2 ? '#3f6b3a' : '#4d7d45', angle, surface);
        }
      } else if (kind === 1) {
        // Pedretes
        ellipse(px + 13, py - 9, 5, 3.5, '#788173', .4, surface);
        ellipse(px + 19, py - 6, 3, 2.2, '#8f988a', -.3, surface);
        ellipse(px + 12, py - 10.5, 1.8, 1, '#d7ddd0a6', -.5, surface);
      } else if (kind === 2) {
        // Terra descoberta
        ellipse(px + 14, py - 10, 15, 9, '#3d352266', seed % 3, surface);
        ellipse(px + 9, py - 12, 2, 1.4, '#57492e', 0, surface);
        ellipse(px + 18, py - 8, 2.4, 1.6, '#57492e', 0, surface);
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
        surface.strokeStyle = '#4d6636a6';
        surface.lineWidth = 1;
        surface.stroke();
      }
    }
  }
}

function hedge(width, height, surface = ctx) {
  // Tanca de bardissa que marca el límit jugable del mapa.
  surface.save();
  surface.strokeStyle = '#2b4c2e';
  surface.lineWidth = 28;
  surface.strokeRect(0, 0, width, height);
  surface.strokeStyle = '#375f37';
  surface.lineWidth = 18;
  surface.strokeRect(0, 0, width, height);

  const blob = (x, y, radius, seed) => {
    ellipse(x, y, radius, radius * .82, seed % 2 ? '#2f552f' : '#274a29', seed % 3, surface);
    ellipse(x - radius * .3, y - radius * .35, radius * .42, radius * .28, '#4a7a45cc', -.5, surface);
  };
  for (let x = 14; x <= width; x += 30) {
    blob(x, 7, 11 + hash2(x, 1) % 6, hash2(x, 2));
    blob(x, height - 7, 11 + hash2(x, 3) % 6, hash2(x, 4));
  }
  for (let y = 30; y < height; y += 30) {
    blob(7, y, 11 + hash2(y, 5) % 6, hash2(y, 6));
    blob(width - 7, y, 11 + hash2(y, 7) % 6, hash2(y, 8));
  }
  blob(10, 10, 20, hash2(1, 1));
  blob(width - 10, 10, 20, hash2(2, 2));
  blob(10, height - 10, 20, hash2(3, 3));
  blob(width - 10, height - 10, 20, hash2(4, 4));

  surface.strokeStyle = '#77945a66';
  surface.lineWidth = 3;
  surface.strokeRect(16, 16, width - 32, height - 32);
  surface.restore();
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
      pose.x += localX * state.speed * seconds;
      pose.y += localY * state.speed * seconds;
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
  ctx.fillStyle = '#0e1811';
  ctx.fillRect(0, 0, viewWidth, viewHeight);
  ctx.save();
  ctx.translate(-left, -top);
  ctx.beginPath();
  ctx.rect(0, 0, state.width, state.height);
  ctx.clip();
  if (terrain.width !== Math.ceil(state.width * ratio) || terrain.height !== Math.ceil(state.height * ratio)) {
    terrain.width = Math.ceil(state.width * ratio);
    terrain.height = Math.ceil(state.height * ratio);
    const paint = terrain.getContext('2d');
    paint.setTransform(ratio, 0, 0, ratio, 0, 0);
    ground(0, 0, state.width, state.height, paint);
  }
  ctx.drawImage(terrain, 0, 0, state.width, state.height);
  hedge(state.width, state.height);
  for (const item of state.flowers) flower(item.x, item.y, item.id);
  for (const bolt of state.lightning ?? []) {
    ctx.save();
    ctx.translate(bolt.x, bolt.y);
    ctx.rotate(Math.atan2(bolt.vy, bolt.vx));
    ctx.beginPath();
    ctx.moveTo(-14, 3);
    ctx.lineTo(-5, -4);
    ctx.lineTo(1, 3);
    ctx.lineTo(8, -3);
    ctx.strokeStyle = '#78aaff30';
    ctx.lineWidth = 28;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#78aaff';
    ctx.lineWidth = 6;
    ctx.stroke();
    ctx.strokeStyle = '#f2fbff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
  for (const player of state.players) {
    const { x, y, angle } = poses.get(player.id);
    ctx.globalAlpha = player.survived === false || !player.connected ? .45 : 1;
    snail(x, y, angle, player.color, BigInt(player.defense) >= BigInt(state.damage), player.shape);
    ctx.font = '700 14px system-ui';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f4f8eb';
    ctx.fillText(player.name, x, y - 33);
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
