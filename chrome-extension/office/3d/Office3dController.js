/**
 * Cena 3D do escritório: mesas, avatares, animação marcha / parado no posto.
 */
import * as THREE from "../../vendor/three.module.min.js";
import { OrbitControls } from "../../vendor/OrbitControls.js";
import { GLTFLoader } from "../../vendor/GLTFLoader.js";
import { createBlockAvatar, colorFromId } from "./BlockAvatar.js";
import { addZoneDecals, buildOfficeShell } from "./OfficeArchitecture.js";

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Limites do vagueio (devem bater com clampWanderXZ) */
const WANDER_X_MIN = -11.5;
const WANDER_X_MAX = 11.5;
const WANDER_Z_MIN = 0.8;
const WANDER_Z_MAX = 12.5;

/** Pilares do open space — OfficeArchitecture.js pillar(px,pz) com caixa ~0.45 */
const OB_PILLARS = [
  { x: -5.5, z: 2, r: 0.44 },
  { x: 5.5, z: 2, r: 0.44 },
  { x: -5.5, z: 8, r: 0.44 },
  { x: 5.5, z: 8, r: 0.44 },
];
/** Plantas — createPottedPlant(px,pz), vaso ~0.28 raio */
const OB_PLANTS = [
  [-18, -10],
  [18, -10],
  [-18, 10],
  [18, 10],
  [-12, 0],
  [12, 0],
  [-8, 11],
  [8, 11],
].map(([x, z]) => ({ x, z, r: 0.58 }));

/** Mesas: preenchido em updateAgents (centro xz + raio de colisão) */
let deskObstacleCircles = [];

const STATIC_OBSTACLES = () => OB_PLANTS;

/** Atribuição de agentes a salas: agentId → "__ceo__" | "__meeting__" */
const agentRoomAssignments = new Map();

/**
 * Posições de reunião por sala.
 * Duas linhas de 3 por sala; fora dos limites do vagueio mas dentro das zonas coloridas.
 */
const ROOM_GATHER_SLOTS = {
  __ceo__: [
    { x: -8.5, z: -3.5 }, { x: -10, z: -3.5 }, { x: -11.5, z: -3.5 },
    { x: -8.5, z: -2 },   { x: -10, z: -2 },   { x: -11.5, z: -2 },
    { x: -8,   z: -4.8 }, { x: -10, z: -4.5 }, { x: -12,   z: -4.8 },
  ],
  __meeting__: [
    { x: 6.5, z: -3.5 }, { x: 8, z: -3.5 }, { x: 9.5, z: -3.5 },
    { x: 6.5, z: -2 },   { x: 8, z: -2 },   { x: 9.5, z: -2 },
    { x: 6,   z: -4.8 }, { x: 8, z: -4.5 }, { x: 10,  z: -4.8 },
  ],
};

/**
 * Devolve a posição de reunião para o agente, baseado em quantos estão na mesma sala.
 * @param {string} agentId
 * @param {string} roomId
 */
function getRoomSlotForAgent(agentId, roomId) {
  const slots = ROOM_GATHER_SLOTS[roomId];
  if (!slots) return null;
  const occupants = [...agentRoomAssignments.entries()]
    .filter(([, r]) => r === roomId)
    .map(([id]) => id)
    .sort();
  const idx = occupants.indexOf(agentId);
  return slots[Math.max(0, idx) % slots.length];
}

/** Raio aproximado do tampo da mesa (makeDesk) + margem */
const DESK_COLLISION_R = 0.92;
/** Distância mínima entre centros de dois agentes a vaguear */
const MIN_AGENT_SEP = 0.62;

function wanderPosition(id, t, seed) {
  const h = (hashStr(id) + seed) * 0.001;
  const x = Math.sin(t * 0.42 + h) * 8.5 + Math.cos(t * 0.27 + h * 2) * 3.5;
  const z = Math.cos(t * 0.36 + h * 1.7) * 5 + 6.5;
  return new THREE.Vector3(
    THREE.MathUtils.clamp(x, WANDER_X_MIN, WANDER_X_MAX),
    0,
    THREE.MathUtils.clamp(z, WANDER_Z_MIN, WANDER_Z_MAX),
  );
}

function clampWanderXZ(p) {
  p.x = THREE.MathUtils.clamp(p.x, WANDER_X_MIN, WANDER_X_MAX);
  p.z = THREE.MathUtils.clamp(p.z, WANDER_Z_MIN, WANDER_Z_MAX);
}

