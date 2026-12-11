const width = 1760;
const height = 1120;
const speed = 265;
const edge = 24;
const pickupRadius = 48;
const lightningSpeed = 640;

export function fireLightning(room, player, now, round) {
  if (room.phase !== 'play' || now >= room.end || round !== room.round || now < (player.nextShot ?? 0)) return false;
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

export function turnPlayer(player, x, y) {
  if (!((x === 0 && (y === -1 || y === 1)) || (y === 0 && (x === -1 || x === 1)))) return false;
  if (player.vx === x && player.vy === y) return false;
  Object.assign(player, { vx: x, vy: y, angle: Math.atan2(y, x) });
  return true;
}

export function setShellColor(room, player, color) {
  if (room.phase !== 'lobby' || typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) return false;
  player.color = color.toLowerCase();
  return true;
}

const shellShapes = new Set(['normal', 'star', 'seashell', 'tv', 'sponge', 'frog', 'mushroom']);

export function setShellShape(room, player, shape) {
  if (room.phase !== 'lobby' || !shellShapes.has(shape)) return false;
  player.shape = shape;
  return true;
}

export function randomIndex(limit) {
  return Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 * limit);
}

export function point(inset) {
  return { x: inset + randomIndex(width - 2 * inset), y: inset + randomIndex(height - 2 * inset) };
}

export function beginRound(room, now) {
  room.round++;
  room.damage = BigInt(5 + Math.floor((room.round - 1) * 3 / 4));
  room.value = 1n;
  const flowerCount = Math.max(Number(room.damage) * room.players.length, 62 - 2 * room.round);
  room.flowers = Array.from({ length: flowerCount }, (_, id) => ({ id, ...point(35) }));
  room.phase = 'play';
  room.end = now + 20_000;
  room.elimination = false;
  room.lightning = [];
  for (const player of room.players) {
    Object.assign(player, point(80), { flowers: 0, vx: 1, vy: 0, angle: 0, nextShot: 0, survived: null, life: room.damage });
  }
}

export function snapshot(room, now, connected) {
  return {
    code: room.code, host: room.players[0]?.id, phase: room.phase, round: room.round, practice: Boolean(room.practice),
    time: now, remaining: Math.max(0, room.end - now), width, height, speed, edge,
    damage: room.damage.toString(), value: room.value.toString(), flowers: room.flowers,
    lightning: room.lightning ?? [],
    players: room.players.map(player => {
      const online = connected(player);
      const moving = room.phase === 'play' && online;
      const { id, name, color, x, y, angle, flowers, coins, survived, life } = player;
      return {
        id, name, color, shape: player.shape ?? 'normal', x, y, angle, coins, survived, life: life.toString(),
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
      if (along < first && Math.hypot(rx - vx * along, ry - vy * along) <= 23) {
        target = player;
        first = along;
      }
    }
    if (target) {
      target.flowers = Math.max(0, target.flowers - 1);
      return false;
    }
    bolt.x += dx;
    bolt.y += dy;
    bolt.remaining -= elapsed;
    return bolt.remaining > 0 && bolt.x >= 0 && bolt.x <= width && bolt.y >= 0 && bolt.y <= height;
  });
}

export function advance(room, now, seconds, connected) {
  if (room.phase === 'play') {
    if (now >= room.end) {
      for (const player of room.players) {
        player.survived = BigInt(player.flowers) * room.value >= room.damage;
        if (player.survived) player.coins++;
        else {
          player.life -= room.damage;
          if (player.life <= 0n) room.elimination = true;
        }
      }
      room.phase = 'salt';
      room.lightning = [];
      room.end = now + 2800;
    } else {
      const starts = new Map();
      for (const player of room.players) {
        if (!connected(player)) continue;
        starts.set(player, { x: player.x, y: player.y });
        player.x = Math.max(edge, Math.min(width - edge, player.x + player.vx * speed * seconds));
        player.y = Math.max(edge, Math.min(height - edge, player.y + player.vy * speed * seconds));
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
