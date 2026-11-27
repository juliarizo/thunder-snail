const width = 1760;
const height = 1120;
export const colors = ['#d8ff67', '#ffc478', '#9acbff', '#ff9cb7'];
export const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomIndex(limit) {
  return Math.floor(crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32 * limit);
}

export function point(inset) {
  return { x: inset + randomIndex(width - 2 * inset), y: inset + randomIndex(height - 2 * inset) };
}

export function beginRound(room, now) {
  room.round++;
  room.damage = 5n << BigInt(room.round - 1);
  room.value = room.damage / 5n;
  room.flowers = Array.from({ length: Math.max(14, 64 - 4 * room.round) }, (_, id) => ({ id, ...point(35) }));
  room.phase = 'play';
  room.end = now + 20_000;
  room.elimination = false;
  for (const player of room.players) {
    Object.assign(player, point(80), { flowers: 0, vx: 0, vy: 0, survived: null, life: room.damage });
  }
}

export function snapshot(room, now, connected) {
  return {
    code: room.code, host: room.players[0]?.id, phase: room.phase, round: room.round,
    remaining: Math.max(0, room.end - now), width, height,
    damage: room.damage.toString(), value: room.value.toString(), flowers: room.flowers,
    players: room.players.map(({ id, name, color, x, y, angle, flowers, coins, survived, life, ...player }) => ({
      id, name, color, x, y, angle, coins, survived, life: life.toString(),
      defense: (BigInt(flowers) * room.value).toString(), connected: connected(player),
    })),
  };
}

export function advance(room, now, seconds, connected) {
  if (room.phase === 'play') {
    if (now >= room.end) {
      for (const player of room.players) {
        player.survived = player.flowers >= 5;
        if (player.survived) player.coins++;
        else {
          player.life -= room.damage;
          if (player.life <= 0n) room.elimination = true;
        }
      }
      room.phase = 'salt';
      room.end = now + 2800;
    } else {
      for (const player of room.players) {
        if (now - player.inputTime > 1200 || !connected(player)) continue;
        player.x = Math.max(24, Math.min(width - 24, player.x + player.vx * 265 * seconds));
        player.y = Math.max(24, Math.min(height - 24, player.y + player.vy * 265 * seconds));
      }
      room.flowers = room.flowers.filter(flower => {
        let closest = null;
        let distance = 28;
        for (const player of room.players) {
          if (!connected(player)) continue;
          const gap = Math.hypot(player.x - flower.x, player.y - flower.y);
          if (gap < distance) [closest, distance] = [player, gap];
        }
        if (closest) closest.flowers++;
        return !closest;
      });
    }
  } else if (now >= room.end) {
    if (room.elimination || room.players.some(player => player.coins >= 10)) room.phase = 'podium';
    else beginRound(room, now);
  }
}