/** Empurra o ponto p para fora do disco (x,z) se estiver dentro. */
function pushOutCircleXZ(p, cx, cz, R) {
  const dx = p.x - cx;
  const dz = p.z - cz;
  const d2 = dx * dx + dz * dz;
  const R2 = R * R;
  if (d2 >= R2) return;
  const d = Math.sqrt(d2) || 1e-6;
  const s = (R + 0.07) / d;
  p.x = cx + dx * s;
  p.z = cz + dz * s;
}

function separatePairXZ(a, b, minDist) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const d2 = dx * dx + dz * dz;
  const md = minDist * minDist;
  if (d2 >= md || d2 < 1e-10) return;
  const d = Math.sqrt(d2);
  const overlap = (minDist - d) * 0.5;
  const nx = dx / d;
  const nz = dz / d;
  a.x -= nx * overlap;
  a.z -= nz * overlap;
  b.x += nx * overlap;
  b.z += nz * overlap;
}

function combinedObstacles() {
  return STATIC_OBSTACLES().concat(deskObstacleCircles);
}

/** Quão depressa o tempo de vagueio avança (menor que 1 = percurso mais devagar) */
const WANDER_SPEED = 0.4;
/** Velocidade da animação de marcha (passos) — baixar junto com WANDER_SPEED */
const WALK_PHASE_SPEED = 4;
/** Marcha até à cadeira quando «Sentar nas mesas» está activo */
const WALK_TO_DESK_SPEED = 1.45;
/** Alvo de marcha até waypoint (sentar / sair da mesa) */
const ARRIVE_WAYPOINT_EPS = 0.08;
/**
 * Quando a distância à cadeira é ≤ isto, faz-se snap e passa a idle à mesa — corta a marcha
 * (evita oscilar entre walk/idle na fronteira).
 */
const DESK_SNAP_RADIUS = 0.54;
/** Distância a caminhar para «sair» da frente da mesa ao levantar (desde a cadeira) */
const LEAVE_DESK_STRIDE = 2.15;
/** Antecipação para a direcção da rotação (em unidades de wanderT) */
const WANDER_LOOKAHEAD = 0.035;
/** Pausa no vagueio: tempo parado (idle) — segundos, por agente */
const WANDER_PAUSE_MIN_S = 1.6;
const WANDER_PAUSE_SPREAD_S = 6.2;
/** Intervalo entre pausas — segundos (varia por agente / ciclo) */
const WANDER_GAP_MIN_S = 8;
const WANDER_GAP_SPREAD_S = 24;

/**
 * Duração da próxima pausa em pé (pseudo-aleatório estável por id).
 */
function wanderPauseDurationSec(id) {
  const h = hashStr(`${id}\u0007pause`) % 10000;
  return WANDER_PAUSE_MIN_S + (h / 10000) * WANDER_PAUSE_SPREAD_S;
}

/**
 * Tempo a vaguear até à próxima pausa.
 */
function wanderGapUntilNextPauseSec(id, cycle) {
  const h = hashStr(`${id}\u0007gap\u0007${cycle}`) % 10000;
  return WANDER_GAP_MIN_S + (h / 10000) * WANDER_GAP_SPREAD_S;
}

let scene;
let camera;
let renderer;
let controls;
let raycaster;
let pointer;
/** Agente sob o ponteiro (apenas meshes do boneco, não a mesa) */
let hoveredAvatarId = null;
/** @type {THREE.Object3D[]} — raízes dos avatares para raycast de hover */
let avatarHoverRoots = [];
/** @type {THREE.Object3D[]} */
let interactMeshes = [];
/** @type {{
 *   id: string;
 *   working: boolean;
 *   deskPos: THREE.Vector3;
 *   seatOffset: THREE.Vector3;
 *   wanderSeed: number;
 *   group: THREE.Group;
 *   rig: { applyPose: (mode: string, phase: number, t: number) => void };
 *   walkPhase: number;
 *   freezePos: THREE.Vector3 | null;
 *   _glowOn: boolean;
 *   name: string;
 *   role: string;
 *   labelEl: HTMLElement | null;
 *   wanderT: number;
 *   commuteXZ: { x: number; z: number } | null;
 *   wanderPauseRemaining: number;
 *   wanderGapCycle: number;
 *   wanderNextPauseAt: number;
 * }[]} */
let avatarEntries = [];
/** Chave estável do layout (ids/zonas) — só reconstrói a cena 3D quando muda; evita reset a cada GET/poll */
let lastAgentsLayoutKey = "";
let onDeskClick = () => {};
/** UI: todos os workers devem ir à mesa e sentar (marcha animada) */
let globalAllSeated = false;
let prevGlobalAllSeated = false;

