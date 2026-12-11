const width = 1760;
const height = 1120;
const speed = 265;
const edge = 24;
const pickupRadius = 48;
const lightningSpeed = 640;
const lightningHitRadius = 40;

export function fireLightning(room, player, now, round) {
  if (room.phase !== 'play' || now >= room.end || round !== room.round || now < (player.nextShot ?? 0) || player.flowers < 1) return false;
  player.flowers--;
  player.nextShot = now + 650;
  (room.lightning ??= []).push({
    owner: player.id, x: player.x, y: player.y,
    vx: Math.cos(player.angle) * lightningSpeed, vy: Math.sin(player.angle) * lightningSpeed,
    remaining: .5,
  });
  return true;
}
export const colors = ['#d8ff67', '#ffc478', '#9acbff', '#ff9cb7'];
export const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// Mapes del joc. Cada obstacle és un rectangle {x,y,w,h} o un cercle
// {x,y,r} amb el tipus de moble/decoració que el client ha de dibuixar.
export const maps = {
  meadow: { label: 'Prat de llana', pickup: 'flower', obstacles: [] },
  house: {
    label: 'La casa',
    pickup: 'crumb',
    obstacles: [
      { type: 'sofa', x: 200, y: 160, w: 360, h: 110 },
      { type: 'fireplace', x: 730, y: 90, w: 280, h: 70 },
      { type: 'bookshelf', x: 1200, y: 150, w: 380, h: 80 },
      { type: 'coffeeTable', x: 300, y: 350, w: 190, h: 80 },
      { type: 'plant', x: 880, y: 330, r: 40 },
      { type: 'diningTable', x: 1140, y: 410, w: 390, h: 170 },
      { type: 'counter', x: 100, y: 510, w: 220, h: 85 },
      { type: 'armchair', x: 620, y: 560, w: 140, h: 115 },
      { type: 'bed', x: 180, y: 720, w: 310, h: 230 },
      { type: 'lamp', x: 760, y: 880, r: 36 },
      { type: 'wardrobe', x: 1390, y: 800, w: 290, h: 120 },
    ],
  },
  forest: {
    label: 'El bosc',
    pickup: 'mushroom',
    obstacles: [
      { type: 'log', x: 180, y: 190, w: 360, h: 56 },
      { type: 'log', x: 1150, y: 170, w: 380, h: 56 },
      { type: 'log', x: 650, y: 430, w: 420, h: 56 },
      { type: 'log', x: 520, y: 520, w: 56, h: 240 },
      { type: 'log', x: 1160, y: 280, w: 56, h: 300 },
      { type: 'log', x: 1460, y: 480, w: 56, h: 340 },
      { type: 'log', x: 300, y: 820, w: 340, h: 56 },
      { type: 'log', x: 1080, y: 880, w: 360, h: 56 },
      { type: 'stump', x: 180, y: 560, r: 30 },
      { type: 'stump', x: 1330, y: 330, r: 34 },
      { type: 'stump', x: 820, y: 760, r: 38 },
    ],
  },
  moon: { label: 'La lluna', pickup: 'star', obstacles: [] },
};
const snailRadius = 20;

function hitsObstacle(map, x, y, radius = snailRadius) {
  return (maps[map]?.obstacles ?? []).some(obstacle => {
    if (obstacle.r !== undefined) return Math.hypot(x - obstacle.x, y - obstacle.y) < radius + obstacle.r;
    const cx = Math.max(obstacle.x, Math.min(obstacle.x + obstacle.w, x));
    const cy = Math.max(obstacle.y, Math.min(obstacle.y + obstacle.h, y));
    return Math.hypot(x - cx, y - cy) < radius;
  });
}

function movePlayer(map, player, dx, dy) {
  const targetX = Math.max(edge, Math.min(width - edge, player.x + dx));
  const targetY = Math.max(edge, Math.min(height - edge, player.y + dy));
  const deltaX = targetX - player.x;
  const deltaY = targetY - player.y;
  if (!hitsObstacle(map, targetX, targetY)) {
    player.x = targetX;
    player.y = targetY;
    return;
  }
  // Avança fins just abans de l'obstacle (cerca binària sobre el moviment).
  let low = 0;
  let high = 1;
  for (let i = 0; i < 12; i++) {
    const mid = (low + high) / 2;
    if (hitsObstacle(map, player.x + deltaX * mid, player.y + deltaY * mid)) high = mid;
    else low = mid;
  }
  player.x += deltaX * low;
  player.y += deltaY * low;
}

export function turnPlayer(player, x, y) {
  if (!((x === 0 && (y === -1 || y === 1)) || (y === 0 && (x === -1 || x === 1)))) return false;
  if (player.vx === x && player.vy === y) return false;
  Object.assign(player, { vx: x, vy: y, angle: Math.atan2(y, x) });
  return true;
}

export function setShellColor(room, player, color) {
  if ((room.phase !== 'lobby' && !room.practice) || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return false;
  player.color = color.toLowerCase();
  return true;
}

const shellShapes = new Set(['normal', 'star', 'seashell', 'tv', 'sponge', 'frog', 'mushroom']);

export function setShellShape(room, player, shape) {
  if ((room.phase !== 'lobby' && !room.practice) || !shellShapes.has(shape)) return false;
  player.shape = shape;
  return true;
}

export function setMap(room, player, map, now = performance.now()) {
  if (!maps[map] || room.players[0] !== player) return false;
  if (room.phase === 'lobby') {
    room.map = map;
    return true;
  }
  // Al mode de pràctica, canviar el mapa reinicia la ronda en curs.
  if (room.practice) {
    room.map = map;
    restartRound(room, now);
    return true;
  }
  return false;
}

export function setPaused(room, player, paused, now = performance.now()) {
  if (!room.practice || room.players[0] !== player || (room.phase !== 'play' && room.phase !== 'salt')) return false;
  if (Boolean(paused) === Boolean(room.paused)) return true;
  if (paused) {
    room.paused = true;
    room.pausedAt = now;
  } else {
    if (room.pausedAt) room.end += Math.max(0, now - room.pausedAt);
    room.paused = false;
    room.pausedAt = undefined;
  }
  return true;
}

export function randomIndex(limit) {
  return Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 * limit);
}

