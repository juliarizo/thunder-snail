import { advance, alphabet, beginRound, colors, fireLightning, randomIndex, setMap, setPaused, setShellColor, setShellShape, snapshot, turnPlayer } from './rules.js';

const expiry = 60 * 60 * 1000;
const codePattern = /^[A-HJ-NP-Z2-9]{6}$/;
const inactive = 'La sala ja no està disponible.';

function json(data, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

function error(message, status) {
  return json({ error: message }, status);
}

function encode(room) {
  return JSON.stringify(room, (_, value) => typeof value === 'bigint' ? value.toString() : value);
}

function decode(value) {
  const room = JSON.parse(value);
  room.damage = BigInt(room.damage);
  room.value = BigInt(room.value);
  return room;
}

function addPlayer(room, name, now) {
  const player = {
    id: crypto.randomUUID(), token: crypto.randomUUID(), name, lastSeen: now,
    color: colors.find(color => !room.players.some(member => member.color === color)),
    x: 0, y: 0, angle: 0, vx: 0, vy: 0, coins: 0, flowers: 0,
    survived: null,
  };
  room.players.push(player);
  return { code: room.code, token: player.token, id: player.id };
}

async function create(db, name, now, practice) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = Array.from({ length: 6 }, () => alphabet[randomIndex(alphabet.length)]).join('');
    const room = { code, practice, players: [], flowers: [], phase: 'lobby', round: 0, end: 0, damage: 5n, value: 1n, tick: now, map: 'meadow' };
    const player = addPlayer(room, name, now);
    if (practice) beginRound(room, now);
    const result = await db.prepare('INSERT OR IGNORE INTO rooms (code, expires, state) VALUES (?, ?, ?)')
      .bind(code, now + expiry, encode(room)).run();
    if (result.meta.changes) return json(player);
  }
  return error('Torna a provar de crear la sala.', 503);
}

function applyAction(action, room, data, name, now) {
  const connected = player => now - player.lastSeen < 10_000;
  const count = room.players.length;
  room.players = room.players.filter(player => now - player.lastSeen < 15_000);
  if (action === 'join') {
    if (!room.players.length || room.practice) return { response: error(inactive, 404) };
    if (room.phase !== 'lobby') return { response: error('La partida ja ha començat.', 409) };
    if (room.players.length >= 4) return { response: error('La sala és plena.', 409) };
    return { changed: true, response: json(addPlayer(room, name, now)) };
  }

  const player = room.players.find(member => member.token === data.token);
  if (!player) return { response: error(inactive, 404) };
  let changed = room.players.length !== count;
  if (room.phase === 'play' || room.phase === 'salt') {
    const elapsed = Math.max(0, now - room.tick);
    if (elapsed >= 90 || now >= room.end) {
      advance(room, now, Math.min(elapsed / 1000, 0.25), connected);
      room.tick = now;
      changed = true;
    }
  }

  switch (action) {
    case 'fire':
      return { changed: fireLightning(room, player, now, data.round) || changed, response: json({}) };
    case 'sync': {
      if (now - player.lastSeen >= 3000) {
        player.lastSeen = now;
        changed = true;
      }
      if (room.phase === 'play' && data.round === room.round && turnPlayer(player, data.x, data.y)) changed = true;
      return { changed, response: json(snapshot(room, now, connected)) };
    }
    case 'shape':
      if (!setShellShape(room, player, data.shape)) return { response: error('Tria una forma vàlida mentre siguis a la sala.', 400) };
      break;
    case 'map':
      if (!setMap(room, player, data.map, now)) return { response: error('Només l’amfitrió pot triar el mapa, i només a la sala d’espera.', 400) };
      break;
    case 'pause':
      return { changed: setPaused(room, player, Boolean(data.paused), now) || changed, response: json({}) };
    case 'color':
      if (!setShellColor(room, player, data.color)) return { response: error('Tria un color vàlid mentre siguis a la sala.', 400) };
      break;
    case 'start':
      if (room.players[0] !== player || room.phase !== 'lobby' || room.players.filter(connected).length < 2) {
        return { response: error('Calen almenys dos jugadors connectats i ha de començar l’amfitrió.', 409) };
      }
      beginRound(room, now);
      room.tick = now;
      break;
    case 'return':
      if (room.phase !== 'podium') return { changed, response: json({}) };
      Object.assign(room, { phase: 'lobby', round: 0, end: 0, flowers: [] });
      for (const member of room.players) Object.assign(member, { coins: 0, flowers: 0, survived: null });
      break;
    case 'leave':
      room.players = room.players.filter(member => member !== player);
      break;
    default:
      return { response: error('Acció desconeguda.', 404) };
  }
  return { changed: true, response: json({}) };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && Object.hasOwn(assets, url.pathname)) {
      const [type, body] = assets[url.pathname];
      return new Response(body, { headers: { 'Content-Type': type } });
    }
    if (request.method !== 'POST' || !url.pathname.startsWith('/api/')) return error('Pàgina desconeguda.', 404);
    if (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) return error('Origen desconegut.', 403);
    const action = url.pathname.slice(5);
    let data;
    try {
      const bytes = await request.text();
      if (bytes.length > 2048) return error('Petició massa llarga.', 413);
      data = JSON.parse(bytes);
      if (!data || typeof data !== 'object') return error('Petició incorrecta.', 400);
    } catch {
      return error('Petició incorrecta.', 400);
    }
    const practice = action === 'create' && data.practice === true;
    const submittedName = typeof data.name === 'string' ? data.name.trim().slice(0, 18) : '';
    const name = submittedName || (practice ? 'Cargol' : '');
    if ((action === 'create' || action === 'join') && !name) return error('Escriu un nom per al teu cargol.', 400);
    const db = env.DB.withSession('first-primary');
    if (action === 'create') {
      const now = Date.now();
      if (randomIndex(16) === 0) ctx.waitUntil(env.DB.prepare('DELETE FROM rooms WHERE expires < ?').bind(now).run());
      return create(db, name, now, practice);
    }
    const code = typeof data.code === 'string' ? data.code.trim().toUpperCase() : '';
    if (!codePattern.test(code)) return error(inactive, 404);
    for (let attempt = 0; attempt < 5; attempt++) {
      const now = Date.now();
      const row = await db.prepare('SELECT version, state FROM rooms WHERE code = ? AND expires > ?').bind(code, now).first();
      if (!row) return error(inactive, 404);
      const room = decode(row.state);
      const result = applyAction(action, room, data, name, now);
      if (!result.changed) return result.response;
      const write = room.players.length
        ? await db.prepare('UPDATE rooms SET version = version + 1, expires = ?, state = ? WHERE code = ? AND version = ?')
          .bind(now + expiry, encode(room), code, row.version).run()
        : await db.prepare('DELETE FROM rooms WHERE code = ? AND version = ?').bind(code, row.version).run();
      if (write.meta.changes) return result.response;
    }
    return error('La sala està ocupada. Torna-ho a provar.', 503);
  },
};