function computeAgentsLayoutKey(agents) {
  return agents.map((a) => `${a.id}\u0001${a.zone}\u0001${a.kind ?? ""}`).join("\u0002");
}

/** @type {HTMLElement | null} */
let labelsOverlay = null;
const _labelScratch = new THREE.Vector3();
/** Altura acima dos pés onde fica o cartão (cabeça / ligeiramente acima) */
const LABEL_HEAD_Y = 1.26;

const GLOW_COLOR = 0x22d3ee;

function setAvatarGlow(root, enabled) {
  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m.isMeshStandardMaterial) continue;
      if (!m.userData._awGlowOrig) {
        m.userData._awGlowOrig = {
          emissive: m.emissive.clone(),
          emissiveIntensity: m.emissiveIntensity,
        };
      }
      const orig = m.userData._awGlowOrig;
      if (enabled) {
        m.emissive.setHex(GLOW_COLOR);
        m.emissiveIntensity = Math.max(orig.emissiveIntensity, 0.08) + 0.38;
      } else {
        m.emissive.copy(orig.emissive);
        m.emissiveIntensity = orig.emissiveIntensity;
      }
    }
  });
}

// ─── GLB models ──────────────────────────────────────────────────────────────

/**
 * Carrega e normaliza um modelo GLB genérico.
 * @param {string} file — nome do ficheiro em models/ (ex: "desk.glb")
 * @param {number} targetWidth — largura máxima desejada em unidades Three.js
 * @param {number} yOffset — offset adicional no eixo Y após colocar a base no chão
 */
function _loadGlbPrototype(file, targetWidth, yOffset = 0) {
  return new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    loader.load(
      chrome.runtime.getURL(`models/${file}`),
      (gltf) => {
        const root = gltf.scene;

        // Normalizar escala pela largura X
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        box.getSize(size);
        const scaleFactor = targetWidth / Math.max(size.x, 0.01);
        root.scale.setScalar(scaleFactor);

        // Centrar X/Z; base em y=0 + yOffset
        box.setFromObject(root);
        root.position.x -= (box.min.x + box.max.x) / 2;
        root.position.z -= (box.min.z + box.max.z) / 2;
        root.position.y = -box.min.y + yOffset;

        root.traverse((o) => {
          if (!o.isMesh) return;
          o.castShadow = true;
          o.receiveShadow = true;
          // Clarear materiais PBR dos modelos GLB gerados por IA
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            if (!m) continue;
            if (m.color) m.color.multiplyScalar(1.35);
            if (typeof m.roughness === "number") m.roughness = Math.min(m.roughness * 0.75, 1);
            m.needsUpdate = true;
          }
        });

        root.userData.isDesk = true;
        resolve(root);
      },
      undefined,
      reject,
    );
  });
}

// ── Mesa individual (open-space / CEO) ───────────────────────────────────────
let _deskGlbPrototype = null;
let _deskGlbLoading = null;

function loadDeskPrototype() {
  if (_deskGlbPrototype) return Promise.resolve(_deskGlbPrototype);
  if (_deskGlbLoading) return _deskGlbLoading;
  _deskGlbLoading = _loadGlbPrototype("desk.glb", 1.4, 0).then((root) => {
    _deskGlbPrototype = root;
    _deskGlbLoading = null;
    return root;
  }).catch((err) => { _deskGlbLoading = null; throw err; });
  return _deskGlbLoading;
}

// ── Mesa longa da sala de reunião ─────────────────────────────────────────────
let _meetingTablePrototype = null;
let _meetingTableLoading = null;

function loadMeetingTablePrototype() {
  if (_meetingTablePrototype) return Promise.resolve(_meetingTablePrototype);
  if (_meetingTableLoading) return _meetingTableLoading;
  _meetingTableLoading = _loadGlbPrototype("meeting-table.glb", 2.3, 0).then((root) => {
    _meetingTablePrototype = root;
    _meetingTableLoading = null;
    return root;
  }).catch((err) => { _meetingTableLoading = null; throw err; });
  return _meetingTableLoading;
}

// ── Planta decorativa ─────────────────────────────────────────────────────────
let _plantPrototype = null;
let _plantLoading = null;

function loadPlantPrototype() {
  if (_plantPrototype) return Promise.resolve(_plantPrototype);
  if (_plantLoading) return _plantLoading;
  _plantLoading = _loadGlbPrototype("plant.glb", 0.7, 0).then((root) => {
    _plantPrototype = root;
    _plantLoading = null;
    return root;
  }).catch((err) => { _plantLoading = null; throw err; });
  return _plantLoading;
}

/**
 * Carrega o GLB da planta e coloca instâncias em todas as posições OB_PLANTS.
 * @param {THREE.Scene} sc
 */
