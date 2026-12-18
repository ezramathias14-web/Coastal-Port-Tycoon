// Coastal Port Tycoon — Three.js scene.
//
// Stylized tropical harbor built from primitives with a consistent palette:
// turquoise sea, warm sand, brown timber pier, cream walls, terracotta and
// moss-green roofs, safety-orange accents. Building visuals are bound to
// game state: pier lamps and windows glow at night, the factory chimney
// smokes only while it has raw stock and workers, crate stacks grow with
// stored cargo, cold-storage status lights reflect real operating state,
// and newly built / upgraded buildings animate in.

import * as THREE from "three";
import {
  BUILDINGS, COLS, ROWS, SEA_COLS, capacityOf, centerOf, totalStock,
  type Building, type GameState,
} from "./sim";

const COLORS = {
  sea: 0x2fa8a0,
  seaDeep: 0x1f7a76,
  sand: 0xe8cf9f,
  sandDark: 0xdcc08a,
  sandWet: 0xcbb27e,
  grass: 0x7fae5a,
  timber: 0x8a5a33,
  timberDark: 0x6e4525,
  cream: 0xf3e9d2,
  terracotta: 0xc96f4a,
  moss: 0x5d7d4f,
  orange: 0xe07b2a,
  coldBlue: 0x9fd4e8,
  steel: 0x8d99a6,
  white: 0xffffff,
};

// Shared materials swapped by state (no per-frame allocation).
const MAT_LAMP_ON = new THREE.MeshBasicMaterial({ color: 0xffd873 });
const MAT_LAMP_OFF = new THREE.MeshBasicMaterial({ color: 0xcfc4a0 });
const MAT_WIN_DAY = new THREE.MeshStandardMaterial({ color: 0x7fb6c9, roughness: 0.25 });
const MAT_WIN_NIGHT = new THREE.MeshBasicMaterial({ color: 0xffca7a });
const MAT_STATUS_OK = new THREE.MeshBasicMaterial({ color: 0x51d88a });
const MAT_STATUS_WARN = new THREE.MeshBasicMaterial({ color: 0xffb84d });
const MAT_STATUS_BAD = new THREE.MeshBasicMaterial({ color: 0xe5484d });

