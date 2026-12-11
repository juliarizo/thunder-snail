import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';

const { Mesh, Group, Color } = THREE;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const seeded = seed => () => (seed = seed * 16807 % 2147483647) / 2147483647;
const tint = (color, amount, to = '#ffffff') => '#' + new Color(color).lerp(new Color(to), amount).getHexString();

function texture(draw) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  draw(canvas.getContext('2d'));
  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

// Short fibres that make every surface look like twisted yarn.
const fibre = texture(g => {
  const random = seeded(7);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 128, 128);
  g.lineCap = 'round';
  g.lineWidth = 2;
  for (let i = 0; i < 200; i++) {
    const x = random() * 128, y = random() * 128;
    g.strokeStyle = random() > .5 ? '#0000002a' : '#00000012';
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + 10, y + 6); g.stroke();
  }
});

// Rows of knitted V stitches for the ground.
const knit = texture(g => {
  g.fillStyle = '#9a9a9a';
  g.fillRect(0, 0, 128, 128);
  g.lineCap = g.lineJoin = 'round';
  for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
    const x = col * 32 + 16, y = row * 32 + 3;
    for (const [width, color] of [[11, '#6c6c6c'], [6, '#ffffff']]) {
      g.lineWidth = width; g.strokeStyle = color;
      g.beginPath(); g.moveTo(x - 11, y); g.lineTo(x, y + 22); g.lineTo(x + 11, y); g.stroke();
    }
  }
});

const mats = new Map();
export function woolMat(color) {
  if (mats.size > 80) { mats.forEach(material => material.dispose()); mats.clear(); }
  if (!mats.has(color)) mats.set(color, new THREE.MeshStandardMaterial({ color, map: fibre, flatShading: true, roughness: 1 }));
  return mats.get(color);
}

const geos = new Map();
const geo = (key, make) => geos.get(key) ?? (geos.set(key, make()), geos.get(key));
const cyl = () => geo('cyl', () => new THREE.CylinderGeometry(1, 1, 1, 6));
const box = () => geo('box', () => new THREE.BoxGeometry(1, 1, 1));
const dome = () => geo('dome', () => new THREE.SphereGeometry(1, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2));

function part(geometry, color, [x, y, z] = [0, 0, 0], [sx, sy, sz] = [1, 1, 1], rotation = [0, 0, 0]) {
  const mesh = new Mesh(geometry, woolMat(color));
  mesh.position.set(x, y, z);
  mesh.scale.set(sx, sy, sz);
  mesh.rotation.set(...rotation);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}
const B = (color, position, size, rotation) =>
  part(geo('ball', () => new THREE.IcosahedronGeometry(1, 1)), color, position, Array.isArray(size) ? size : [size, size, size], rotation);

// A strand wound around a sphere, like a ball of yarn.
function yarn(color, radius) {
  const points = Array.from({ length: 61 }, (_, i) => {
    const t = i / 60, phi = t * Math.PI, theta = t * Math.PI * 12;
    return V(Math.sin(phi) * Math.cos(theta) * radius, Math.cos(phi) * radius, Math.sin(phi) * Math.sin(theta) * radius);
  });
  const mesh = new Mesh(geo(`yarn${radius}`, () => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 150, radius * .1, 4)), woolMat(color));
  mesh.castShadow = true;
  return mesh;
}