async function spawnPlants(sc) {
  const proto = await loadPlantPrototype();
  for (const { x, z } of OB_PLANTS) {
    const p = proto.clone(true);
    p.position.set(x, p.position.y, z);
    p.rotation.y = ((Math.abs(x) * 7 + Math.abs(z) * 13) % 628) / 100;
    sc.add(p);
  }
}

/**
 * Clona o protótipo correcto para uma nova instância.
 * @param {"desk"|"meeting"} kind
 */
function makeDesk(kind = "desk") {
  const proto = kind === "meeting" ? _meetingTablePrototype : _deskGlbPrototype;
  if (!proto) {
    const g = new THREE.Group();
    g.userData.isDesk = true;
    return g;
  }
  const clone = proto.clone(true);
  clone.userData.isDesk = true;
  return clone;
}

function isRoomAgent(a) {
  return a.kind === "room" || a.id === "__ceo__" || a.id === "__meeting__";
}

function addInteractRoot(root, agentId) {
  root.userData.agentId = agentId;
  interactMeshes.push(root);
}

function collectMeshesForRaycast(root) {
  root.traverse((o) => {
    if (o.isMesh) {
      o.userData.agentId = root.userData.agentId;
    }
  });
}

/**
 * Ajusta wanderT para o ponto do trajecto de vagueio mais próximo da posição actual
 * (evita salto quando se entra no vagueio após uma marcha).
 */
function syncWanderTNearPosition(e) {
  const px = e.group.position.x;
  const pz = e.group.position.z;
  let bestT = e.wanderT;
  let bestD = Infinity;
  for (let cand = e.wanderT - 18; cand < e.wanderT + 42; cand += 0.1) {
    const p = wanderPosition(e.id, cand, e.wanderSeed);
    const d = (p.x - px) * (p.x - px) + (p.z - pz) * (p.z - pz);
    if (d < bestD) {
      bestD = d;
      bestT = cand;
    }
  }
  e.wanderT = bestT;
}