export function point(inset) {
  return { x: inset + randomIndex(width - 2 * inset), y: inset + randomIndex(height - 2 * inset) };
}

function pointFor(map, inset, clearance) {
  let candidate = point(inset);
  for (let i = 0; i < 40 && hitsObstacle(map, candidate.x, candidate.y, clearance); i++) {
    candidate = point(inset);
  }
  return candidate;
}

export function beginRound(room, now) {
  room.round++;
  room.damage = BigInt(5 + room.round);
  room.value = 1n;
  restartRound(room, now);
}

export function restartRound(room, now) {
  const flowerCount = Math.max(Number(room.damage) * room.players.length, 62 - 2 * room.round);
  const map = maps[room.map] ? room.map : 'meadow';
  room.flowers = Array.from({ length: flowerCount }, (_, id) => ({ id, ...pointFor(map, 35, 34) }));
  room.phase = 'play';
  room.end = now + 20_000;
  room.elimination = false;
  room.lightning = [];
  if (room.paused) room.pausedAt = now;
  for (const player of room.players) {
    Object.assign(player, pointFor(map, 80, 26), { flowers: 0, vx: 1, vy: 0, angle: 0, nextShot: 0, survived: null });
  }
}

export function snapshot(room, now, connected) {
  const map = maps[room.map] ? room.map : 'meadow';
  return {
    code: room.code, host: room.players[0]?.id, phase: room.phase, round: room.round, practice: Boolean(room.practice),
    map, pickup: maps[map].pickup, obstacles: maps[map].obstacles,
    time: now, remaining: Math.max(0, room.end - (room.paused ? room.pausedAt ?? now : now)), width, height, speed, edge,
    damage: room.damage.toString(), value: room.value.toString(), flowers: room.flowers,
    lightning: room.lightning ?? [],
    players: room.players.map(player => {
      const online = connected(player);
      const moving = room.phase === 'play' && online;
      const { id, name, color, x, y, angle, flowers, coins, survived } = player;
      return {
        id, name, color, shape: player.shape ?? 'normal', x, y, angle, coins, survived,
        vx: moving ? player.vx : 0, vy: moving ? player.vy : 0,
        defense: (BigInt(flowers) * room.value).toString(), connected: online,
      };
    }),
  };
}

function moveLightning(room, seconds, starts) {
  room.lightning = (room.lightning ?? []).filter(bolt => {
    const elapsed = Math.min(seconds, bolt.remaining);
    const dx = bolt.vx * elapsed;
    const dy = bolt.vy * elapsed;
    let target;
    let first = Infinity;
    for (const [player, start] of starts) {
      if (player.id === bolt.owner) continue;
      const rx = start.x - bolt.x;
      const ry = start.y - bolt.y;
      const vx = dx - (player.x - start.x);
      const vy = dy - (player.y - start.y);
      const along = Math.max(0, Math.min(1, (rx * vx + ry * vy) / (vx * vx + vy * vy || 1)));
      if (along < first && Math.hypot(rx - vx * along, ry - vy * along) <= lightningHitRadius) {
        target = player;
        first = along;
      }
    }
    if (target) {
      target.flowers = Math.max(0, target.flowers - 3);
      return false;
    }
    if (hitsObstacle(room.map, bolt.x + dx, bolt.y + dy, 6)) return false;
    bolt.x += dx;
    bolt.y += dy;
    bolt.remaining -= elapsed;
    return bolt.remaining > 0 && bolt.x >= 0 && bolt.x <= width && bolt.y >= 0 && bolt.y <= height;
  });
}

export function advance(room, now, seconds, connected) {
  if (room.paused) return;
  if (room.phase === 'play') {
    if (now >= room.end) {
      for (const player of room.players) {
        player.survived = BigInt(player.flowers) * room.value >= room.damage;
        if (player.survived) player.coins++;
        else room.elimination = true;
      }
      room.phase = 'salt';
      room.lightning = [];
      room.end = now + 2800;
    } else {
      const starts = new Map();
      for (const player of room.players) {
        if (!connected(player)) continue;
        starts.set(player, { x: player.x, y: player.y });
        movePlayer(room.map, player, player.vx * speed * seconds, player.vy * speed * seconds);
      }
      room.flowers = room.flowers.filter(flower => {
        let closest = null;
        let distance = pickupRadius;
        for (const player of room.players) {
          if (!connected(player)) continue;
          const start = starts.get(player) ?? player;
          const dx = player.x - start.x;
          const dy = player.y - start.y;
          const progress = ((flower.x - start.x) * dx + (flower.y - start.y) * dy) / (dx * dx + dy * dy || 1);
          const along = Math.max(0, Math.min(1, progress));
          const gap = Math.hypot(start.x + dx * along - flower.x, start.y + dy * along - flower.y);
          if (gap < distance) [closest, distance] = [player, gap];
        }
        if (closest) closest.flowers++;
        return !closest;
      });
      moveLightning(room, seconds, starts);
    }
  } else if (now >= room.end) {
    if (room.elimination || room.players.some(player => player.coins >= 10)) room.phase = 'podium';
    else beginRound(room, now);
  }
}
