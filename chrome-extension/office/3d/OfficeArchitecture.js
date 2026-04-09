/**
 * Arquitetura estática do escritório: planta, paredes, janelas, teto, plantas.
 * Não entra em interactMeshes (só decoração).
 */
import * as THREE from "../../vendor/three.module.min.js";

const FLOOR_W = 40;
const FLOOR_D = 28;
const WALL_H = 4;

/**
 * @param {THREE.Scene} scene
 */
export function buildOfficeShell(scene) {
  const plaster = new THREE.MeshStandardMaterial({
    color: 0xe8e4dc,
    roughness: 0.88,
    metalness: 0.04,
  });
  const plasterDark = new THREE.MeshStandardMaterial({
    color: 0xd1cdc4,
    roughness: 0.9,
    metalness: 0.02,
  });
  const floorMain = new THREE.MeshStandardMaterial({
    color: 0x3f4f63,
    roughness: 0.78,
    metalness: 0.06,
  });
  const floorAccent = new THREE.MeshStandardMaterial({
    color: 0x4a5f72,
    roughness: 0.85,
    metalness: 0.03,
  });

  // --- Pavimento principal (laminado / carpete técnico) ---
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(FLOOR_W, FLOOR_D), floorMain);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  // Tapete / zona de circulação central
  const runner = new THREE.Mesh(new THREE.PlaneGeometry(6, 20), floorAccent);
  runner.rotation.x = -Math.PI / 2;
  runner.position.set(0, 0.003, 1.5);
  runner.receiveShadow = true;
  scene.add(runner);

  // Rodapés (sugestão de acabamento junto às paredes)
  const baseH = 0.12;
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x5c5348, roughness: 0.75 });
  function baseboard(x, z, rotY, len) {
    const b = new THREE.Mesh(new THREE.BoxGeometry(len, baseH, 0.08), baseMat);
    b.position.set(x, baseH / 2, z);
    b.rotation.y = rotY;
    b.castShadow = true;
    b.receiveShadow = true;
    scene.add(b);
  }
  baseboard(0, -13.96, 0, FLOOR_W - 0.5);
  baseboard(-19.96, 0, Math.PI / 2, FLOOR_D - 0.5);
  baseboard(19.96, 0, Math.PI / 2, FLOOR_D - 0.5);

  // --- Parede de fundo: fachada escura + pilares + vitrines ---
  const backZ = -14;
  const wallT = 0.28;

  const exterior = new THREE.Mesh(
    new THREE.PlaneGeometry(FLOOR_W + 1, WALL_H + 0.4),
    new THREE.MeshBasicMaterial({ color: 0x121a22 }),
  );
  exterior.position.set(0, WALL_H / 2, -14.38);
  scene.add(exterior);

  const windowGlass = new THREE.MeshStandardMaterial({
    color: 0xc5e0f5,
    emissive: 0x8ec8f0,
    emissiveIntensity: 0.42,
    roughness: 0.12,
    metalness: 0.4,
    transparent: true,
    opacity: 0.9,
  });
  const windowFrame = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    roughness: 0.55,
    metalness: 0.25,
  });

  const pillarXs = [-17.2, -5.6, 5.6, 17.2];
  for (const px of pillarXs) {
    const pil = new THREE.Mesh(new THREE.BoxGeometry(1.35, WALL_H, wallT), plaster);
    pil.position.set(px, WALL_H / 2, backZ);
    pil.castShadow = true;
    pil.receiveShadow = true;
    scene.add(pil);
  }

  const lintel = new THREE.Mesh(new THREE.BoxGeometry(FLOOR_W, 0.38, wallT), plasterDark);
  lintel.position.set(0, 3.28, backZ);
  lintel.castShadow = true;
  scene.add(lintel);
  const sill = new THREE.Mesh(new THREE.BoxGeometry(FLOOR_W, 0.28, wallT), plasterDark);
  sill.position.set(0, 0.82, backZ);
  sill.castShadow = true;
  scene.add(sill);

  const winW = 5.1;
  const winH = 2.35;
  for (const wx of [-11.4, 0, 11.4]) {
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(winW - 0.15, winH - 0.15), windowGlass);
    glass.position.set(wx, 2.08, backZ + wallT / 2 + 0.03);
    scene.add(glass);
    const fL = new THREE.Mesh(new THREE.BoxGeometry(0.1, winH, 0.06), windowFrame);
    fL.position.set(wx - winW / 2 + 0.05, 2.08, backZ + wallT / 2 + 0.04);
    scene.add(fL);
    const fR = fL.clone();
    fR.position.x = wx + winW / 2 - 0.05;
    scene.add(fR);
  }

  // Paredes laterais
  const sideGeo = new THREE.BoxGeometry(wallT, WALL_H, FLOOR_D);
  const leftWall = new THREE.Mesh(sideGeo, plaster);
  leftWall.position.set(-FLOOR_W / 2, WALL_H / 2, 0);
  leftWall.castShadow = true;
  leftWall.receiveShadow = true;
  scene.add(leftWall);
  const rightWall = leftWall.clone();
  rightWall.position.set(FLOOR_W / 2, WALL_H / 2, 0);
  scene.add(rightWall);

  // Frente: duas alas (entrada ao centro)
  const frontZ = FLOOR_D / 2;
  const gap = 8;
  const wingW = (FLOOR_W - gap) / 2;
  const wing = new THREE.Mesh(new THREE.BoxGeometry(wingW, WALL_H, wallT), plaster);
  wing.position.set(-(gap / 2 + wingW / 2), WALL_H / 2, frontZ);
  wing.castShadow = true;
  wing.receiveShadow = true;
  scene.add(wing);
  const wingR = wing.clone();
  wingR.position.set(gap / 2 + wingW / 2, WALL_H / 2, frontZ);
  scene.add(wingR);


  // --- Pilares estruturais (open space) ---
  const pillarMat = new THREE.MeshStandardMaterial({ color: 0xc9c4bc, roughness: 0.75, metalness: 0.05 });
  function pillar(px, pz) {
    const p = new THREE.Mesh(new THREE.BoxGeometry(0.45, WALL_H - 0.1, 0.45), pillarMat);
    p.position.set(px, (WALL_H - 0.1) / 2, pz);
    p.castShadow = true;
    p.receiveShadow = true;
    scene.add(p);
  }/* 
  pillar(-5.5, 2);
  pillar(5.5, 2);
  pillar(-5.5, 8);
  pillar(5.5, 8); */

  scene.fog = new THREE.Fog(0xdce6f0, 32, 62);
}

