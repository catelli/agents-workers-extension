/**
 * Personagem Minecraft: cubos com pivôs para animação de marcha vs parado.
 */
import * as THREE from "../../vendor/three.module.min.js";

function hashStr(s) {
  let h = 2166136261;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function colorFromId(id) {
  const h = hashStr(id);
  return new THREE.Color().setHSL((h % 360) / 360, 0.52, 0.52).getHex();
}

function mcMat(hex, opts = {}) {
  return new THREE.MeshStandardMaterial({
    color: hex,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: true,
    ...opts,
  });
}

function darkenHex(hex, mul = 0.55) {
  const c = new THREE.Color(hex);
  c.r *= mul;
  c.g *= mul;
  c.b *= mul;
  return c.getHex();
}

const HIP_Y = 0.34;
const SHOULDER_Y = 0.72;

/**
 * @param {number} shirtHex
 * @returns {{ root: THREE.Group; rig: {
 *   legL: THREE.Group; legR: THREE.Group; armL: THREE.Group; armR: THREE.Group;
 *   torso: THREE.Mesh; applyPose: (mode: 'walk'|'idleDesk'|'idleStand', phase: number, t: number) => void;
 * }}}
 */
export function createBlockAvatar(shirtHex) {
  const root = new THREE.Group();
  const skin = 0xd4a574;
  const pants = darkenHex(shirtHex, 0.45);
  const shoes = 0x3d2c1e;
  const shirt = shirtHex;

  function legPivot(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.1, HIP_Y, 0);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.14), mcMat(pants));
    leg.position.set(0, -0.17, 0);
    pivot.add(leg);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.08, 0.16), mcMat(shoes));
    shoe.position.set(0, -0.34, 0.02);
    pivot.add(shoe);
    root.add(pivot);
    return pivot;
  }

  function armPivot(side) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.28, SHOULDER_Y, 0);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.4, 0.12), mcMat(shirt));
    arm.position.set(0, -0.2, 0);
    pivot.add(arm);
    root.add(pivot);
    return pivot;
  }

  const legL = legPivot(-1);
  const legR = legPivot(1);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.44, 0.22), mcMat(shirt));
  torso.position.set(0, 0.56, 0);
  root.add(torso);

  const armL = armPivot(-1);
  const armR = armPivot(1);

  const headY = 0.34 + 0.44 + 0.18;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.36), mcMat(skin));
  head.position.set(0, headY, 0);
  root.add(head);

  const hair = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.12, 0.38), mcMat(darkenHex(shirtHex, 0.75)));
  hair.position.set(0, headY + 0.24, 0);
  root.add(hair);

  /**
   * @param {'walk'|'idleDesk'} mode
   * @param {number} phase — fase da marcha (rad); em idle ignorado exceto respiração
   * @param {number} t — tempo (s) para idle subtil
   */
  function applyPose(mode, phase, t) {
    if (mode === "walk") {
      const s = Math.sin(phase);
      const c = Math.cos(phase);
      legL.rotation.x = s * 0.62;
      legR.rotation.x = -s * 0.62;
      armL.rotation.x = -s * 0.48;
      armR.rotation.x = s * 0.48;
      torso.rotation.x = 0;
      torso.rotation.z = c * 0.03;
      root.position.y = Math.abs(s) * 0.035;
    } else if (mode === "idleStand") {
      /* Parado em pé (ex.: hover no 3D — não está à mesa) */
      legL.rotation.set(0, 0, 0);
      legR.rotation.set(0, 0, 0);
      armL.rotation.set(0, 0, 0);
      armR.rotation.set(0, 0, 0);
      torso.rotation.x = 0;
      torso.rotation.z = Math.sin(t * 2.2) * 0.02;
      root.position.y = Math.sin(t * 3) * 0.006;
    } else {
      /* idleDesk — sem marcha; repõe altura (walk usa root.position.y a saltar) */
      legL.rotation.set(0, 0, 0);
      legR.rotation.set(0, 0, 0);
      armL.rotation.x = 0.22 + Math.sin(t * 1.2) * 0.02;
      armR.rotation.x = 0.22 + Math.sin(t * 1.2 + 0.5) * 0.02;
      torso.rotation.x = -0.04;
      torso.rotation.z = 0;
      root.position.y = 0;
    }
  }

  return {
    root,
    rig: {
      legL,
      legR,
      armL,
      armR,
      torso,
      applyPose,
    },
  };
}