/** Deterministic pseudo-random from an integer seed (stable decor layout). */
function rand(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Smooth value noise over a 2D grid (stable, allocation-free). */
function vnoise(x: number, z: number): number {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const h = (a: number, b: number) => rand(a * 57.31 + b * 131.7 + 7.77);
  return (
    h(xi, zi) * (1 - u) * (1 - v) + h(xi + 1, zi) * u * (1 - v) +
    h(xi, zi + 1) * (1 - u) * v + h(xi + 1, zi + 1) * u * v
  );
}

/** Layered noise: broad swells plus fine detail, 0..1. */
function fbm(x: number, z: number): number {
  return vnoise(x, z) * 0.62 + vnoise(x * 2.3 + 13.7, z * 2.3 + 5.1) * 0.38;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

interface GhostInfo { x: number; z: number; rot: 0 | 1; type: keyof typeof BUILDINGS; valid: boolean }

export class PortScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private raycaster = new THREE.Raycaster();
  private groundMesh: THREE.Mesh;
  private waterUniforms: {
    uTime: { value: number };
    uChop: { value: number };
    uDay: { value: number };
    uSunDir: { value: THREE.Vector3 };
    uSunI: { value: number };
    uShoreX: { value: number };
    uLandFar: { value: THREE.Vector2 };
    uFogColor: { value: THREE.Color };
    uFogNear: { value: number };
    uFogFar: { value: number };
  };
  private buildingGroup = new THREE.Group();
  private agentGroup = new THREE.Group();
  private decorGroup = new THREE.Group();
  private ghostGroup: THREE.Group | null = null;
  private ghostBox: THREE.Mesh | null = null;
  private ghostBase: THREE.Mesh | null = null;
  private highlightMesh: THREE.Mesh;
  private sun = new THREE.DirectionalLight(0xfff2d8, 2.6);
  private hemi = new THREE.HemisphereLight(0xbfe3ff, 0x8a7a5a, 0.9);
  private buildingMeshes = new Map<number, THREE.Group>();
  private buildingLevels = new Map<number, number>();
  private workerMeshes = new Map<number, THREE.Group>();
  private truckMeshes = new Map<number, THREE.Group>();
  private boatMeshes = new Map<number, THREE.Group>();
  private boatStates = new Map<number, string>();
  private lampLights: THREE.PointLight[] = [];
  private smoke: { mesh: THREE.Mesh; life: number; max: number; tan: boolean }[] = [];
  private rings: { mesh: THREE.Mesh; life: number; max: number }[] = [];
  private gulls: THREE.Group[] = [];
  private buoys: THREE.Group[] = [];
  private flags: THREE.Mesh[] = [];
  private rain: THREE.Points | null = null;
  private ripples: { mesh: THREE.Mesh; life: number; max: number; scale: number }[] = [];
  private rippleGeo = new THREE.RingGeometry(0.42, 0.5, 22);
  private rippleTimer = 0;
  // camera: current values ease toward goals for smooth motion
  private camTarget = new THREE.Vector3(13, 0, 9);
  private goalTarget = new THREE.Vector3(13, 0, 9);
  private camYaw = Math.PI * 0.25;
  private goalYaw = Math.PI * 0.25;
  private camPitch = 0.92;
  private camDist = 30;
  private goalDist = 30;
  private time = 0;
  private disposed = false;

  onTileHover: ((x: number, z: number) => void) | null = null;
  onTileClick: ((x: number, z: number, button: number) => void) | null = null;
  onBoatDock: (() => void) | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -34;
    this.sun.shadow.camera.right = 34;
    this.sun.shadow.camera.top = 34;
    this.sun.shadow.camera.bottom = -34;
    this.sun.shadow.camera.far = 140;
    this.sun.shadow.bias = -0.0004;
    this.camera = new THREE.PerspectiveCamera(46, 1, 0.1, 300);
    this.scene.add(this.sun, this.hemi, this.buildingGroup, this.agentGroup, this.decorGroup);
    this.scene.fog = new THREE.Fog(0xcfe8e2, 70, 160);

    // --- terrain: sand base with a wet-sand shoreline band and grass inland ---
    const landGeo = new THREE.PlaneGeometry(COLS - SEA_COLS, ROWS);
    const land = new THREE.Mesh(landGeo, new THREE.MeshStandardMaterial({ color: COLORS.sand, roughness: 1 }));
    land.rotation.x = -Math.PI / 2;
    land.position.set(SEA_COLS + (COLS - SEA_COLS) / 2, 0, ROWS / 2);
    land.receiveShadow = true;
    this.scene.add(land);
    // wet sand strip where water meets beach (natural transition)
    const wet = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, ROWS),
      new THREE.MeshStandardMaterial({ color: COLORS.sandWet, roughness: 0.9 }),
    );
    wet.rotation.x = -Math.PI / 2;
    wet.position.set(SEA_COLS + 0.35, 0.012, ROWS / 2);
    wet.receiveShadow = true;
    this.scene.add(wet);
    // scattered dry-sand patches for tonal variety
    const patchMat = new THREE.MeshStandardMaterial({ color: COLORS.sandDark, roughness: 1 });
    for (let i = 0; i < 9; i++) {
      const p = new THREE.Mesh(new THREE.CircleGeometry(0.7 + rand(i + 40) * 1.1, 10), patchMat);
      p.rotation.x = -Math.PI / 2;
      p.scale.set(1, 0.55 + rand(i + 60) * 0.5, 1);
      p.position.set(SEA_COLS + 1 + rand(i + 80) * (COLS - SEA_COLS - 2), 0.008, 1 + rand(i + 100) * (ROWS - 2));
      p.receiveShadow = true;
      this.scene.add(p);
    }
    // grass patch inland
    const grass = new THREE.Mesh(
      new THREE.PlaneGeometry(COLS - SEA_COLS - 5, ROWS - 3),
      new THREE.MeshStandardMaterial({ color: COLORS.grass, roughness: 1 }),
    );
    grass.rotation.x = -Math.PI / 2;
    grass.position.set(SEA_COLS + 2.5 + (COLS - SEA_COLS - 5) / 2, 0.02, ROWS / 2);
    grass.receiveShadow = true;
    this.scene.add(grass);

    // --- seabed: vertex-colored floor under the transparent shallows.
    // Sand at the waterline grading to dark teal offshore, with soft
    // irregular noise patches (seagrass / sand variation) baked into the
    // vertex colors — variation lives UNDER the surface, never on it.
    {
      const bedW = 78, bedD = 108;
      const bedGeo = new THREE.PlaneGeometry(bedW, bedD, 78, 96);
      bedGeo.rotateX(-Math.PI / 2);
      bedGeo.translate(SEA_COLS + 0.9 - bedW / 2, 0, ROWS / 2);
      const bp = bedGeo.attributes.position as THREE.BufferAttribute;
      const colors = new Float32Array(bp.count * 3);
      const cSand = new THREE.Color(0xe9d09e);
      const cSandLight = new THREE.Color(0xf2e2b2);
      const cMid = new THREE.Color(0x3d8a7d);
      const cDeepBed = new THREE.Color(0x14425a);
      const tmp = new THREE.Color();
      for (let i = 0; i < bp.count; i++) {
        const x = bp.getX(i), z = bp.getZ(i);
        const d = Math.max(0, SEA_COLS - x); // distance offshore
        tmp.copy(cSand).lerp(cMid, THREE.MathUtils.smoothstep(d, 0.5, 7));
        tmp.lerp(cDeepBed, THREE.MathUtils.smoothstep(d, 6, 30));
        // soft irregular patches: pale sand drifts + darker seagrass beds
        const n = fbm(x * 0.16 + 40, z * 0.16);
        const n2 = fbm(x * 0.45 + 90, z * 0.45 + 30);
        if (d < 9) tmp.lerp(cSandLight, Math.max(0, n - 0.55) * 0.9);
        const grassAmt = Math.max(0, n2 - 0.58) * 1.5 * THREE.MathUtils.clamp(1 - d / 16, 0, 1);
        tmp.multiplyScalar(1 - grassAmt * 0.38);
        colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
        // gentle slope down away from the waterline
        bp.setY(i, -0.14 - Math.min(2.4, d * 0.16) - fbm(x * 0.3, z * 0.3) * 0.12);
      }
      bedGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      bedGeo.computeVertexNormals();
      const bed = new THREE.Mesh(bedGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      bed.receiveShadow = true;
      this.scene.add(bed);
    }

    // --- sea surface: one large shader plane reaching past the fog line,
    // so the water reads as open sea, not a framed pool. Depth gradient,
    // non-uniform waves, sun glitter and shoreline foam are all computed
    // in the shader from distance-to-shore; no CPU vertex updates.
    this.waterUniforms = {
      uTime: { value: 0 },
      uChop: { value: 1 },
      uDay: { value: 1 },
      uSunDir: { value: new THREE.Vector3(0.5, 0.8, 0.3) },
      uSunI: { value: 1 },
      uShoreX: { value: SEA_COLS },
      uLandFar: { value: new THREE.Vector2(COLS, ROWS) },
      uFogColor: { value: new THREE.Color(0xcfe8e2) },
      uFogNear: { value: 70 },
      uFogFar: { value: 160 },
    };
    // deep floor far below the detailed seabed: gives the transparent
    // shallows on the island's other coasts a dark body of water to sit
    // over (instead of the sky) and closes the horizon under the fog.
    {
      const floorGeo = new THREE.PlaneGeometry(520, 520);
      floorGeo.rotateX(-Math.PI / 2);
      floorGeo.translate(COLS / 2, -2.7, ROWS / 2);
      const floor = new THREE.Mesh(floorGeo, new THREE.MeshStandardMaterial({ color: 0x14425a, roughness: 1 }));
      this.scene.add(floor);
    }
    const waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.waterUniforms,
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uChop;
        varying vec3 vWorld;
        varying float vFogDepth;
        float waveH(vec2 p) {
          float h = 0.0;
          h += sin(p.x * 0.52 + uTime * 1.15) * 0.42;
          h += sin(p.y * 0.43 - uTime * 0.85 + p.x * 0.21) * 0.34;
          h += sin((p.x + p.y) * 0.21 + uTime * 0.55) * 0.46;
          h += sin(p.y * 1.35 - uTime * 1.5 + sin(p.x * 0.8) * 1.2) * 0.14;
          return h;
        }
        void main() {
          vec3 pos = position;
          pos.y += waveH(pos.xz) * 0.055 * uChop;
          vWorld = pos;
          vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          vFogDepth = -mvPosition.z;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uChop;
        uniform float uDay;
        uniform vec3 uSunDir;
        uniform float uSunI;
        uniform float uShoreX;
        uniform vec2 uLandFar;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying vec3 vWorld;
        varying float vFogDepth;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
                     mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
        }
        float fbm(vec2 p) { return vnoise(p) * 0.62 + vnoise(p * 2.3 + 13.7) * 0.38; }
        vec3 waterNormal(vec2 p, float t) {
          float a = 0.55 + uChop * 0.3;
          float dx = 0.0, dz = 0.0;
          dx += cos(p.x * 0.85 + t * 1.25) * 0.30;
          dz += cos(p.y * 0.75 - t * 1.05 + p.x * 0.2) * 0.26;
          dx += cos(p.x * 0.45 + p.y * 0.33 + t * 0.7) * 0.22;
          dz += cos(p.x * 0.18 - p.y * 0.55 - t * 0.85) * 0.20;
          dx += cos(p.x * 3.1 + t * 2.1 + sin(p.y * 2.2 + t) * 1.4) * 0.10;
          dz += cos(p.y * 2.8 - t * 1.8 + sin(p.x * 2.0 - t) * 1.4) * 0.10;
          dx += (fbm(p * 0.9 + t * 0.22) - 0.5) * 0.35;
          dz += (fbm(p * 0.9 + 31.7 - t * 0.19) - 0.5) * 0.35;
          return normalize(vec3(-dx * a, 1.0, -dz * a));
        }
        void main() {
          vec2 p = vWorld.xz;
          // signed distance to the island rectangle: >0 offshore on every
          // coast, <0 over the land (where the water fades out)
          vec2 landMin = vec2(uShoreX, 0.0);
          vec2 bc = (landMin + uLandFar) * 0.5;
          vec2 bb = (uLandFar - landMin) * 0.5;
          vec2 bq = abs(p - bc) - bb;
          float dBox = length(max(bq, vec2(0.0))) + min(max(bq.x, bq.y), 0.0);
          // the waterline wobbles along the coast so no shore reads as a
          // ruler-straight edge
          float wob = sin(p.y * 0.45) * 0.30 + sin(p.x * 0.5 + 1.7) * 0.20
                    + (fbm(p * 0.3 + 3.7) - 0.5) * 0.55;
          float d = dBox + wob * smoothstep(2.5, 0.0, abs(dBox));
          float tMid = smoothstep(0.0, 6.5, d);
          float tDeep = smoothstep(5.0, 30.0, d);
          vec3 colShallow = vec3(0.36, 0.85, 0.78);
          vec3 colMid = vec3(0.10, 0.58, 0.55);
          vec3 colDeep = vec3(0.03, 0.32, 0.48);
          vec3 col = mix(colShallow, colMid, tMid);
          col = mix(col, colDeep, tDeep);
          // broad tonal patchiness so the surface never looks flat
          col *= 0.94 + fbm(p * 0.08 + uTime * 0.01) * 0.12;
          float alpha = mix(0.52, 0.85, tMid);
          alpha = mix(alpha, 0.99, tDeep);
          // sun glitter on the perturbed normal
          vec3 n = waterNormal(p, uTime);
          vec3 viewDir = normalize(cameraPosition - vWorld);
          vec3 hv = normalize(normalize(uSunDir) + viewDir);
          float spec = pow(max(dot(n, hv), 0.0), 110.0) * uSunI;
          float sparkle = 0.65 + fbm(p * 2.6 + uTime * 0.6) * 0.7;
          col += vec3(1.0, 0.93, 0.78) * spec * sparkle * 1.4;
          float fres = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
          col += vec3(0.35, 0.5, 0.55) * fres * 0.18 * uDay;
          // shoreline foam: a thin broken band that surges in and out
          float surge = sin(uTime * 0.45 + p.x * 0.21 + p.y * 0.33 + sin(p.y * 0.9) * 1.1) * 0.5 + 0.5;
          float foamLine = -0.12 + surge * 0.38;
          float breakup = fbm(p * 1.35 + vec2(uTime * 0.12, uTime * 0.3)) * 0.75
                        + fbm(p * 4.1 + 9.0 + vec2(-uTime * 0.2, uTime * 0.5)) * 0.45;
          float foam = smoothstep(0.34, 0.03, abs(d - foamLine)) * smoothstep(0.35, 0.75, breakup);
          float foam2 = smoothstep(0.16, 0.02, abs(d - foamLine - 0.55 - surge * 0.2))
                      * smoothstep(0.45, 0.8, breakup) * 0.5;
          float foamAll = clamp(foam + foam2, 0.0, 1.0);
          col = mix(col, vec3(0.96, 0.99, 0.99), foamAll * 0.85);
          alpha = max(alpha, foamAll * 0.92);
          // water thins to nothing as it laps up the beach
          alpha *= smoothstep(-0.85, -0.05, d);
          // night: sink toward deep navy, glitter all but gone
          col *= mix(vec3(0.10, 0.17, 0.30), vec3(1.0), uDay);
          // manual fog: distant water melts into the sky color so the sea
          // has no visible far edge (matches scene.fog near/far)
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          col = mix(col, uFogColor, fogFactor);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
    const waterGeo = new THREE.PlaneGeometry(500, 500, 150, 150);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.translate(COLS / 2, 0.1, ROWS / 2);
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.renderOrder = 1;
    this.scene.add(water);

    // invisible picking plane over the whole map
    this.groundMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(COLS, ROWS),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    this.groundMesh.rotation.x = -Math.PI / 2;
    this.groundMesh.position.set(COLS / 2, 0.05, ROWS / 2);
    this.scene.add(this.groundMesh);

    this.highlightMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 0.12, 1),
      new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0.45, depthWrite: false }),
    );
    this.highlightMesh.visible = false;
    this.scene.add(this.highlightMesh);

    this.buildDecor();
    this.attachInput();
    container.appendChild(this.renderer.domElement);
    this.resize();
  }

  // ---------------- decor (palms, props, buoys, gulls) ----------------
  private buildDecor() {
    const trunkMat = new THREE.MeshStandardMaterial({ color: COLORS.timberDark, roughness: 1 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x4e8f3f, roughness: 1 });
    const leafMat2 = new THREE.MeshStandardMaterial({ color: 0x5da348, roughness: 1 });
    const palmSpots: [number, number][] = [
      [8.4, 2.2], [12.5, 3.4], [20.8, 2.6], [24.3, 5.2], [9.2, 15.8], [15.6, 16.4],
      [22.4, 15.2], [24.6, 11.8], [8.2, 12.4], [19.4, 4.1], [13.8, 13.9], [23.9, 8.3],
    ];
    palmSpots.forEach(([x, z], i) => {
      // each palm differs in height, lean, crown size and rotation
      const s = 0.8 + rand(i + 7) * 0.55;
      const palm = new THREE.Group();
      const trunkH = 1.9 * s;
      const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.09 * s, 0.15 * s, trunkH, 6), trunkMat);
      trunk.position.y = trunkH / 2;
      trunk.rotation.z = 0.08 + rand(i + 21) * 0.16;
      trunk.castShadow = true;
      palm.add(trunk);
      const topX = Math.sin(trunk.rotation.z) * trunkH * 0.5;
      const leaves = 5 + (i % 3);
      for (let j = 0; j < leaves; j++) {
        const leaf = new THREE.Mesh(
          new THREE.ConeGeometry(0.26 * s, (1.3 + rand(i * 10 + j + 3) * 0.5) * s, 4),
          j % 2 ? leafMat : leafMat2,
        );
        const a = (j / leaves) * Math.PI * 2 + rand(i + j) * 0.4;
        leaf.position.set(topX + Math.cos(a) * 0.5 * s, trunkH + 0.12, Math.sin(a) * 0.5 * s);
        leaf.rotation.set(Math.sin(a) * 1.05, 0, -Math.cos(a) * 1.05);
        leaf.castShadow = true;
        palm.add(leaf);
      }
      // coconuts on some palms
      if (i % 3 === 0) {
        const nut = new THREE.Mesh(new THREE.SphereGeometry(0.11 * s, 7, 7), trunkMat);
        nut.position.set(topX + 0.14, trunkH - 0.08, 0.1);
        palm.add(nut);
      }
      palm.position.set(x, 0, z);
      palm.rotation.y = rand(i + 55) * Math.PI * 2;
      this.decorGroup.add(palm);
    });

    // grass tufts inland
    const tuftMat = new THREE.MeshStandardMaterial({ color: 0x679c46, roughness: 1 });
    for (let i = 0; i < 16; i++) {
      const tuft = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.34 + rand(i + 200) * 0.2, 5), tuftMat);
      tuft.position.set(10.5 + rand(i + 210) * 14, 0.18, 1.5 + rand(i + 230) * 15);
      this.decorGroup.add(tuft);
    }

    // harbor props: barrel clusters, crate piles, container stack, shore rocks
    const barrelMat = new THREE.MeshStandardMaterial({ color: 0x7a4a26, roughness: 0.9 });
    const barrelBand = new THREE.MeshStandardMaterial({ color: 0x3d3d3d, roughness: 0.7 });
    const barrelSpots: [number, number, number][] = [[8.6, 5.4, 3], [21.8, 12.6, 2], [13.2, 2.4, 4], [24.9, 15.6, 3]];
    for (const [bx, bz, n] of barrelSpots) {
      const cluster = new THREE.Group();
      for (let i = 0; i < n; i++) {
        const b = new THREE.Group();
        const body = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.21, 0.55, 9), barrelMat);
        body.position.y = 0.28;
        body.castShadow = true;
        const band = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.07, 9), barrelBand);
        band.position.y = 0.3;
        b.add(body, band);
        b.position.set((i % 2) * 0.48, 0, Math.floor(i / 2) * 0.48);
        cluster.add(b);
      }
      cluster.position.set(bx, 0, bz);
      this.decorGroup.add(cluster);
    }
    const containerCols = [0xc2543a, 0x2e7d8c, 0xd08a2d];
    const contBase = new THREE.Group();
    containerCols.forEach((c, i) => {
      const boxM = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.78, 0.85), new THREE.MeshStandardMaterial({ color: c, roughness: 0.75 }));
      boxM.position.set(i % 2 === 0 ? 0 : 0.15, 0.39 + Math.floor(i / 2) * 0.8, i % 2 === 0 ? 0 : 0.95);
      boxM.castShadow = true;
      boxM.receiveShadow = true;
      // ribbed edge lines
      const rib = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.06, 0.89), new THREE.MeshStandardMaterial({ color: 0x2c2c2c, roughness: 0.8 }));
      rib.position.copy(boxM.position).y -= 0.3;
      contBase.add(boxM, rib);
    });
    contBase.position.set(23.6, 0, 1.6);
    contBase.rotation.y = 0.06;
    this.decorGroup.add(contBase);

    // rocks at the waterline
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x8d9299, roughness: 1 });
    for (let i = 0; i < 6; i++) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.28 + rand(i + 300) * 0.3, 0), rockMat);
      rock.position.set(SEA_COLS - 0.7 + rand(i + 310) * 0.5, 0.1, 1.5 + i * 2.9 + rand(i + 320));
      rock.rotation.set(rand(i) * 3, rand(i + 1) * 3, rand(i + 2) * 3);
      rock.castShadow = true;
      this.decorGroup.add(rock);
    }

    // channel buoys bobbing in the sea lane
    for (let i = 0; i < 3; i++) {
      const buoy = new THREE.Group();
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.3, 8), new THREE.MeshStandardMaterial({ color: i % 2 ? 0xe8e4da : 0xc23b2e, roughness: 0.7 }));
      base.position.y = 0.1;
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 8), new THREE.MeshStandardMaterial({ color: 0x333333, roughness: 0.8 }));
      tip.position.y = 0.38;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.3, 0.48, 18),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3, side: THREE.DoubleSide }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.06;
      buoy.add(base, tip, ring);
      buoy.position.set(1.6 + i * 1.4, 0.12, 3.5 + i * 5.2);
      buoy.userData.phase = i * 2.1;
      this.buoys.push(buoy);
      this.decorGroup.add(buoy);
    }

    // seagulls: simple two-triangle birds circling the harbor
    const gullMat = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      const wingGeo = new THREE.BufferGeometry();
      wingGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([
        0, 0, 0, -0.55, 0.16, 0.18, -0.55, 0.16, -0.18,
        0, 0, 0, 0.55, 0.16, -0.18, 0.55, 0.16, 0.18,
      ]), 3));
      wingGeo.computeVertexNormals();
      const wings = new THREE.Mesh(wingGeo, gullMat);
      wings.name = "wings";
      g.add(wings);
      g.userData.phase = i * 1.7;
      g.userData.radius = 6 + i * 1.6;
      g.userData.height = 7 + (i % 3);
      this.gulls.push(g);
      this.decorGroup.add(g);
    }
  }

  // ---------------- input / camera ----------------
  private keys = new Set<string>();
  private dragging = false;
  private lastPointer = { x: 0, y: 0 };

  private attachInput() {
    const el = this.renderer.domElement;
    el.style.touchAction = "none";
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    el.addEventListener("pointerdown", (e) => {
      if (e.button === 1) { this.dragging = true; this.lastPointer = { x: e.clientX, y: e.clientY }; el.setPointerCapture(e.pointerId); }
    });
    el.addEventListener("pointermove", (e) => {
      if (this.dragging) {
        const dx = e.clientX - this.lastPointer.x;
        this.goalYaw -= dx * 0.005;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        return;
      }
      const t = this.pickTile(e);
      if (t) this.onTileHover?.(t.x, t.z);
    });
    el.addEventListener("pointerup", (e) => {
      if (e.button === 1) { this.dragging = false; return; }
      const t = this.pickTile(e);
      if (t) this.onTileClick?.(t.x, t.z, e.button);
    });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const t = this.pickTile(e);
      if (t) this.onTileClick?.(t.x, t.z, 2);
    });
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.goalDist = THREE.MathUtils.clamp(this.goalDist + e.deltaY * 0.03, 12, 55);
    }, { passive: false });
    // touch: one finger drag pans
    let touchStart: { x: number; y: number } | null = null;
    el.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch") touchStart = { x: e.clientX, y: e.clientY };
    });
    el.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" && touchStart && e.buttons) {
        const dx = e.clientX - touchStart.x, dy = e.clientY - touchStart.y;
        const s = 0.02 * (this.goalDist / 30);
        const sin = Math.sin(this.goalYaw), cos = Math.cos(this.goalYaw);
        this.goalTarget.x = THREE.MathUtils.clamp(this.goalTarget.x - (dx * cos - dy * sin) * s, 2, COLS - 2);
        this.goalTarget.z = THREE.MathUtils.clamp(this.goalTarget.z - (dx * -sin + dy * cos) * s * -1, 1, ROWS - 1);
        touchStart = { x: e.clientX, y: e.clientY };
      }
    });
  }

  private onKeyDown = (e: KeyboardEvent) => { this.keys.add(e.key.toLowerCase()); };
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.key.toLowerCase()); };

  rotate(dir: 1 | -1) { this.goalYaw += dir * Math.PI / 8; }
  zoom(dir: 1 | -1) { this.goalDist = THREE.MathUtils.clamp(this.goalDist - dir * 3, 12, 55); }

  /** Smoothly glide the camera to look at a world point (building focus). */
  focusOn(x: number, z: number) {
    this.goalTarget.x = THREE.MathUtils.clamp(x, 3, COLS - 3);
    this.goalTarget.z = THREE.MathUtils.clamp(z, 2, ROWS - 2);
    if (this.goalDist > 34) this.goalDist = 34;
  }

  private pickTile(e: MouseEvent): { x: number; z: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects([this.groundMesh, ...this.buildingGroup.children], true);
    for (const h of hits) {
      const p = h.point;
      const x = Math.floor(p.x), z = Math.floor(p.z);
      if (x >= 0 && x < COLS && z >= 0 && z < ROWS) return { x, z };
    }
    return null;
  }

  resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setGhost(g: GhostInfo | null) {
    if (!g) { if (this.ghostGroup) this.ghostGroup.visible = false; return; }
    const def = BUILDINGS[g.type];
    const w = g.rot === 1 ? def.d : def.w;
    const d = g.rot === 1 ? def.w : def.d;
    if (!this.ghostGroup) {
      this.ghostGroup = new THREE.Group();
      this.ghostBox = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.4, depthWrite: false }),
      );
      this.ghostBase = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
      );
      this.ghostBase.rotation.x = -Math.PI / 2;
      this.ghostGroup.add(this.ghostBox, this.ghostBase);
      this.scene.add(this.ghostGroup);
    }
    this.ghostGroup.visible = true;
    this.ghostGroup.position.set(g.x, 0, g.z);
    this.ghostBox!.scale.set(w, 1.2, d);
    this.ghostBox!.position.set(w / 2, 0.6, d / 2);
    this.ghostBase!.scale.set(w, d, 1);
    this.ghostBase!.position.set(w / 2, 0.07, d / 2);
    const color = g.valid ? 0x51d88a : 0xe5484d;
    (this.ghostBox!.material as THREE.MeshBasicMaterial).color.set(color);
    (this.ghostBase!.material as THREE.MeshBasicMaterial).color.set(color);
    // gentle pulse so the preview reads as "live"
    const pulse = 0.38 + Math.sin(this.time * 5) * 0.07;
    (this.ghostBox!.material as THREE.MeshBasicMaterial).opacity = pulse;
  }

  setHighlight(b: Building | null) {
    if (!b) { this.highlightMesh.visible = false; return; }
    const def = BUILDINGS[b.type];
    const w = b.rot === 1 ? def.d : def.w;
    const d = b.rot === 1 ? def.w : def.d;
    this.highlightMesh.visible = true;
    this.highlightMesh.scale.set(w, 1, d);
    this.highlightMesh.position.set(b.x + w / 2, 0.08, b.z + d / 2);
  }

  // ---------------- building meshes ----------------
  private mat(color: number, rough = 0.85): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({ color, roughness: rough });
  }

  private box(w: number, h: number, d: number, color: number, x = 0, y = 0, z = 0, rough = 0.85): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), this.mat(color, rough));
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  /** Window pane that glows warm at night (material swapped in sync). */
  private windowPane(w: number, h: number, x: number, y: number, z: number): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.04), MAT_WIN_DAY);
    m.position.set(x, y, z);
    m.name = "winGlow";
    return m;
  }

  /** Small status lamp whose color reflects live operating state. */
  private statusLamp(x: number, y: number, z: number): THREE.Mesh {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), MAT_STATUS_OK);
    m.position.set(x, y, z);
    m.name = "statusLight";
    return m;
  }

  private buildMesh(b: Building): THREE.Group {
    const g = new THREE.Group();
    const def = BUILDINGS[b.type];
    const w = b.rot === 1 ? def.d : def.w;
    const d = b.rot === 1 ? def.w : def.d;
    const lvl = b.level;

    if (b.type === "jalan") {
      // asphalt slab with pale curbs and a dashed centre marking
      const curb = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.03, 1.04), this.mat(0xb9ac8d, 1));
      curb.position.set(0.5, 0.015, 0.5);
      curb.receiveShadow = true;
      g.add(curb);
      const road = new THREE.Mesh(new THREE.BoxGeometry(0.94, 0.045, 0.94), this.mat(0x55504a, 1));
      road.position.set(0.5, 0.028, 0.5);
      road.receiveShadow = true;
      g.add(road);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.05, 0.09), this.mat(0xe6dcb0, 1));
      stripe.position.set(0.5, 0.032, 0.5);
      g.add(stripe);
    } else if (b.type === "dermaga") {
      // timber deck on posts over the water + hut + lamps + nets + barrels
      const deck = this.box(w, 0.18, d, COLORS.timber, w / 2, 0.42, d / 2);
      g.add(deck);
      // plank lines on the deck
      for (let pz = 0.45; pz < d; pz += 0.55) {
        const line = this.box(w - 0.06, 0.02, 0.045, COLORS.timberDark, w / 2, 0.52, pz);
        line.castShadow = false;
        g.add(line);
      }
      for (let px = 0.3; px < w; px += 0.9) for (let pz = 0.3; pz < d; pz += 1.2) {
        g.add(this.box(0.14, 0.5, 0.14, COLORS.timberDark, px, 0.18, pz));
      }
      g.add(this.box(0.9, 0.8, 0.9, COLORS.cream, w - 0.7, 0.9, 0.7));
      g.add(this.box(1.1, 0.1, 1.1, COLORS.terracotta, w - 0.7, 1.36, 0.7));
      g.add(this.box(0.4, 0.55, 0.05, COLORS.timberDark, w - 0.7, 0.78, 1.16));
      for (const pz of [0.4, d - 0.4]) {
        g.add(this.box(0.07, 1.15, 0.07, COLORS.timberDark, 0.35, 1.05, pz));
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), MAT_LAMP_OFF);
        lamp.position.set(0.35, 1.68, pz);
        lamp.name = "lampBulb";
        g.add(lamp);
      }
      // fishing net draped on a frame at the deck edge + coiled rope + barrel
      const net = new THREE.Mesh(
        new THREE.PlaneGeometry(0.85, 0.6, 5, 4),
        new THREE.MeshBasicMaterial({ color: 0x2e4a3a, wireframe: true, transparent: true, opacity: 0.65 }),
      );
      net.position.set(0.45, 0.85, d - 0.75);
      net.rotation.y = Math.PI / 2;
      net.rotation.z = 0.12;
      g.add(net);
      g.add(this.box(0.06, 0.85, 0.06, COLORS.timberDark, 0.45, 0.85, d - 1.2));
      g.add(this.box(0.06, 0.85, 0.06, COLORS.timberDark, 0.45, 0.85, d - 0.3));
      const rope = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.045, 6, 12), this.mat(0xc9b184, 1));
      rope.rotation.x = Math.PI / 2;
      rope.position.set(w - 0.45, 0.56, d - 0.5);
      g.add(rope);
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.44, 9), this.mat(0x7a4a26, 0.9));
      barrel.position.set(0.5, 0.73, 0.55);
      barrel.castShadow = true;
      g.add(barrel);
      if (lvl >= 2) {
        // small hand crane for unloading, added at level 2
        g.add(this.box(0.09, 1.5, 0.09, COLORS.timberDark, w - 0.35, 1.2, d - 0.5));
        const arm = this.box(1.15, 0.08, 0.08, COLORS.timberDark, w - 0.85, 1.92, d - 0.5);
        arm.rotation.z = 0.1;
        g.add(arm);
        const hookLine = this.box(0.02, 0.5, 0.02, 0x333333, w - 1.3, 1.62, d - 0.5);
        g.add(hookLine);
        g.add(this.box(0.3, 0.22, 0.3, COLORS.timber, w - 1.3, 1.26, d - 0.5));
      }
      if (lvl >= 3) {
        // extra lamp post mid-deck at level 3
        g.add(this.box(0.07, 1.15, 0.07, COLORS.timberDark, 0.35, 1.05, d / 2));
        const lamp3 = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 8), MAT_LAMP_OFF);
        lamp3.position.set(0.35, 1.68, d / 2);
        lamp3.name = "lampBulb";
        g.add(lamp3);
      }
      this.addCrates(g, b, 0.51);
    } else if (b.type === "gudang_pendingin") {
      const h = 1.15 + 0.3 * (lvl - 1);
      g.add(this.box(w - 0.15, h, d - 0.15, 0xe8f2f4, w / 2, h / 2, d / 2));
      // insulated panel seams
      for (let px = 0.6; px < w - 0.3; px += 0.75) {
        const seam = this.box(0.03, h - 0.1, 0.02, 0xc3d6da, px, h / 2, d - 0.06);
        seam.castShadow = false;
        g.add(seam);
      }
      g.add(this.box(w + 0.1, 0.14, d + 0.1, COLORS.coldBlue, w / 2, h + 0.07, d / 2));
      // roller door with slats + frame
      g.add(this.box(0.86, 0.82, 0.05, 0x5d6d75, w / 2, 0.41, d - 0.04));
      for (let i = 0; i < 4; i++) {
        const slat = this.box(0.86, 0.03, 0.02, 0x46545b, w / 2, 0.18 + i * 0.2, d - 0.015);
        slat.castShadow = false;
        g.add(slat);
      }
      // cooling units on the roof: one per level, with fan disc
      const units = Math.min(3, lvl);
      for (let i = 0; i < units; i++) {
        const ux = 0.6 + i * 0.85;
        g.add(this.box(0.55, 0.3, 0.55, COLORS.steel, ux, h + 0.29, 0.62));
        const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.04, 10), this.mat(0x3d454c, 0.6));
        fan.position.set(ux, h + 0.46, 0.62);
        fan.name = "fanDisc";
        g.add(fan);
      }
      // status lamp by the door: green running, amber idle/full, red unstaffed
      g.add(this.statusLamp(w - 0.35, 0.95, d - 0.02));
      g.add(this.windowPane(0.4, 0.3, 0.55, h * 0.62, d - 0.06));
      this.addCrates(g, b, 0);
    } else if (b.type === "pasar") {
      // open stalls: posts, striped terracotta awning, counters with fish trays
      for (const [px, pz] of [[0.25, 0.25], [w - 0.25, 0.25], [0.25, d - 0.25], [w - 0.25, d - 0.25]]) {
        g.add(this.box(0.1, 1.05, 0.1, COLORS.timberDark, px, 0.52, pz));
      }
      const awnY = 1.32 + 0.12 * (lvl - 1);
      const awn = this.box(w + 0.25, 0.09, d + 0.25, COLORS.terracotta, w / 2, awnY, d / 2);
      awn.rotation.z = 0.03;
      g.add(awn);
      // white awning stripes
      for (let i = 0; i < 3; i++) {
        const stripe = this.box(0.34, 0.1, d + 0.27, 0xf3e9d2, 0.55 + i * 0.95, awnY, d / 2);
        stripe.rotation.z = 0.03;
        stripe.castShadow = false;
        g.add(stripe);
      }
      g.add(this.box(w - 0.7, 0.5, 0.7, COLORS.timber, w / 2, 0.25, d / 2));
      // fish trays on the counter: pale ice bed + silvery fish shapes
      g.add(this.box(w - 1.0, 0.07, 0.5, 0xdff2f7, w / 2, 0.54, d / 2));
      for (let i = 0; i < 4; i++) {
        const fish = this.box(0.3, 0.05, 0.11, 0x9fb8c4, 0.75 + i * 0.5, 0.6, d / 2 + (i % 2 ? 0.1 : -0.1), 0.35);
        fish.rotation.y = (i % 2 ? -1 : 1) * 0.25;
        g.add(fish);
      }
      g.add(this.box(0.9, 0.42, 0.6, COLORS.orange, 0.75, 0.21, d - 0.6));
      // hanging sign board
      g.add(this.box(1.15, 0.3, 0.05, COLORS.timberDark, w / 2, awnY - 0.3, d + 0.05));
      g.add(this.box(1.0, 0.2, 0.02, 0xf5d020, w / 2, awnY - 0.3, d + 0.09));
      if (lvl >= 2) {
        // side stall with umbrella at level 2+
        g.add(this.box(0.7, 0.4, 0.5, COLORS.timber, w - 0.55, 0.2, 0.55));
        const umb = new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.3, 8), this.mat(0x2e7d8c));
        umb.position.set(w - 0.55, 1.05, 0.55);
        umb.castShadow = true;
        g.add(umb);
        g.add(this.box(0.05, 0.65, 0.05, COLORS.timberDark, w - 0.55, 0.6, 0.55));
      }
      this.addCrates(g, b, 0);
    } else if (b.type === "pabrik") {
      const h = 1.5 + 0.35 * (lvl - 1);
      g.add(this.box(w - 0.2, h, d - 0.6, COLORS.cream, w / 2, h / 2, d / 2 - 0.2));
      g.add(this.box(w + 0.05, 0.14, d - 0.35, COLORS.moss, w / 2, h + 0.07, d / 2 - 0.2));
      // window band that lights up at night
      for (let i = 0; i < 3; i++) {
        g.add(this.windowPane(0.42, 0.34, 0.65 + i * 0.8, h * 0.66, d - 0.48));
      }
      // chimney (smoke emitter point stored by name)
      const chim = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 1.5, 8), this.mat(0xb0562f, 0.9));
      chim.position.set(w - 0.7, h + 0.7, 0.8);
      chim.castShadow = true;
      chim.name = "chimney";
      g.add(chim);
      if (lvl >= 3) {
        const chim2 = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.18, 1.1, 8), this.mat(0xb0562f, 0.9));
        chim2.position.set(w - 1.35, h + 0.5, 0.8);
        chim2.castShadow = true;
        g.add(chim2);
      }
      // loading dock: platform + orange sliding door + status lamp
      g.add(this.box(1.5, 0.22, 0.7, 0xb9ac8d, w / 2, 0.11, d - 0.35));
      g.add(this.box(0.8, 0.85, 0.06, COLORS.orange, w / 2, 0.43, d - 0.52));
      g.add(this.statusLamp(w - 0.4, h * 0.8, d - 0.5));
      this.addCrates(g, b, 0);
    } else if (b.type === "gudang_umum") {
      const h = 1.3 + 0.3 * (lvl - 1);
      g.add(this.box(w - 0.15, h, d - 0.15, 0xd9cfb4, w / 2, h / 2, d / 2));
      const roofGeo = new THREE.CylinderGeometry(0.001, 1, 1, 3, 1);
      const roof = new THREE.Mesh(roofGeo, this.mat(COLORS.moss));
      roof.scale.set(w * 0.62, 0.55, d * 0.6);
      roof.rotation.y = Math.PI / 2;
      roof.position.set(w / 2, h + 0.26, d / 2);
      roof.castShadow = true;
      g.add(roof);
      // wide timber door + loading ramp
      g.add(this.box(1.0, 0.9, 0.06, COLORS.timberDark, w / 2, 0.45, d - 0.05));
      const ramp = this.box(1.2, 0.08, 0.55, 0xb9ac8d, w / 2, 0.05, d + 0.2);
      ramp.rotation.x = 0.16;
      g.add(ramp);
      g.add(this.windowPane(0.36, 0.28, 0.5, h * 0.68, d - 0.06));
      g.add(this.statusLamp(w - 0.35, 0.95, d - 0.02));
      if (lvl >= 2) {
        // container parked beside the warehouse at level 2+
        const cont = this.box(1.15, 0.62, 0.6, 0x2e7d8c, w - 0.75, 0.31, 0.45, 0.75);
        g.add(cont);
        g.add(this.box(1.19, 0.05, 0.64, 0x2c2c2c, w - 0.75, 0.1, 0.45));
      }
      this.addCrates(g, b, 0);
    } else if (b.type === "kantor") {
      const h = 1.7 + 0.4 * (lvl - 1);
      g.add(this.box(w - 0.2, h, d - 0.2, COLORS.cream, w / 2, h / 2, d / 2));
      g.add(this.box(w + 0.15, 0.12, d + 0.15, COLORS.orange, w / 2, h + 0.06, d / 2));
      // window grid (glows at night) + glass band
      for (let ix = 0; ix < 2; ix++) for (let iy = 0; iy < 2; iy++) {
        g.add(this.windowPane(0.34, 0.3, w / 2 - 0.42 + ix * 0.84, 0.75 + iy * 0.55, d - 0.09));
      }
      g.add(this.box(0.55, 0.95, 0.06, COLORS.timberDark, w / 2, 0.48, d - 0.06));
      // sign board above the door
      g.add(this.box(1.2, 0.26, 0.05, 0x14424e, w / 2, 1.18, d - 0.04));
      g.add(this.box(1.05, 0.05, 0.02, 0x7fd8e8, w / 2, 1.18, d - 0.01));
      // steps + planter for a professional frontage
      g.add(this.box(0.9, 0.09, 0.3, 0xb9ac8d, w / 2, 0.045, d + 0.08));
      g.add(this.box(0.4, 0.22, 0.25, 0x5d7d4f, 0.35, 0.11, d - 0.25));
      if (lvl >= 2) {
        // flag pole with waving company flag at level 2+
        g.add(this.box(0.05, 1.6, 0.05, COLORS.steel, w - 0.3, h + 0.8, 0.4, 0.5));
        const flag = new THREE.Mesh(
          new THREE.PlaneGeometry(0.55, 0.34),
          new THREE.MeshStandardMaterial({ color: COLORS.orange, side: THREE.DoubleSide, roughness: 0.9 }),
        );
        flag.position.set(w - 0.02, h + 1.42, 0.4);
        flag.name = "flag";
        g.add(flag);
        this.flags.push(flag);
      }
    }
    g.position.set(b.x, 0, b.z);
    g.userData.buildingId = b.id;
    return g;
  }

  /** Crate stacks that grow with stored cargo (visual bound to real stock). */
  private addCrates(g: THREE.Group, b: Building, baseY: number) {
    const stack = new THREE.Group();
    stack.name = "crates";
    const def = BUILDINGS[b.type];
    const w = b.rot === 1 ? def.d : def.w;
    void w;
    const crateGeo = new THREE.BoxGeometry(0.32, 0.24, 0.32);
    const crateMat = this.mat(COLORS.timber, 1);
    const coldMat = this.mat(0xbfd9de, 1);
    for (let i = 0; i < 12; i++) {
      const c = new THREE.Mesh(crateGeo, b.type === "gudang_pendingin" ? coldMat : crateMat);
      const col = i % 4, row = Math.floor(i / 4);
      c.position.set(0.35 + col * 0.36, baseY + 0.12 + (i >= 8 ? 0.25 : 0), 0.35 + row * 0.36);
      if (b.type === "dermaga") c.position.x = 0.3 + col * 0.36;
      c.castShadow = true;
      stack.add(c);
    }
    g.add(stack);
  }

  private syncCrates(b: Building) {
    const g = this.buildingMeshes.get(b.id);
    if (!g) return;
    const stack = g.getObjectByName("crates");
    if (!stack) return;
    const cap = capacityOf(b);
    const ratio = cap > 0 ? Math.min(1, totalStock(b) / cap) : 0;
    const show = Math.round(ratio * stack.children.length);
    stack.children.forEach((c, i) => { c.visible = i < show; });
  }

  /** Status lamp color from the building's real operating state. */
  private statusMaterial(b: Building): THREE.Material {
    const cap = capacityOf(b);
    const full = cap > 0 && totalStock(b) >= cap * 0.97;
    if (b.workers === 0 && BUILDINGS[b.type].maxWorkers > 0) return MAT_STATUS_BAD;
    if (full) return MAT_STATUS_WARN;
    if (b.type === "pabrik" && b.stockFresh < 2) return MAT_STATUS_WARN;
    return MAT_STATUS_OK;
  }

  // ---------------- agents ----------------
  private workerMesh(): THREE.Group {
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.42, 7), this.mat(COLORS.orange));
    body.position.y = 0.42;
    body.castShadow = true;
    body.name = "body";
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 8), this.mat(0xe8b98a));
    head.position.y = 0.74;
    const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 8), this.mat(0xf5d020));
    hat.position.y = 0.83;
    // simple arms that swing while walking
    const armGeo = new THREE.BoxGeometry(0.05, 0.3, 0.05);
    const armMat = this.mat(0xd96f24);
    const armL = new THREE.Mesh(armGeo, armMat);
    armL.position.set(-0.16, 0.5, 0);
    armL.name = "armL";
    const armR = new THREE.Mesh(armGeo, armMat);
    armR.position.set(0.16, 0.5, 0);
    armR.name = "armR";
    const crate = this.box(0.3, 0.24, 0.3, COLORS.timber, 0, 0.52, 0.24);
    crate.name = "carryCrate";
    crate.visible = false;
    g.add(body, head, hat, armL, armR, crate);
    return g;
  }

  private truckMesh(): THREE.Group {
    const g = new THREE.Group();
    const cab = this.box(0.55, 0.5, 0.62, COLORS.orange, 0, 0.45, 0.62);
    const windshield = this.box(0.5, 0.22, 0.04, 0x7fb6c9, 0, 0.58, 0.94, 0.3);
    const bed = this.box(1.15, 0.55, 0.66, 0xd9cfb4, 0, 0.5, -0.28);
    const crates = this.box(1.0, 0.34, 0.55, COLORS.timber, 0, 0.95, -0.28);
    crates.name = "truckCrates";
    crates.visible = false;
    g.add(cab, windshield, bed, crates);
    const wheelGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.08, 10);
    const wheelMat = this.mat(0x2c2c2c, 1);
    for (const [wx = 0, wz = 0] of [[-0.3, 0.6], [0.3, 0.6], [-0.3, -0.55], [0.3, -0.55]]) {
      const wh = new THREE.Mesh(wheelGeo, wheelMat);
      wh.rotation.z = Math.PI / 2;
      wh.position.set(wx, 0.14, wz);
      wh.name = "wheel";
      g.add(wh);
    }
    return g;
  }

  private boatMesh(): THREE.Group {
    const g = new THREE.Group();
    const hull = this.box(1.7, 0.42, 0.72, 0x3f7fbf, 0, 0.25, 0);
    const stripeB = this.box(1.72, 0.09, 0.74, 0xf3e9d2, 0, 0.42, 0);
    stripeB.castShadow = false;
    const bow = new THREE.Mesh(new THREE.ConeGeometry(0.36, 0.7, 4), this.mat(0x3f7fbf));
    bow.rotation.z = -Math.PI / 2;
    bow.rotation.y = Math.PI / 4;
    bow.position.set(1.15, 0.25, 0);
    const cabin = this.box(0.5, 0.45, 0.5, COLORS.cream, -0.3, 0.68, 0);
    const roofB = this.box(0.6, 0.07, 0.6, COLORS.terracotta, -0.3, 0.94, 0);
    // mast + boom, typical of a small fishing boat
    const mast = this.box(0.05, 0.85, 0.05, COLORS.timberDark, 0.15, 1.0, 0);
    const crates = this.box(0.55, 0.3, 0.5, COLORS.timber, 0.42, 0.6, 0);
    crates.name = "boatCrates";
    // wake foam trailing the stern while moving (tapered, not a rectangle)
    const wakeGeo = new THREE.PlaneGeometry(1.5, 0.85);
    {
      const wp = wakeGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < wp.count; i++) {
        if (wp.getX(i) < 0) wp.setY(i, wp.getY(i) * 0.3); // narrow far end
      }
    }
    const wake = new THREE.Mesh(
      wakeGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.2, depthWrite: false }),
    );
    wake.rotation.x = -Math.PI / 2;
    wake.position.set(-1.55, 0.03, 0);
    wake.name = "wake";
    g.add(hull, stripeB, bow, cabin, roofB, mast, crates, wake);
    return g;
  }

  // ---------------- effects ----------------
  private spawnRing(x: number, z: number, color: number) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.6, 28),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.09, z);
    this.scene.add(mesh);
    this.rings.push({ mesh, life: 0, max: 0.9 });
  }

  private spawnDust(x: number, y: number, z: number, n: number) {
    for (let i = 0; i < n; i++) {
      const puff = new THREE.Mesh(
        new THREE.SphereGeometry(0.16 + rand(this.time * 100 + i) * 0.12, 7, 7),
        new THREE.MeshStandardMaterial({ color: 0xd8c9a3, transparent: true, opacity: 0.6, roughness: 1 }),
      );
      puff.position.set(x + (rand(i + 5) - 0.5) * 1.4, y + rand(i + 9) * 0.3, z + (rand(i + 13) - 0.5) * 1.4);
      this.scene.add(puff);
      this.smoke.push({ mesh: puff, life: 0, max: 1.1, tan: true });
    }
  }

  // ---------------- water ripples (pier posts & boats) ----------------
  private spawnRipple(x: number, z: number, scale = 1) {
    if (this.ripples.length >= 44) return;
    const mesh = new THREE.Mesh(
      this.rippleGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false, side: THREE.DoubleSide }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.17, z);
    mesh.renderOrder = 2;
    this.scene.add(mesh);
    this.ripples.push({ mesh, life: 0, max: 2.4, scale });
  }

  /** Expanding foam rings where the water meets structure: pier posts and
   *  boat hulls. Spawned on a slow timer from real building/boat state. */
  private updateRipples(state: GameState, dtReal: number) {
    for (const r of [...this.ripples]) {
      r.life += dtReal;
      const k = r.life / r.max;
      if (k >= 1) {
        this.scene.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        this.ripples.splice(this.ripples.indexOf(r), 1);
        continue;
      }
      const s = (0.35 + k * 1.9) * r.scale;
      r.mesh.scale.set(s, s, s);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - k) * (0.4 + 0.6 * Math.min(1, k * 4));
    }
    this.rippleTimer -= dtReal;
    if (this.rippleTimer > 0) return;
    this.rippleTimer = 0.38;
    // pier posts: pick a real dermaga, ripple at one of its water-side posts
    const dermagas = state.buildings.filter((b) => b.type === "dermaga");
    if (dermagas.length) {
      const b = dermagas[Math.floor(Math.random() * dermagas.length)]!;
      const def = BUILDINGS.dermaga;
      const w = b.rot === 1 ? def.d : def.w;
      const d = b.rot === 1 ? def.w : def.d;
      const posts: [number, number][] = [];
      for (let px = 0.3; px < w; px += 0.9) for (let pz = 0.3; pz < d; pz += 1.2) {
        if (b.x + px < SEA_COLS + 0.15) posts.push([b.x + px, b.z + pz]);
      }
      const pick = posts.length ? posts[Math.floor(Math.random() * posts.length)]! : null;
      if (pick) this.spawnRipple(pick[0], pick[1], 0.8);
      else this.spawnRipple(b.x + 0.3, b.z + d / 2, 0.8);
    }
    // boats: stern ripple while moving, gentle hull ripple while docked
    for (const boat of state.boats) {
      const moving = boat.state === "arriving" || boat.state === "leaving";
      if (moving) {
        const dir = boat.state === "leaving" ? 1 : -1; // stern trails the heading
        this.spawnRipple(boat.x + dir * 1.25, boat.z + (Math.random() - 0.5) * 0.3, 1.15);
      } else if (Math.random() < 0.5) {
        this.spawnRipple(boat.x + (Math.random() - 0.5) * 1.2, boat.z + 0.55, 0.9);
      }
    }
  }

  // ---------------- per-frame sync ----------------
  render(state: GameState, dtReal: number) {
    if (this.disposed) return;
    this.time += dtReal;

    // camera keys drive the goal; current values ease toward it
    const panSpeed = 16 * dtReal * (this.goalDist / 30);
    const sin = Math.sin(this.goalYaw), cos = Math.cos(this.goalYaw);
    let mx = 0, mz = 0;
    if (this.keys.has("w") || this.keys.has("arrowup")) { mx += -sin; mz += -cos; }
    if (this.keys.has("s") || this.keys.has("arrowdown")) { mx += sin; mz += cos; }
    if (this.keys.has("a") || this.keys.has("arrowleft")) { mx += -cos; mz += sin; }
    if (this.keys.has("d") || this.keys.has("arrowright")) { mx += cos; mz += -sin; }
    if (mx || mz) {
      const len = Math.hypot(mx, mz) || 1;
      this.goalTarget.x = THREE.MathUtils.clamp(this.goalTarget.x + (mx / len) * panSpeed, 2, COLS - 2);
      this.goalTarget.z = THREE.MathUtils.clamp(this.goalTarget.z + (mz / len) * panSpeed, 1, ROWS - 1);
    }
    if (this.keys.has("q")) this.goalYaw += dtReal * 1.4;
    if (this.keys.has("e")) this.goalYaw -= dtReal * 1.4;

    const ease = 1 - Math.exp(-dtReal * 5.5);
    this.camTarget.lerp(this.goalTarget, ease);
    this.camDist += (this.goalDist - this.camDist) * (1 - Math.exp(-dtReal * 6));
    let yawDiff = this.goalYaw - this.camYaw;
    yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
    this.camYaw += yawDiff * (1 - Math.exp(-dtReal * 7));

    const cx = this.camTarget.x + Math.sin(this.camYaw) * Math.cos(this.camPitch) * this.camDist;
    const cz = this.camTarget.z + Math.cos(this.camYaw) * Math.cos(this.camPitch) * this.camDist;
    const cy = Math.max(4, Math.sin(this.camPitch) * this.camDist);
    this.camera.position.set(cx, cy, cz);
    this.camera.lookAt(this.camTarget.x, 0, this.camTarget.z);

    // day / night + weather lighting
    const sunAngle = ((state.hour - 6) / 12) * Math.PI; // 6h sunrise, 18h sunset
    const elev = Math.sin(sunAngle);
    const dayness = THREE.MathUtils.clamp(elev * 1.45, 0, 1);
    const nightness = 1 - dayness;
    const weatherDim = state.weather === "cerah" ? 1 : state.weather === "mendung" ? 0.7 : 0.52;
    const dusk = THREE.MathUtils.clamp(1 - Math.abs(elev) * 2.4, 0, 1) * (elev > -0.15 ? 1 : 0);
    this.sun.position.set(Math.cos(sunAngle) * 40, 14 + elev * 36, 18);
    this.sun.target.position.set(COLS / 2, 0, ROWS / 2);
    if (!this.sun.target.parent) this.scene.add(this.sun.target);
    this.sun.intensity = (0.35 + dayness * 2.3) * weatherDim + nightness * 0.12;
    this.sun.color.setHSL(0.09 + dayness * 0.03, 0.55 - dayness * 0.2, 0.6 + dayness * 0.18);
    this.hemi.intensity = (0.45 + dayness * 0.55) * (state.weather === "hujan" ? 0.8 : 1);
    const skyDay = new THREE.Color(0x9fd4e8);
    const skyDusk = new THREE.Color(0xf2a65e);
    const skyNight = new THREE.Color(0x122539);
    const skyGray = new THREE.Color(0x8fa5ad);
    const sky = skyNight.clone().lerp(skyDay, Math.max(0.1, dayness));
    sky.lerp(skyDusk, dusk * 0.45);
    if (state.weather !== "cerah") sky.lerp(skyGray, state.weather === "hujan" ? 0.55 : 0.35);
    this.scene.background = sky;
    const fog = this.scene.fog as THREE.Fog;
    fog.color.copy(sky);
    fog.near = state.weather === "hujan" ? 42 : 70;
    fog.far = state.weather === "hujan" ? 105 : 160;
    this.waterUniforms.uFogColor.value.copy(sky);
    this.waterUniforms.uFogNear.value = fog.near;
    this.waterUniforms.uFogFar.value = fog.far;

    // water: drive the sea shader (waves live on the GPU now)
    const chop = state.weather === "hujan" ? 1.7 : state.weather === "mendung" ? 1.25 : 1;
    this.waterUniforms.uTime.value = this.time;
    this.waterUniforms.uChop.value = chop;
    this.waterUniforms.uDay.value = dayness;
    this.waterUniforms.uSunDir.value.copy(this.sun.position).normalize();
    this.waterUniforms.uSunI.value = (dayness * 1.15 + 0.04) * weatherDim;
    this.updateRipples(state, dtReal);

    // buoys bob and tilt with the swell
    for (const buoy of this.buoys) {
      const ph = buoy.userData.phase as number;
      buoy.position.y = 0.12 + Math.sin(this.time * 1.3 + ph) * 0.05 * chop;
      buoy.rotation.x = Math.sin(this.time * 1.1 + ph) * 0.09;
      buoy.rotation.z = Math.cos(this.time * 0.9 + ph) * 0.09;
    }

    // gulls: circling flight with a gentle wing flap (scale pulse)
    for (const g of this.gulls) {
      const ph = g.userData.phase as number;
      const r = g.userData.radius as number;
      const h = g.userData.height as number;
      const a = this.time * 0.14 + ph;
      g.position.set(10 + Math.cos(a) * r, h + Math.sin(this.time * 0.7 + ph) * 0.5, 9 + Math.sin(a) * r * 0.7);
      g.rotation.y = -a - Math.PI / 2;
      g.rotation.z = Math.sin(this.time * 2.2 + ph) * 0.18;
      const wings = g.getObjectByName("wings");
      if (wings) wings.scale.y = 1 + Math.sin(this.time * 6 + ph) * 0.35;
    }

    // kantor flags wave
    this.flags.forEach((f, i) => {
      f.rotation.y = Math.sin(this.time * 3.2 + i * 1.3) * 0.35;
      f.scale.x = 1 + Math.sin(this.time * 4.5 + i) * 0.08;
    });

    // rain
    if (state.weather === "hujan") {
      if (!this.rain) {
        const n = 900;
        const arr = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
          arr[i * 3] = Math.random() * COLS;
          arr[i * 3 + 1] = Math.random() * 14;
          arr[i * 3 + 2] = Math.random() * ROWS;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(arr, 3));
        this.rain = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xafc8d8, size: 0.09, transparent: true, opacity: 0.7 }));
        this.scene.add(this.rain);
      }
      const rp = this.rain.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < rp.count; i++) {
        let y = rp.getY(i) - dtReal * 11;
        if (y < 0) y = 13 + Math.random();
        rp.setY(i, y);
      }
      rp.needsUpdate = true;
      this.rain.visible = true;
    } else if (this.rain) {
      this.rain.visible = false;
    }

    this.syncBuildings(state, nightness);
    this.syncAgents(state);
    this.updateEffects(dtReal);
    this.renderer.render(this.scene, this.camera);
  }

  private updateEffects(dtReal: number) {
    for (const s of [...this.smoke]) {
      s.life += dtReal;
      if (s.tan) {
        s.mesh.position.y += dtReal * 0.5;
        s.mesh.position.x += dtReal * 0.2;
      } else {
        s.mesh.position.y += dtReal * 1.1;
        s.mesh.position.x += dtReal * 0.35;
      }
      const k = s.life / s.max;
      s.mesh.scale.setScalar(1 + k * (s.tan ? 1.4 : 2.2));
      (s.mesh.material as THREE.MeshStandardMaterial).opacity = (s.tan ? 0.6 : 0.55) * (1 - k);
      if (s.life >= s.max) {
        this.scene.remove(s.mesh);
        (s.mesh.material as THREE.Material).dispose();
        this.smoke.splice(this.smoke.indexOf(s), 1);
      }
    }
    for (const r of [...this.rings]) {
      r.life += dtReal;
      const k = r.life / r.max;
      r.mesh.scale.setScalar(0.6 + k * 2.6);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - k);
      if (r.life >= r.max) {
        this.scene.remove(r.mesh);
        (r.mesh.material as THREE.Material).dispose();
        this.rings.splice(this.rings.indexOf(r), 1);
      }
    }
  }

  private syncBuildings(state: GameState, nightness: number) {
    const seen = new Set<number>();
    for (const b of state.buildings) {
      seen.add(b.id);
      let g = this.buildingMeshes.get(b.id);
      const sig = `${b.level}-${b.rot}`;
      if (!g || g.userData.sig !== sig) {
        const prevLevel = this.buildingLevels.get(b.id);
        if (g) {
          const old = g;
          this.flags = this.flags.filter((f) => {
            let p: THREE.Object3D | null = f;
            while (p) { if (p === old) return false; p = p.parent; }
            return true;
          });
          this.buildingGroup.remove(g);
        }
        g = this.buildMesh(b);
        g.userData.sig = sig;
        g.userData.bornAt = this.time;
        this.buildingMeshes.set(b.id, g);
        this.buildingGroup.add(g);
        this.buildingLevels.set(b.id, b.level);
        const c = centerOf(b);
        if (prevLevel !== undefined && prevLevel !== b.level) {
          // upgrade: ring flash + dust at the building base
          this.spawnRing(c.x, c.z, 0xffd34d);
          this.spawnDust(c.x, 0.4, c.z, 4);
        } else if (prevLevel === undefined && this.time > 2) {
          // freshly placed building: completion ring + dust
          this.spawnRing(c.x, c.z, 0x51d88a);
          this.spawnDust(c.x, 0.3, c.z, 3);
        }
      }
      // construction pop-in animation
      const bornAt = (g.userData.bornAt as number | undefined) ?? 0;
      const age = this.time - bornAt;
      if (age < 0.55) {
        const k = Math.max(0.05, easeOutBack(Math.min(1, age / 0.55)));
        g.scale.set(k, k, k);
      } else if (g.scale.x !== 1) {
        g.scale.set(1, 1, 1);
      }
      this.syncCrates(b);
      // state-bound materials: lamps, windows, status lights, fans
      const status = this.statusMaterial(b);
      const operating = b.type === "gudang_pendingin"
        ? b.workers > 0
        : b.type === "pabrik"
          ? b.workers > 0 && b.stockFresh >= 2
          : true;
      g.traverse((o) => {
        if (o.name === "lampBulb") {
          (o as THREE.Mesh).material = nightness > 0.4 ? MAT_LAMP_ON : MAT_LAMP_OFF;
        } else if (o.name === "winGlow") {
          (o as THREE.Mesh).material = nightness > 0.4 ? MAT_WIN_NIGHT : MAT_WIN_DAY;
        } else if (o.name === "statusLight") {
          (o as THREE.Mesh).material = status;
        } else if (o.name === "fanDisc" && operating) {
          o.rotation.y += 0.3;
        }
      });
    }
    for (const [id, g] of [...this.buildingMeshes]) {
      if (!seen.has(id)) {
        this.buildingGroup.remove(g);
        this.buildingMeshes.delete(id);
        this.buildingLevels.delete(id);
        // drop any flag references owned by the removed mesh
        this.flags = this.flags.filter((f) => {
          let p: THREE.Object3D | null = f;
          while (p) { if (p === g) return false; p = p.parent; }
          return true;
        });
      }
    }
    // pier lights pooled
    const wantLights = nightness > 0.4 ? Math.min(4, state.buildings.filter((b) => b.type === "dermaga").length * 2) : 0;
    while (this.lampLights.length < wantLights) {
      const l = new THREE.PointLight(0xffc873, 6, 7, 1.6);
      this.lampLights.push(l);
      this.scene.add(l);
    }
    this.lampLights.forEach((l, i) => { l.visible = i < wantLights; });
    const dermagas = state.buildings.filter((b) => b.type === "dermaga");
    this.lampLights.forEach((l, i) => {
      const d = dermagas[Math.floor(i / 2) % Math.max(1, dermagas.length)];
      if (!d) return;
      l.position.set(d.x + 0.35, 1.8, i % 2 === 0 ? d.z + 0.4 : d.z + BUILDINGS.dermaga.d - 0.4);
    });

    // factory smoke: only while processing (has fresh stock and workers)
    const factory = state.buildings.find((b) => b.type === "pabrik" && b.stockFresh >= 1 && b.workers > 0);
    if (factory && Math.random() < 0.35) {
      const g = this.buildingMeshes.get(factory.id);
      const chim = g?.getObjectByName("chimney");
      if (chim) {
        const wp = new THREE.Vector3();
        chim.getWorldPosition(wp);
        const puff = new THREE.Mesh(
          new THREE.SphereGeometry(0.22, 7, 7),
          new THREE.MeshStandardMaterial({ color: 0xd8d8d8, transparent: true, opacity: 0.55, roughness: 1 }),
        );
        puff.position.copy(wp).y += 0.9;
        this.scene.add(puff);
        this.smoke.push({ mesh: puff, life: 0, max: 2.4, tan: false });
      }
    }
  }

  private syncAgents(state: GameState) {
    const seenW = new Set<number>();
    for (const w of state.workers) {
      seenW.add(w.id);
      let m = this.workerMeshes.get(w.id);
      if (!m) { m = this.workerMesh(); this.workerMeshes.set(w.id, m); this.agentGroup.add(m); }
      m.position.set(w.x, 0, w.z);
      const moving = w.path.length > 0;
      m.position.y = moving ? Math.abs(Math.sin(this.time * 11 + w.id)) * 0.05 : 0;
      if (w.path.length) {
        const n = w.path[0]!;
        m.rotation.y = Math.atan2(n.x + 0.5 - w.x, n.z + 0.5 - w.z);
      }
      // arm swing while walking; arms tuck in when carrying a crate
      const swing = moving ? Math.sin(this.time * 11 + w.id) * 0.55 : 0;
      const armL = m.getObjectByName("armL");
      const armR = m.getObjectByName("armR");
      if (armL && armR) {
        if (w.cargo > 0) { armL.rotation.x = -1.15; armR.rotation.x = -1.15; }
        else { armL.rotation.x = swing; armR.rotation.x = -swing; }
      }
      const body = m.getObjectByName("body");
      if (body) body.rotation.x = w.cargo > 0 ? 0.12 : 0;
      const crate = m.getObjectByName("carryCrate");
      if (crate) crate.visible = w.cargo > 0;
      m.visible = true;
    }
    for (const [id, m] of [...this.workerMeshes]) {
      if (!seenW.has(id)) { this.agentGroup.remove(m); this.workerMeshes.delete(id); }
    }

    const seenT = new Set<number>();
    for (const t of state.trucks) {
      seenT.add(t.id);
      let m = this.truckMeshes.get(t.id);
      if (!m) { m = this.truckMesh(); this.truckMeshes.set(t.id, m); this.agentGroup.add(m); }
      m.position.set(t.x, 0, t.z);
      const moving = t.path.length > 0;
      if (t.path.length) {
        const n = t.path[0]!;
        m.rotation.y = Math.atan2(n.x + 0.5 - t.x, n.z + 0.5 - t.z);
      }
      if (moving) {
        m.traverse((o) => { if (o.name === "wheel") o.rotation.x += 0.35; });
        m.position.y = Math.abs(Math.sin(this.time * 16 + t.id)) * 0.012; // engine vibration
      }
      const crates = m.getObjectByName("truckCrates");
      if (crates) crates.visible = t.cargo > 0;
    }
    for (const [id, m] of [...this.truckMeshes]) {
      if (!seenT.has(id)) { this.agentGroup.remove(m); this.truckMeshes.delete(id); }
    }

    const seenB = new Set<number>();
    for (const b of state.boats) {
      seenB.add(b.id);
      let m = this.boatMeshes.get(b.id);
      if (!m) { m = this.boatMesh(); this.boatMeshes.set(b.id, m); this.agentGroup.add(m); }
      m.position.set(b.x, 0.1 + Math.sin(b.bob) * 0.05, b.z);
      m.rotation.z = Math.sin(b.bob * 0.8) * 0.03;
      m.rotation.y = b.state === "leaving" ? Math.PI : 0;
      const crates = m.getObjectByName("boatCrates");
      if (crates) crates.visible = b.cargo > 0.5;
      const wake = m.getObjectByName("wake");
      if (wake) {
        const moving = b.state === "arriving" || b.state === "leaving";
        wake.visible = moving;
        if (moving) {
          const s = 0.85 + Math.sin(this.time * 7 + b.id) * 0.15;
          wake.scale.set(s, 1, 1);
        }
      }
      // horn moment: boat reaches the dock and starts unloading
      const prev = this.boatStates.get(b.id);
      if (prev && prev !== "unloading" && b.state === "unloading") this.onBoatDock?.();
      this.boatStates.set(b.id, b.state);
    }
    for (const [id, m] of [...this.boatMeshes]) {
      if (!seenB.has(id)) { this.agentGroup.remove(m); this.boatMeshes.delete(id); this.boatStates.delete(id); }
    }
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
