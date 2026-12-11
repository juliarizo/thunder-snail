import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { advance, alphabet, beginRound, colors, fireLightning, setMap, setPaused, setShellColor, setShellShape, snapshot, turnPlayer } from './rules.js';
import { performance } from 'node:perf_hooks';

const rooms = new Map();
const sessions = new Map();
const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/game.js': ['game.js', 'text/javascript; charset=utf-8'],
}));

function broadcast(room, now = performance.now()) {
  const payload = `data: ${JSON.stringify(snapshot(room, now, player => Boolean(player.stream)))}\n\n`;
  for (const player of room.players) {
    if (player.stream && !player.stream.writableNeedDrain) player.stream.write(payload);
  }
}

function leave(player) {
  const { room } = player;
  sessions.delete(player.token);
  room.players = room.players.filter(member => member !== player);
  player.stream?.end();
  if (!room.players.length) rooms.delete(room.code);
  else broadcast(room);
}

let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const seconds = Math.min((now - lastTick) / 1000, 0.1);
  lastTick = now;
  for (const room of rooms.values()) {
    for (const player of room.players) {
      if (!player.stream && now - player.disconnected > 15_000) leave(player);
    }
    if (!room.players.length || room.phase === 'lobby' || room.phase === 'podium') continue;
    advance(room, now, seconds, player => Boolean(player.stream));
    broadcast(room, now);
  }
}, 33).unref();

function reply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function body(request) {
  let content = '';
  for await (const chunk of request) {
    content += chunk;
    if (content.length > 2048) throw new Error('Petició massa llarga.');
  }
  return JSON.parse(content || '{}');
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  try {
    if (request.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      const data = await readFile(new URL(`./public/${file}`, import.meta.url));
      response.writeHead(200, { 'Content-Type': type });
      return response.end(data);
    }
    if (request.method === 'GET' && path === '/events') {
      const player = sessions.get(url.searchParams.get('token'));
      if (!player) return reply(response, 404, { error: 'La sala ja no està disponible.' });
      if (player.stream) player.stream.end();
      player.stream = response;
      response.writeHead(200, {
        'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no', Connection: 'keep-alive',
      });
      const heartbeat = setInterval(() => response.write(': heartbeat\n\n'), 10_000);
      response.on('close', () => {
        clearInterval(heartbeat);
        if (player.stream !== response) return;
        player.stream = null;
        player.disconnected = performance.now();
        broadcast(player.room);
      });
      return broadcast(player.room);
    }
    if (request.method !== 'POST' || !path.startsWith('/api/')) return reply(response, 404, { error: 'Pàgina desconeguda.' });
    const data = await body(request);
    if (path === '/api/create' || path === '/api/join') {
      const practice = path === '/api/create' && data.practice === true;
      const submittedName = typeof data.name === 'string' ? data.name.trim().slice(0, 18) : '';
      const name = submittedName || (practice ? 'Cargol' : '');
      if (!name) return reply(response, 400, { error: 'Escriu un nom per al teu cargol.' });
      let room;
      if (path === '/api/create') {
        let code;
        do {
          code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
        } while (rooms.has(code));
        room = { code, practice, players: [], flowers: [], phase: 'lobby', round: 0, end: 0, damage: 5n, value: 1n, map: 'meadow' };
        rooms.set(code, room);
      } else {
        room = rooms.get(String(data.code).trim().toUpperCase());
        if (!room || room.practice) return reply(response, 404, { error: 'No hem trobat cap sala amb aquest codi.' });
        if (room.phase !== 'lobby') return reply(response, 409, { error: 'La partida ja ha començat.' });
        if (room.players.length >= 4) return reply(response, 409, { error: 'La sala és plena.' });
      }
      const player = {
        id: randomUUID(), token: randomUUID(), name, room,
        color: colors.find(color => !room.players.some(member => member.color === color)),
        x: 0, y: 0, angle: 0, vx: 0, vy: 0, coins: 0, flowers: 0,
        disconnected: performance.now(), survived: null,
      };
      room.players.push(player);
      sessions.set(player.token, player);
      if (practice) beginRound(room, performance.now());
      broadcast(room);
      return reply(response, 200, { token: player.token, id: player.id });
    }

    const player = sessions.get(data.token);
    if (!player) return reply(response, 404, { error: 'La sala ja no està disponible.' });
    const { room } = player;
    switch (path) {
      case '/api/fire':
        fireLightning(room, player, performance.now(), data.round);
        break;
      case '/api/shape':
        if (!setShellShape(room, player, data.shape)) return reply(response, 400, { error: 'Tria una forma vàlida mentre siguis a la sala.' });
        broadcast(room);
        break;
      case '/api/map':
        if (!setMap(room, player, data.map, performance.now())) return reply(response, 400, { error: 'Només l’amfitrió pot triar el mapa, i només a la sala d’espera.' });
        broadcast(room);
        break;
      case '/api/pause':
        if (!setPaused(room, player, Boolean(data.paused), performance.now())) return reply(response, 400, { error: 'Només pots pausar el mode de pràctica.' });
        broadcast(room);
        break;
      case '/api/color':
        if (!setShellColor(room, player, data.color)) return reply(response, 400, { error: 'Tria un color vàlid mentre siguis a la sala.' });
        broadcast(room);
        break;
      case '/api/start':
        if (room.players[0] !== player || room.phase !== 'lobby' || room.players.filter(member => member.stream).length < 2) {
          return reply(response, 409, { error: 'Calen almenys dos jugadors connectats i ha de començar l’amfitrió.' });
        }
        beginRound(room, performance.now());
        broadcast(room);
        break;
      case '/api/input': {
        if (room.phase === 'play' && data.round === room.round) turnPlayer(player, data.x, data.y);
        break;
      }
      case '/api/return':
        if (room.phase === 'podium') {
          room.phase = 'lobby';
          room.round = 0;
          room.end = 0;
          room.flowers = [];
          for (const member of room.players) Object.assign(member, { coins: 0, flowers: 0, survived: null });
          broadcast(room);
        }
        break;
      case '/api/leave':
        leave(player);
        break;
      default:
        return reply(response, 404, { error: 'Acció desconeguda.' });
    }
    return reply(response, 200, {});
  } catch {
    if (!response.headersSent) reply(response, 400, { error: 'No s’ha pogut processar la petició.' });
    else response.end();
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, '0.0.0.0', () => console.log(`Thunder Snail · http://localhost:${server.address().port}`));