function stepAvatars() {
  const t = performance.now() * 0.001;
  const dt = 1 / 60;
  /** @type {{ e: (typeof avatarEntries)[0]; p: THREE.Vector3 }[]} */
  const wanderers = [];

  const justReleasedSitAll = prevGlobalAllSeated && !globalAllSeated;
  if (justReleasedSitAll) {
    for (const e of avatarEntries) {
      if (e.working) continue;
      const seat = new THREE.Vector3().copy(e.deskPos).add(e.seatOffset);
      const px = e.group.position.x;
      const pz = e.group.position.z;
      const dSeat = Math.hypot(px - seat.x, pz - seat.z);
      let tx;
      let tz;
      if (dSeat < 0.2) {
        /* Sai da cadeira em direcção ao open space (continuação do vector mesa → lugar) */
        const away = new THREE.Vector3(seat.x - e.deskPos.x, 0, seat.z - e.deskPos.z);
        if (away.lengthSq() < 1e-5) away.set(0, 0, 1);
        away.normalize();
        tx = THREE.MathUtils.clamp(px + away.x * LEAVE_DESK_STRIDE, WANDER_X_MIN, WANDER_X_MAX);
        tz = THREE.MathUtils.clamp(pz + away.z * LEAVE_DESK_STRIDE, WANDER_Z_MIN, WANDER_Z_MAX);
      } else {
        /* A meio do percurso para a mesa: primeiro passo = amostra actual do vagueio */
        const w = wanderPosition(e.id, e.wanderT, e.wanderSeed);
        tx = THREE.MathUtils.clamp(w.x, WANDER_X_MIN, WANDER_X_MAX);
        tz = THREE.MathUtils.clamp(w.z, WANDER_Z_MIN, WANDER_Z_MAX);
      }
      e.commuteXZ = { x: tx, z: tz };
      /* Repor fase da marcha ao levantar — a animação de andar volta a partir daqui */
      e.walkPhase = 0;
    }
  }
  prevGlobalAllSeated = globalAllSeated;

  for (const e of avatarEntries) {
    const hover = hoveredAvatarId === e.id;
    if (hover !== e._glowOn) {
      setAvatarGlow(e.group, hover);
      e._glowOn = hover;
    }

    if (globalAllSeated) {
      e.freezePos = null;
      e.commuteXZ = null;
      const seat = new THREE.Vector3().copy(e.deskPos).add(e.seatOffset);
      const dx = seat.x - e.group.position.x;
      const dz = seat.z - e.group.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > DESK_SNAP_RADIUS) {
        const step = Math.min(WALK_TO_DESK_SPEED * dt, dist);
        const nx = dx / dist;
        const nz = dz / dist;
        e.group.position.x += nx * step;
        e.group.position.z += nz * step;
        e.group.position.y = 0;
        e.group.rotation.y = Math.atan2(dx, dz);
        e.walkPhase += dt * WALK_PHASE_SPEED;
        e.rig.applyPose("walk", e.walkPhase, t);
        for (const o of combinedObstacles()) {
          pushOutCircleXZ(e.group.position, o.x, o.z, o.r);
        }
        clampWanderXZ(e.group.position);
      } else {
        e.group.position.copy(seat);
        e.group.position.y = 0;
        e.group.rotation.y = Math.PI;
        e.walkPhase = 0;
        /* Sentados: corta marcha — só pose à mesa, todos os frames */
        e.rig.applyPose("idleDesk", 0, t);
      }
      continue;
    }

    if (e.working) {
      e.freezePos = null;
      e.commuteXZ = null;
      e.group.position.copy(e.deskPos).add(e.seatOffset);
      e.group.position.y = 0;
      e.group.rotation.y = Math.PI;
      e.walkPhase = 0;
      e.rig.applyPose("idleDesk", 0, t);
    } else if (agentRoomAssignments.has(e.id)) {
      /* Agente atribuído a uma sala: caminha até ao slot de reunião e fica em pé */
      e.freezePos = null;
      e.commuteXZ = null;
      const roomId = agentRoomAssignments.get(e.id);
      const slot = getRoomSlotForAgent(e.id, roomId);
      if (slot) {
        const dx = slot.x - e.group.position.x;
        const dz = slot.z - e.group.position.z;
        const dist = Math.hypot(dx, dz);
        if (dist > ARRIVE_WAYPOINT_EPS + 0.05) {
          const step = Math.min(WALK_TO_DESK_SPEED * dt, dist);
          e.group.position.x += (dx / dist) * step;
          e.group.position.z += (dz / dist) * step;
          e.group.position.y = 0;
          e.group.rotation.y = Math.atan2(dx, dz);
          e.walkPhase += dt * WALK_PHASE_SPEED;
          e.rig.applyPose("walk", e.walkPhase, t);
          for (const o of STATIC_OBSTACLES()) {
            pushOutCircleXZ(e.group.position, o.x, o.z, o.r);
          }
        } else {
          e.group.position.x = slot.x;
          e.group.position.z = slot.z;
          e.group.position.y = 0;
          const deskX = roomId === "__meeting__" ? 8 : -10;
          e.group.rotation.y = Math.atan2(deskX - slot.x, -6 - slot.z);
          e.walkPhase = 0;
          e.rig.applyPose("idleStand", 0, t);
        }
      }
    } else if (e.commuteXZ) {
      e.freezePos = null;
      const cx = e.commuteXZ.x;
      const cz = e.commuteXZ.z;
      const dx = cx - e.group.position.x;
      const dz = cz - e.group.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > ARRIVE_WAYPOINT_EPS) {
        const step = Math.min(WALK_TO_DESK_SPEED * dt, dist);
        const nx = dx / dist;
        const nz = dz / dist;
        e.group.position.x += nx * step;
        e.group.position.z += nz * step;
        e.group.position.y = 0;
        e.group.rotation.y = Math.atan2(dx, dz);
        e.walkPhase += dt * WALK_PHASE_SPEED;
        e.rig.applyPose("walk", e.walkPhase, t);
        for (const o of combinedObstacles()) {
          pushOutCircleXZ(e.group.position, o.x, o.z, o.r);
        }
        clampWanderXZ(e.group.position);
      } else {
        e.commuteXZ = null;
        syncWanderTNearPosition(e);
        e.wanderT += dt * WANDER_SPEED;
        wanderers.push({ e, p: wanderPosition(e.id, e.wanderT, e.wanderSeed) });
      }
    } else if (hover) {
      if (!e.freezePos) {
        e.freezePos = e.group.position.clone();
        e.walkPhase = 0;
      }
      e.group.position.copy(e.freezePos);
      e.rig.applyPose("idleStand", 0, t);
    } else {
      e.freezePos = null;
      /* Pausas no vagueio: ficar parados em pé antes de continuar o percurso */
      if (e.wanderPauseRemaining > 0) {
        e.wanderPauseRemaining -= dt;
        e.rig.applyPose("idleStand", 0, t);
        if (e.wanderPauseRemaining <= 0) {
          e.wanderGapCycle += 1;
          e.wanderNextPauseAt = t + wanderGapUntilNextPauseSec(e.id, e.wanderGapCycle);
        }
        continue;
      }
      if (t >= e.wanderNextPauseAt) {
        e.wanderPauseRemaining = wanderPauseDurationSec(e.id);
        e.rig.applyPose("idleStand", 0, t);
        continue;
      }
      e.wanderT += dt * WANDER_SPEED;
      wanderers.push({ e, p: wanderPosition(e.id, e.wanderT, e.wanderSeed) });
    }
  }

  const obstacles = combinedObstacles();
  for (const w of wanderers) {
    for (const o of obstacles) {
      pushOutCircleXZ(w.p, o.x, o.z, o.r);
    }
    clampWanderXZ(w.p);
  }

  for (let iter = 0; iter < 4; iter++) {
    for (let i = 0; i < wanderers.length; i++) {
      for (let j = i + 1; j < wanderers.length; j++) {
        separatePairXZ(wanderers[i].p, wanderers[j].p, MIN_AGENT_SEP);
      }
    }
    for (const w of wanderers) {
      for (const o of obstacles) {
        pushOutCircleXZ(w.p, o.x, o.z, o.r);
      }
      clampWanderXZ(w.p);
    }
  }

  for (const w of wanderers) {
    const e = w.e;
    const p = w.p;
    const next = wanderPosition(e.id, e.wanderT + WANDER_LOOKAHEAD, e.wanderSeed);
    e.group.position.copy(p);
    e.group.rotation.y = Math.atan2(next.x - p.x, next.z - p.z);
    e.walkPhase += dt * WALK_PHASE_SPEED;
    e.rig.applyPose("walk", e.walkPhase, t);
  }
}