/**
 * Marcadores de zona no chão (CEO / reunião / open) — finos, sobre o pavimento.
 */
export function addZoneDecals(scene) {
  const ceoZone = new THREE.Mesh(
    new THREE.PlaneGeometry(8, 8),
    new THREE.MeshStandardMaterial({
      color: 0x4f46e5,
      transparent: true,
      opacity: 0.18,
      roughness: 1,
      depthWrite: false,
    }),
  );
  ceoZone.rotation.x = -Math.PI / 2;
  ceoZone.position.set(-10, 0.008, -6);
  scene.add(ceoZone);

  const meetZone = new THREE.Mesh(
    new THREE.PlaneGeometry(10, 8),
    new THREE.MeshStandardMaterial({
      color: 0x0d9488,
      transparent: true,
      opacity: 0.16,
      roughness: 1,
      depthWrite: false,
    }),
  );
  meetZone.rotation.x = -Math.PI / 2;
  meetZone.position.set(8, 0.008, -6);
  scene.add(meetZone);

  const openZone = new THREE.Mesh(
    new THREE.PlaneGeometry(22, 14),
    new THREE.MeshStandardMaterial({
      color: 0x334155,
      transparent: true,
      opacity: 0.22,
      roughness: 1,
      depthWrite: false,
    }),
  );
  openZone.rotation.x = -Math.PI / 2;
  openZone.position.set(0, 0.008, 6);
  scene.add(openZone);
}
