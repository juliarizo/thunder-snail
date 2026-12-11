import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
import { buildSnail, setShell, buildFlower, buildBolt, buildMap } from './assets.js';

export function createWoolRenderer() {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  const scene = new THREE.Scene();
  const key = new THREE.DirectionalLight('#fff1d2', 2.1);
  key.position.set(-80, 120, -60);
  scene.add(key, new THREE.HemisphereLight('#fff7e2', '#515644', 1.8));
  const flowers = new Map();
  let bolt;

  function capture(model, width, height, scale, centerX = 0, centerZ = 0, tilt = 0) {
    const camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, .1, 1000);
    camera.up.set(0, 0, -1);
    camera.position.set(centerX, 300, centerZ + tilt);
    camera.lookAt(centerX, 0, centerZ);
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = height * scale;
    renderer.setSize(canvas.width, canvas.height, false);
    scene.add(model);
    renderer.render(scene, camera);
    canvas.getContext('2d').drawImage(renderer.domElement, 0, 0);
    scene.remove(model);
    return canvas;
  }

  return {
    snail(color, shape) {
      const model = buildSnail();
      setShell(model, color, shape);
      return capture(model, 84, 84, 3, 0, 0, 75);
    },
    flower(id) {
      const variant = id % 4;
      if (!flowers.has(variant)) flowers.set(variant, capture(buildFlower(variant), 34, 34, 2, 0, 0, 65));
      return flowers.get(variant);
    },
    bolt() {
      return bolt ??= capture(buildBolt(), 64, 64, 2);
    },
    ground(width, height) {
      const model = buildMap(width, height);
      const canvas = capture(model, width, height, 1, width / 2, height / 2);
      for (const mesh of model.children.slice(0, 2)) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      return canvas;
    },
  };
}