function updateAvatarLabels() {
  if (!labelsOverlay || !camera) return;
  const ow = labelsOverlay.clientWidth;
  const oh = labelsOverlay.clientHeight;
  if (ow <= 0 || oh <= 0) return;

  for (const e of avatarEntries) {
    if (!e.labelEl) continue;
    _labelScratch.set(0, LABEL_HEAD_Y, 0);
    e.group.updateMatrixWorld(true);
    e.group.localToWorld(_labelScratch);
    _labelScratch.project(camera);

    const vis =
      Math.abs(_labelScratch.x) <= 1.02 &&
      Math.abs(_labelScratch.y) <= 1.02 &&
      _labelScratch.z >= -1 &&
      _labelScratch.z <= 1;

    if (!vis) {
      e.labelEl.style.display = "none";
      continue;
    }
    e.labelEl.style.display = "block";
    const x = (_labelScratch.x * 0.5 + 0.5) * ow;
    const y = (-_labelScratch.y * 0.5 + 0.5) * oh;
    e.labelEl.style.left = `${x}px`;
    e.labelEl.style.top = `${y}px`;
  }
}

export function initOffice3d(canvasEl, opts = {}) {
  onDeskClick = typeof opts.onDeskClick === "function" ? opts.onDeskClick : onDeskClick;
  labelsOverlay = document.getElementById("avatar-labels-overlay");

  const w = canvasEl.clientWidth || 800;
  const h = canvasEl.clientHeight || 600;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdce6f0);

  camera = new THREE.PerspectiveCamera(50, w / h, 0.1, 200);
  camera.position.set(12, 10, 14);

  renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true });
  renderer.setSize(w, h);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.8;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  /** Iluminação global: hemisfério + ambiente suave + luz principal + preenchimento */
  const hemi = new THREE.HemisphereLight(0xddeeff, 0x334466, 1.1);
  hemi.position.set(0, 20, 0);
  scene.add(hemi);

  scene.add(new THREE.AmbientLight(0xffffff, 0.55));

  const sun = new THREE.DirectionalLight(0xfff5eb, 1.05);
  sun.position.set(14, 22, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.width = 2048;
  sun.shadow.mapSize.height = 2048;
  sun.shadow.camera.near = 1;
  sun.shadow.camera.far = 80;
  sun.shadow.camera.left = -22;
  sun.shadow.camera.right = 22;
  sun.shadow.camera.top = 22;
  sun.shadow.camera.bottom = -22;
  sun.shadow.bias = -0.0002;
  scene.add(sun);

  const fill = new THREE.DirectionalLight(0xb8d4ff, 0.42);
  fill.position.set(-16, 10, -8);
  scene.add(fill);

  const rim = new THREE.DirectionalLight(0xe0e7ff, 0.28);
  rim.position.set(0, 6, -18);
  scene.add(rim);

  buildOfficeShell(scene);
  addZoneDecals(scene);
  spawnPlants(scene).catch((err) => console.error("[Office3d] Falha ao carregar plant.glb:", err));

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 1.2, 0);

  raycaster = new THREE.Raycaster();
  pointer = new THREE.Vector2();

  function updatePointerFromEvent(ev) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  }

  function raycastHoveredAvatarId() {
    if (!avatarHoverRoots.length) {
      return null;
    }
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(avatarHoverRoots, true);
    if (!hits.length) return null;
    let o = hits[0].object;
    let aid = o.userData.agentId;
    while (!aid && o) {
      aid = o.userData.agentId;
      o = o.parent;
    }
    return aid ?? null;
  }

  function onPointerMove(ev) {
    updatePointerFromEvent(ev);
    hoveredAvatarId = raycastHoveredAvatarId();
  }

  function onPointerLeave() {
    hoveredAvatarId = null;
  }

  function resolveAgentIdFromHitObject(o) {
    let aid = o?.userData?.agentId;
    while (!aid && o) {
      aid = o.userData?.agentId;
      o = o.parent;
    }
    return aid ?? null;
  }

  function onPointerDown(ev) {
    updatePointerFromEvent(ev);
    raycaster.setFromCamera(pointer, camera);
    /* Prioridade: boneco (avatar) antes da mesa — o tampo pode ficar à frente no raio */
    let aid = null;
    let fromAvatar = false;
    if (avatarHoverRoots.length) {
      const ah = raycaster.intersectObjects(avatarHoverRoots, true);
      if (ah.length) {
        aid = resolveAgentIdFromHitObject(ah[0].object);
        fromAvatar = true;
      }
    }
    if (!aid && interactMeshes.length) {
      const hits = raycaster.intersectObjects(interactMeshes, true);
      if (hits.length) aid = resolveAgentIdFromHitObject(hits[0].object);
    }
    hoveredAvatarId = raycastHoveredAvatarId();
    if (aid) onDeskClick(aid, { fromAvatar });
  }
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointerleave", onPointerLeave);

  function onResize() {
    const rw = canvasEl.clientWidth || 800;
    const rh = canvasEl.clientHeight || 600;
    camera.aspect = rw / rh;
    camera.updateProjectionMatrix();
    renderer.setSize(rw, rh);
  }
  window.addEventListener("resize", onResize);

  function tick() {
    requestAnimationFrame(tick);
    stepAvatars();
    controls.update();
    renderer.render(scene, camera);
    updateAvatarLabels();
  }
  tick();

  return {
    dispose: () => {
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      if (labelsOverlay) labelsOverlay.replaceChildren();
      lastAgentsLayoutKey = "";
      globalAllSeated = false;
      prevGlobalAllSeated = false;
      agentRoomAssignments.clear();
      _deskGlbPrototype = null;
      _deskGlbLoading = null;
      _meetingTablePrototype = null;
      _meetingTableLoading = null;
      _plantPrototype = null;
      _plantLoading = null;
    },
  };
}