// Each shell sits on y = 0 and is roughly 50 units wide. Keys match the lobby <select>.
const shells = {
  normal: c => { const strand = yarn(tint(c, .4), 22.5); strand.position.y = 21; return [B(c, [0, 21, 0], 21), strand, B(tint(c, .5), [0, 43, 0], 4)]; },
  star: c => {
    const star = geo('star', () => {
      const shape = new THREE.Shape();
      for (let i = 0; i < 10; i++) shape[i ? 'lineTo' : 'moveTo'](Math.cos(i * Math.PI / 5) * (i % 2 ? 11 : 27), Math.sin(i * Math.PI / 5) * (i % 2 ? 11 : 27));
      return new THREE.ExtrudeGeometry(shape, { depth: 14, bevelThickness: 4, bevelSize: 3, bevelSegments: 1 }).rotateX(-Math.PI / 2);
    });
    return [part(star, c, [0, 6, 0]), B(tint(c, .5), [0, 23, 0], [5, 3, 5])];
  },
  seashell: c => [part(dome(), c, [0, 0, 0], [25, 20, 25]), ...Array.from({ length: 7 }, (_, i) => {
    const a = i * Math.PI * 2 / 7;
    const rib = geo(`rib${i}`, () => new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(V(0, 20, 0), V(Math.cos(a) * 15, 17, Math.sin(a) * 15), V(Math.cos(a) * 25, 0, Math.sin(a) * 25)), 6, 1.8, 4));
    return part(rib, tint(c, .45));
  })],
  tv: c => {
    const dark = '#2d3a3a';
    return [
      part(box(), c, [0, 15, 0], [42, 30, 34]),
      part(box(), dark, [-1, 30.5, 0], [32, 2, 26]),
      part(box(), tint(dark, .35), [-6, 31.7, -4], [12, .8, 3], [0, .4, 0]),
      part(cyl(), '#4a4a4a', [-6, 38, -5], [.9, 16, .9], [0, 0, .5]),
      part(cyl(), '#4a4a4a', [-6, 38, 5], [.9, 16, .9], [0, 0, -.5]),
      B(tint(c, .5, '#000'), [22, 16, 9], 2.4), B(tint(c, .5, '#000'), [22, 16, -9], 2.4),
    ];
  },
  sponge: c => [B(c, [0, 14, 0], [26, 15, 22]), ...[[-10, 27, -4, 4], [6, 28, 6, 3.5], [12, 25, -10, 3], [-4, 27, 8, 3], [16, 24, 8, 3.3], [-16, 24, 8, 3]]
    .map(([x, y, z, r]) => B(tint(c, .55, '#000'), [x, y - 1, z], [r, r * .6, r]))],
  frog: c => [B(c, [0, 13, 0], [23, 14, 19]), ...[-1, 1].flatMap(s => [
    B('#fff7dc', [12, 27, s * 9], 6.2), B('#2d3a3a', [16, 28, s * 9], 3), B(tint(c, .3, '#000'), [-2, 4, s * 17], [7, 4, 3]),
  ])],
  mushroom: c => [
    part(cyl(), '#f3e6c4', [0, 8, 0], [9, 16, 9]),
    part(dome(), c, [0, 14, 0], [27, 18, 27]),
    part(cyl(), '#f3e6c4', [0, 14, 0], [26, 1, 26]),
    ...[[-12, -4], [3, -14], [13, -2], [2, 9], [-9, 10]].map(([x, z]) =>
      B('#fff3d0', [x, 14 + 18 * Math.sqrt(Math.max(0, 1 - (x * x + z * z) / 729)) - .5, z], [4.2, 2, 4.2])),
  ],
};

// The snail faces +x. userData holds what the renderer animates.
export function buildSnail() {
  const root = new Group(), tilt = new Group(), skin = '#d8cf8f';
  tilt.add(B('#b9b36a', [0, 3, 0], [35, 5, 17]), B(skin, [0, 8, 0], [33, 10, 15]), B(skin, [29, 13, 0], [10, 9, 9]), B(skin, [-31, 5, 0], [7, 5, 7]),
    B('#ee9aa8', [36, 11, 6], 2.4), B('#ee9aa8', [36, 11, -6], 2.4));
  const eyes = [-1, 1].map(side => {
    const stalk = new Group();
    stalk.position.set(31, 17, side * 5);
    stalk.userData.side = side;
    stalk.add(part(cyl(), skin, [0, 6, 0], [1.8, 12, 1.8]), B('#2d3a3a', [0, 13, 0], 3));
    tilt.add(stalk);
    return stalk;
  });
  const ring = new Mesh(geo('ring', () => new THREE.TorusGeometry(42, 2.6, 4, 24).rotateX(Math.PI / 2)), new THREE.MeshBasicMaterial({ color: '#d8ff67', transparent: true, opacity: .75 }));
  ring.position.y = 3;
  ring.visible = false;
  root.add(tilt, ring);
  Object.assign(root.userData, { tilt, eyes, ring, shell: null, shellKey: '' });
  return root;
}

export function setShell(snail, color, shape = 'normal') {
  const data = snail.userData, key = `${color}:${shape}`;
  if (data.shellKey === key) return;
  data.shellKey = key;
  if (data.shell) data.tilt.remove(data.shell);
  data.shell = new Group();
  data.shell.position.set(-8, 15, 0);
  data.shell.add(...(shells[shape] ?? shells.normal)(color));
  data.tilt.add(data.shell);
}

