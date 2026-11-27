import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

const rooms = new Map();
const sessions = new Map();
const width = 1760;
const height = 1120;
const colors = ['#d8ff67', '#ffc478', '#9acbff', '#ff9cb7'];
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const assets = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/game.js': ['game.js', 'text/javascript; charset=utf-8'],
}));

function point(inset) {
  return { x: randomInt(inset, width - inset), y: randomInt(inset, height - inset) };
}

function beginRound(room, now) {
  room.round++;
  room.damage = 5n << BigInt(room.round - 1);
  room.value = room.damage / 5n;
  room.flowers = Array.from({ length: Math.max(14, 64 - 4 * room.round) }, (_, id) => ({ id, ...point(35) }));
  room.phase = 'play';
  room.end = now + 20_000;
  for (const player of room.players) {
    Object.assign(player, point(80), { flowers: 0, vx: 0, vy: 0, survived: null, life: room.damage });
  }
}

function snapshot(room, now) {
  return {
    code: room.code, host: room.players[0]?.id, phase: room.phase, round: room.round,
    remaining: Math.max(0, room.end - now), width, height,
    damage: room.damage.toString(), value: room.value.toString(), flowers: room.flowers,
    players: room.players.map(({ id, name, color, x, y, angle, flowers, coins, survived, life, stream }) => ({
      id, name, color, x, y, angle, coins, survived, life: life.toString(),
      defense: (BigInt(flowers) * room.value).toString(), connected: Boolean(stream),
    })),
  };
}

function broadcast(room, now = performance.now()) {
  const payload = `data: ${JSON.stringify(snapshot(room, now))}\n\n`;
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
    if (room.phase === 'play') {
      if (now >= room.end) {
        for (const player of room.players) {
          player.survived = player.flowers >= 5;
          if (player.survived) player.coins++;
          else player.life -= room.damage;
        }
        room.phase = 'salt';
        room.end = now + 2800;
      } else {
        for (const player of room.players) {
          if (now - player.inputTime > 1200 || !player.stream) continue;
          player.x = Math.max(24, Math.min(width - 24, player.x + player.vx * 265 * seconds));
          player.y = Math.max(24, Math.min(height - 24, player.y + player.vy * 265 * seconds));
        }
        room.flowers = room.flowers.filter(flower => {
          let closest = null;
          let distance = 28;
          for (const player of room.players) {
            if (!player.stream) continue;
            const gap = Math.hypot(player.x - flower.x, player.y - flower.y);
            if (gap < distance) [closest, distance] = [player, gap];
          }
          if (closest) closest.flowers++;
          return !closest;
        });
      }
    } else if (now >= room.end) {
      if (room.players.some(player => player.coins >= 10)) room.phase = 'podium';
      else beginRound(room, now);
    }
    broadcast(room, now);
  }
}, 50).unref();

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
      const name = typeof data.name === 'string' ? data.name.trim().slice(0, 18) : '';
      if (!name) return reply(response, 400, { error: 'Escriu un nom per al teu cargol.' });
      let room;
      if (path === '/api/create') {
        let code;
        do {
          code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
        } while (rooms.has(code));
        room = { code, players: [], flowers: [], phase: 'lobby', round: 0, end: 0, damage: 5n, value: 1n };
        rooms.set(code, room);
      } else {
        room = rooms.get(String(data.code).trim().toUpperCase());
        if (!room) return reply(response, 404, { error: 'No hem trobat cap sala amb aquest codi.' });
        if (room.phase !== 'lobby') return reply(response, 409, { error: 'La partida ja ha començat.' });
        if (room.players.length >= 4) return reply(response, 409, { error: 'La sala és plena.' });
      }
      const player = {
        id: randomUUID(), token: randomUUID(), name, room,
        color: colors.find(color => !room.players.some(member => member.color === color)),
        x: 0, y: 0, angle: 0, vx: 0, vy: 0, coins: 0, flowers: 0, life: 5n,
        inputTime: 0, disconnected: performance.now(), survived: null,
      };
      room.players.push(player);
      sessions.set(player.token, player);
      broadcast(room);
      return reply(response, 200, { token: player.token, id: player.id });
    }

    const player = sessions.get(data.token);
    if (!player) return reply(response, 404, { error: 'La sala ja no està disponible.' });
    const { room } = player;
    switch (path) {
      case '/api/start':
        if (room.players[0] !== player || room.phase !== 'lobby' || room.players.filter(member => member.stream).length < 2) {
          return reply(response, 409, { error: 'Calen almenys dos jugadors connectats i ha de començar l’amfitrió.' });
        }
        beginRound(room, performance.now());
        broadcast(room);
        break;
      case '/api/input': {
        if (room.phase !== 'play') break;
        const x = [-1, 0, 1].includes(data.x) ? data.x : 0;
        const y = [-1, 0, 1].includes(data.y) ? data.y : 0;
        const length = Math.hypot(x, y) || 1;
        player.vx = x / length;
        player.vy = y / length;
        if (x || y) player.angle = Math.atan2(y, x);
        player.inputTime = performance.now();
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