/** @param {import("../model/types.js").DeskAgent[]} agents */
export async function updateAgents(agents) {
  if (!scene) {
    return;
  }

  // Garante que ambos os modelos GLB estão carregados antes de construir a cena
  await Promise.all([
    loadDeskPrototype().catch((err) => console.error("[Office3d] Falha ao carregar desk.glb:", err)),
    loadMeetingTablePrototype().catch((err) => console.error("[Office3d] Falha ao carregar meeting-table.glb:", err)),
  ]);

  const layoutKey = computeAgentsLayoutKey(agents);
  if (layoutKey === lastAgentsLayoutKey) {
    if (avatarEntries.length > 0) {
      const byId = new Map(agents.map((a) => [a.id, a]));
      for (const e of avatarEntries) {
        const a = byId.get(e.id);
        if (!a) continue;
        e.working = a.working !== false;
        e.name = a.name ?? "";
        e.role = a.role ?? "";
        if (e.labelEl) {
          const nameEl = e.labelEl.querySelector(".aw-avatar-label-name");
          const roleEl = e.labelEl.querySelector(".aw-avatar-label-role");
          if (nameEl) nameEl.textContent = a.name ?? "—";
          if (roleEl) roleEl.textContent = a.role ?? "—";
        }
        if (e.commuteXZ === undefined) e.commuteXZ = null;
        if (e.wanderPauseRemaining === undefined) e.wanderPauseRemaining = 0;
        if (e.wanderGapCycle === undefined) e.wanderGapCycle = 0;
        if (e.wanderNextPauseAt === undefined) {
          e.wanderNextPauseAt = performance.now() * 0.001 + 4 + (hashStr(e.id) % 90) * 0.2;
        }
      }
    }
    return;
  }

  lastAgentsLayoutKey = layoutKey;
  hoveredAvatarId = null;
  if (labelsOverlay) labelsOverlay.replaceChildren();
  for (const m of interactMeshes) {
    scene.remove(m);
  }
  interactMeshes = [];
  avatarHoverRoots = [];
  avatarEntries = [];
  deskObstacleCircles = [];

  let openI = 0;
  const cols = 4;
  const spacing = 2.8;
  const baseX = -6;
  const baseZ = 3;
  const seatOffset = new THREE.Vector3(0, 0, 0.52);

  // Mesa longa da reunião: uma única instância partilhada (não por agente)
  const meetingDesk = makeDesk("meeting");
  meetingDesk.position.set(8, meetingDesk.position.y, -6);
  meetingDesk.userData.agentId = "__meeting__";
  deskObstacleCircles.push({ x: 8, z: -6, r: DESK_COLLISION_R * 2.5 });
  scene.add(meetingDesk);

  for (const a of agents) {
    // A sala de reunião usa a mesa longa partilhada acima — não cria mesa individual
    if (a.id === "__meeting__") continue;

    const desk = makeDesk("desk");
    desk.userData.agentId = a.id;
    desk.userData.agentName = a.name;

    if (a.zone === "ceo") {
      desk.position.set(-10, desk.position.y, -6);
    } else {
      const row = Math.floor(openI / cols);
      const col = openI % cols;
      desk.position.set(baseX + col * spacing, desk.position.y, baseZ + row * spacing);
      openI += 1;
    }
    deskObstacleCircles.push({
      x: desk.position.x,
      z: desk.position.z,
      r: DESK_COLLISION_R,
    });
    scene.add(desk);
    addInteractRoot(desk, a.id);
    collectMeshesForRaycast(desk);

    if (isRoomAgent(a)) {
      continue;
    }

    const working = a.working !== false;
    const deskPos = desk.position.clone();
    const t0 = performance.now() * 0.001;
    const { root, rig } = createBlockAvatar(colorFromId(a.id));
    root.userData.agentId = a.id;
    root.userData.isAvatar = true;
    scene.add(root);
    addInteractRoot(root, a.id);
    collectMeshesForRaycast(root);
    avatarHoverRoots.push(root);

    let labelEl = null;
    if (labelsOverlay) {
      labelEl = document.createElement("div");
      labelEl.className = "aw-avatar-label";
      const nameSpan = document.createElement("span");
      nameSpan.className = "aw-avatar-label-name";
      nameSpan.textContent = a.name ?? "—";
      const roleSpan = document.createElement("span");
      roleSpan.className = "aw-avatar-label-role";
      roleSpan.textContent = a.role ?? "—";
      labelEl.appendChild(nameSpan);
      labelEl.appendChild(roleSpan);
      labelsOverlay.appendChild(labelEl);
    }

    avatarEntries.push({
      id: a.id,
      name: a.name ?? "",
      role: a.role ?? "",
      working,
      deskPos,
      seatOffset: seatOffset.clone(),
      wanderSeed: hashStr(a.id) % 9973,
      group: root,
      rig,
      walkPhase: 0,
      freezePos: null,
      _glowOn: false,
      labelEl,
      wanderT: t0 + (hashStr(a.id) % 1000) * 0.01,
      commuteXZ: null,
      wanderPauseRemaining: 0,
      wanderGapCycle: 0,
      wanderNextPauseAt: t0 + 3 + (hashStr(`${a.id}\u0007start`) % 100) * 0.22,
    });
  }
}

/**
 * Modo UI: todos os funcionários marcham até à mesa e sentam, ou voltam ao vagueio (auto + working).
 * @param {boolean} seated
 */
export function setGlobalAllSeated(seated) {
  globalAllSeated = !!seated;
}

export function getGlobalAllSeated() {
  return globalAllSeated;
}

/**
 * Atribui (ou remove) um agente a uma sala de reunião / CEO.
 * @param {string} agentId
 * @param {string | null} roomId — "__ceo__" | "__meeting__" | null (null = volta ao open space)
 */
export function setAgentRoom(agentId, roomId) {
  if (roomId) {
    agentRoomAssignments.set(agentId, roomId);
  } else {
    agentRoomAssignments.delete(agentId);
  }
  const e = avatarEntries.find((a) => a.id === agentId);
  if (e) {
    e.commuteXZ = null;
    e.wanderPauseRemaining = 0;
    if (!roomId) syncWanderTNearPosition(e);
  }
}

/**
 * Devolve um snapshot das atribuições actuais (agentId → roomId).
 * @returns {Map<string, string>}
 */
export function getAgentRooms() {
  return new Map(agentRoomAssignments);
}