const petals = ['#ff8f70', '#ff6fa5', '#8c7bff', '#ffd24d'];
export function buildFlower(id) {
  const flower = new Group(), head = new Group(), color = petals[id % 4];
  head.position.y = 13;
  head.rotation.x = .5;
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * 2 / 5;
    head.add(B(color, [Math.cos(a) * 6.5, 0, Math.sin(a) * 6.5], [5.5, 3.2, 5.5]));
  }
  head.add(B('#fff0a8', [0, 1.8, 0], 3.6));
  flower.add(part(cyl(), '#4f9a4c', [0, 6, 0], [1.3, 12, 1.3]), B('#68b35e', [-5, 4, 0], [6, 1.8, 3], [0, 0, .5]), B('#7cc26a', [5, 5, 2], [6, 1.8, 3], [0, .6, -.5]), head);
  flower.userData.head = head;
  return flower;
}

export function buildBolt() {
  const bolt = geo('bolt', () => {
    const shape = new THREE.Shape();
    [[0, 14], [-8, -1], [-2, -1], [-5, -14], [8, 2], [2, 2], [6, 14]].forEach(([x, y], i) => shape[i ? 'lineTo' : 'moveTo'](x * 1.7, y * 1.7));
    return new THREE.ExtrudeGeometry(shape, { depth: 4, bevelEnabled: false }).rotateX(-Math.PI / 2).rotateY(-Math.PI / 2);
  });
  const group = new Group(), glow = new Mesh(bolt, new THREE.MeshBasicMaterial({ color: '#78aaff', transparent: true, opacity: .35, depthWrite: false }));
  glow.scale.setScalar(1.6);
  group.add(new Mesh(bolt, new THREE.MeshBasicMaterial({ color: '#e6f1ff' })), glow);
  return group;
}

export const heightAt = (x, z) => 5 * Math.sin(x * .011 + 1) * Math.cos(z * .014);

export function buildMap(w, h) {
  const map = new Group(), random = seeded(11);
  const ground = new THREE.PlaneGeometry(w, h, 44, 28).rotateX(-Math.PI / 2).translate(w / 2, 0, h / 2);
  const p = ground.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, heightAt(p.getX(i), p.getZ(i)));
  knit.repeat.set(w / 96, h / 96);
  const top = new Mesh(ground, new THREE.MeshStandardMaterial({ color: '#7cc470', map: knit, flatShading: true, roughness: 1 }));
  top.receiveShadow = true;
  const outer = new Mesh(new THREE.PlaneGeometry(w + 4000, h + 4000).rotateX(-Math.PI / 2).translate(w / 2, -6, h / 2), new THREE.MeshStandardMaterial({ color: '#2a5b3c', flatShading: true, roughness: 1 }));
  map.add(top, outer);

  // Striped rope of yarn around the edge, because the snails stop there.
  for (const [along, fixed] of [['x', 0], ['x', h], ['z', 0], ['z', w]]) {
    const length = along === 'x' ? w : h, count = Math.round(length / 88), size = length / count;
    for (let i = 0; i < count; i++) {
      const t = (i + .5) * size;
      map.add(part(cyl(), i % 2 ? '#e76f51' : '#f4d58d', along === 'x' ? [t, 5, fixed] : [fixed, 5, t], [9, size + .5, 9], along === 'x' ? [0, 0, Math.PI / 2] : [Math.PI / 2, 0, 0]));
    }
  }
  for (const [x, z] of [[0, 0], [w, 0], [0, h], [w, h]]) map.add(B('#e76f51', [x, 5, z], 12));

  // Yarn-ball hills outside, and small tufts inside.
  const hills = ['#3f8a52', '#4a9a5c', '#357848'];
  for (let i = 0; i < 40; i++) {
    const size = 40 + random() * 50, gap = 50 + random() * 160 + size / 2, u = random();
    const [x, z] = [[u * w, -gap], [u * w, h + gap], [-gap, u * h], [w + gap, u * h]][i % 4];
    map.add(B(hills[i % 3], [x, size * .25, z], [size, size * .7, size]));
  }
  for (let i = 0; i < 36; i++) {
    const x = 40 + random() * (w - 80), z = 40 + random() * (h - 80), s = 5 + random() * 7;
    const tuft = B(['#69b05f', '#8ccb74', '#5ba15a'][i % 3], [x, heightAt(x, z) + s * .2, z], [s, s * .6, s]);
    tuft.castShadow = false;
    map.add(tuft);
  }
  return map;
}
