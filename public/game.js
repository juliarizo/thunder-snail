const $ = id => document.getElementById(id);
const canvas = $('field');
const ctx = canvas.getContext('2d');
const terrain = document.createElement('canvas');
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
    $('defense').animate?.([{ color: '#aa4631' }, { color: '#694922' }], 350);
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
  $('life').textContent = me.life;
  $('coins').textContent = `${me.coins} / 10`;
  if (state.phase === 'salt') $('storm-result').textContent = me.survived ? 'Closca protegida · +1 moneda' : `−${state.damage} de vida · 0 monedes`;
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
  if (!movement.has(key) || state?.phase !== 'play') return;
  event.preventDefault();
  if (event.repeat) return;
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

function flower(x, y, id) {
  const color = ['#ad463a', '#b45067', '#745d8f', '#b37320'][id % 4];
  ellipse(x, y + 5, 13, 8, '#5d3c2870');
  ellipse(x, y, 13, 12, '#fff1cb');
  for (let petal = 0; petal < 5; petal++) {
    const angle = petal * Math.PI * 2 / 5 + id;
    ellipse(x + Math.cos(angle) * 6, y + Math.sin(angle) * 6, 4.9, 4.2, color, angle);
  }
  ellipse(x, y, 3.4, 3.4, '#f7cb63');
}

function snail(x, y, angle, color, protectedShell) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ellipse(-3, 4, 27, 18, '#573a2880');
  if (protectedShell) ellipse(0, 0, 33, 30, '#fff1b375');
  ellipse(1, 0, 27, 12, '#fff1cc');
  ellipse(1, 0, 25, 10, '#a2a568');
  ellipse(19, 0, 12, 13, '#fff1cc');
  ellipse(19, 0, 10, 11, '#b3b675');
  for (const side of [-1, 1]) {
    ctx.strokeStyle = '#fff1cc';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(23, side * 7);
    ctx.lineTo(31, side * 13);
    ctx.stroke();
    ellipse(31, side * 13, 4, 4, '#f5f9db');
    ellipse(32, side * 13, 2, 2, '#17241a');
  }
  ellipse(-7, 0, 22, 20, '#69452d');
  ellipse(-7, 0, 21, 19, '#fff1cc');
  ellipse(-7, 0, 18.5, 16.5, color);
  ctx.beginPath();
  for (let i = 0; i <= 48; i++) {
    const radius = 14 * (1 - i / 52);
    const turn = i * .21;
    ctx.lineTo(-7 + Math.cos(turn) * radius, Math.sin(turn) * radius);
  }
  ctx.strokeStyle = '#2634219c';
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function ground(left, top, width, height, surface = ctx) {
  surface.fillStyle = '#bda36d';
  surface.fillRect(left, top, width, height);
  for (let y = Math.floor(top / 64); y * 64 < top + height; y++) {
    for (let x = Math.floor(left / 64); x * 64 < left + width; x++) {
      const seed = ((x * 73856093) ^ (y * 19349663)) >>> 0;
      const px = x * 64 + seed % 50;
      const py = y * 64 + (seed >>> 8) % 50;
      ellipse(px, py, 32, 18, seed % 2 ? '#a9a16a' : '#c7ab73', seed % 6, surface);
      for (let leaf = -1; leaf <= 1; leaf++) {
        ellipse(px + leaf * 5, py - Math.abs(leaf), 2.6, 5, '#777a47', leaf * .55, surface);
      }
      if (seed % 7 === 0) {
        ellipse(px + 14, py - 5, 2.8, 5, '#e6d4a9', 0, surface);
        ellipse(px + 14, py - 10, 7, 4, '#92573b', 0, surface);
      }
    }
  }
}

function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

function woodland(width, height) {
  const sky = ctx.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, '#acb9bb');
  sky.addColorStop(.7, '#ead3a4');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, width, height);
  for (const [x, y, size] of [[.12,.19,.09],[.43,.11,.08],[.78,.23,.09],[.96,.14,.08]]) {
    ellipse(width * x, height * y, width * size, height * .047, '#f5e8ca');
    ellipse(width * (x + .016), height * (y - .026), width * size * .5, height * .042, '#f5e8ca');
  }
  for (let i = 0; i < 13; i++) {
    const x = width * (i + .4) / 13;
    const base = height * (.76 + (i % 3) * .045);
    const size = height * (.11 + (i * 7 % 5) * .025);
    const spread = Math.min(size * .48, width * .065);
    ctx.fillStyle = '#795235';
    ctx.fillRect(x - 4, base - size * .25, 8, size * .35);
    ctx.beginPath();
    ctx.moveTo(x, base - size);
    ctx.lineTo(x + spread * .65, base - size * .47);
    ctx.lineTo(x + spread * .34, base - size * .47);
    ctx.lineTo(x + spread, base);
    ctx.lineTo(x - spread, base);
    ctx.lineTo(x - spread * .34, base - size * .47);
    ctx.lineTo(x - spread * .65, base - size * .47);
    ctx.closePath();
    ctx.fillStyle = ['#b2743f', '#9c8846', '#c09350'][i % 3];
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#f3ddb0';
    ctx.stroke();
  }
  ellipse(width * .24, height * 1.02, width * .68, height * .25, '#8a8b56');
  ellipse(width * .82, height * 1.02, width * .58, height * .22, '#b48a51');
  for (const [x, y] of [[.07,.88],[.14,.91],[.85,.88],[.94,.92]]) {
    ellipse(width * x, height * y, 5, 11, '#f5e2b9');
    ellipse(width * x, height * y - 10, 14, 8, '#a24939');
    ellipse(width * x - 5, height * y - 12, 2, 2, '#fff1cb');
    ellipse(width * x + 5, height * y - 10, 2, 2, '#fff1cb');
  }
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
    woodland(viewWidth, viewHeight);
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
  ctx.fillStyle = '#7b5538';
  ctx.fillRect(0, 0, viewWidth, viewHeight);
  ctx.save();
  ctx.translate(-left, -top);
  ctx.beginPath();
  ctx.rect(0, 0, state.width, state.height);
  ctx.clip();
  if (terrain.width !== state.width || terrain.height !== state.height) {
    terrain.width = state.width;
    terrain.height = state.height;
    ground(0, 0, terrain.width, terrain.height, terrain.getContext('2d'));
  }
  ctx.drawImage(terrain, 0, 0);
  ctx.strokeStyle = '#f5e1b5';
  ctx.lineWidth = 5;
  ctx.strokeRect(0, 0, state.width, state.height);
  for (const item of state.flowers) flower(item.x, item.y, item.id);
  for (const player of state.players) {
    const { x, y, angle } = poses.get(player.id);
    ctx.globalAlpha = player.survived === false || !player.connected ? .45 : 1;
    snail(x, y, angle, player.color, BigInt(player.defense) >= BigInt(state.damage));
    ctx.font = '700 14px system-ui';
    ctx.textAlign = 'center';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#fff1ce';
    ctx.strokeText(player.name, x, y - 33);
    ctx.fillStyle = '#3e291b';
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
