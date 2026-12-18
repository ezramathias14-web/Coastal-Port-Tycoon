// Coastal Port Tycoon — simulation engine (pure logic, no rendering).
//
// World: a 26 x 18 tile grid. Columns 0..6 are sea, column 7 is the beach,
// columns 8..25 are buildable land. The production chain is:
//
//   Perahu nelayan -> Dermaga -> Gudang Pendingin -> Pabrik -> Pasar -> Konsumen
//                     \------------> Pasar (ikan segar, harga lebih rendah)
//
// Workers are hired per building and physically walk (grid BFS, buildings
// block) to fetch cargo from the upstream building; trucks haul in bulk
// along roads. Everything is tick-based and independent of frame rate.

export const COLS = 26;
export const ROWS = 18;
export const SEA_COLS = 7; // columns 0..6 are water
export const DAY_SECONDS = 150; // one game day at 1x speed, in real seconds

export type BuildingType =
  | "dermaga"
  | "gudang_pendingin"
  | "pasar"
  | "pabrik"
  | "gudang_umum"
  | "kantor"
  | "jalan";

export type Weather = "cerah" | "mendung" | "hujan";

export interface BuildingDef {
  type: BuildingType;
  name: string;
  desc: string;
  w: number;
  d: number;
  cost: number;
  upkeep: number; // per day
  capacity: number; // cargo units, level 1 (0 = no cargo)
  maxWorkers: number;
  unlockStage: number;
  needsShore?: boolean;
}

export const BUILDINGS: Record<BuildingType, BuildingDef> = {
  dermaga: {
    type: "dermaga", name: "Dermaga Nelayan",
    desc: "Perahu nelayan sandar dan membongkar ikan segar di sini. Menghasilkan biaya sandar.",
    w: 2, d: 3, cost: 18000000, upkeep: 90000, capacity: 60, maxWorkers: 6, unlockStage: 1, needsShore: true,
  },
  gudang_pendingin: {
    type: "gudang_pendingin", name: "Gudang Pendingin",
    desc: "Menyimpan ikan segar tetap dingin. Pekerja mengangkut ikan dari dermaga ke sini.",
    w: 3, d: 2, cost: 14000000, upkeep: 70000, capacity: 120, maxWorkers: 6, unlockStage: 1,
  },
  pasar: {
    type: "pasar", name: "Pasar Ikan",
    desc: "Menjual ikan segar dan ikan olahan ke warga. Pendapatan mengikuti permintaan harian.",
    w: 3, d: 2, cost: 12000000, upkeep: 60000, capacity: 50, maxWorkers: 6, unlockStage: 1,
  },
  pabrik: {
    type: "pabrik", name: "Pabrik Pengolahan Ikan",
    desc: "Mengolah ikan segar menjadi ikan olahan bernilai jual lebih tinggi. Butuh stok dan pekerja.",
    w: 3, d: 3, cost: 26000000, upkeep: 140000, capacity: 80, maxWorkers: 8, unlockStage: 2,
  },
  gudang_umum: {
    type: "gudang_umum", name: "Gudang Umum",
    desc: "Penyimpanan besar untuk ikan olahan dan basis truk pengangkut.",
    w: 3, d: 2, cost: 16000000, upkeep: 80000, capacity: 160, maxWorkers: 6, unlockStage: 3,
  },
  kantor: {
    type: "kantor", name: "Kantor Administrasi",
    desc: "Mengelola kontrak dan perizinan. Menaikkan harga jual pasar sebesar 10%.",
    w: 2, d: 2, cost: 15000000, upkeep: 110000, capacity: 0, maxWorkers: 0, unlockStage: 3,
  },
  jalan: {
    type: "jalan", name: "Jalan",
    desc: "Truk hanya berjalan di jalan. Pekerja juga bergerak lebih cepat di atasnya.",
    w: 1, d: 1, cost: 350000, upkeep: 2000, capacity: 0, maxWorkers: 0, unlockStage: 1,
  },
};

export const BUILD_ORDER: BuildingType[] = [
  "dermaga", "gudang_pendingin", "pasar", "pabrik", "gudang_umum", "kantor", "jalan",
];

export interface StageDef {
  stage: number;
  name: string;
  needRevenue: number;
  needBuildings: number;
  note: string;
}

export const STAGES: StageDef[] = [
  { stage: 1, name: "Pelabuhan Kecil", needRevenue: 0, needBuildings: 0, note: "Dermaga, gudang pendingin, dan pasar ikan tersedia." },
  { stage: 2, name: "Usaha Berkembang", needRevenue: 6000000, needBuildings: 3, note: "Membuka Pabrik Pengolahan Ikan." },
  { stage: 3, name: "Pelabuhan Komersial", needRevenue: 20000000, needBuildings: 5, note: "Membuka Gudang Umum, Kantor Administrasi, dan truk pengangkut." },
  { stage: 4, name: "Pelabuhan Industri", needRevenue: 55000000, needBuildings: 8, note: "Kontrak dagang besar: permintaan pasar naik 25%." },
  { stage: 5, name: "Pusat Perdagangan Regional", needRevenue: 120000000, needBuildings: 12, note: "Permintaan pasar naik lagi 25%. Pelabuhanmu menjadi pusat dagang kawasan." },
];

export const PRICE_FRESH = 52000; // Rp per unit ikan segar di pasar
export const PRICE_PROCESSED = 118000; // Rp per unit ikan olahan di pasar
export const DOCK_FEE = 450000; // biaya sandar per perahu
export const WORKER_WAGE = 85000; // per pekerja per hari
export const WORKER_CARRY = 5; // unit per trip
export const TRUCK_COST = 22000000;
export const TRUCK_CAPACITY = 25;
export const TRUCK_UPKEEP = 45000; // per truk per hari
export const PROCESS_NEED = 2; // ikan segar per 1 ikan olahan... actually 2 -> 1 keeps value density

let uid = 1;
export const nextId = () => uid++;
export function syncUid(n: number) { uid = Math.max(uid, n + 1); }

export interface Building {
  id: number;
  type: BuildingType;
  x: number;
  z: number;
  rot: 0 | 1;
  level: number;
  workers: number;
  stockFresh: number;
  stockProcessed: number;
  builtDay: number;
}

export interface WorkerAgent {
  id: number;
  homeId: number;
  // tile position (float, tile units)
  x: number;
  z: number;
  path: { x: number; z: number }[];
  state: "idle" | "toSource" | "loading" | "toHome" | "unloading" | "rest";
  cargo: number;
  cargoKind: "fresh" | "processed";
  sourceId: number;
  wait: number;
  idleAt: number; // tile where the worker stands while working at home
}

export interface TruckAgent {
  id: number;
  x: number;
  z: number;
  path: { x: number; z: number }[];
  state: "idle" | "toSource" | "loading" | "toDest" | "unloading";
  cargo: number;
  cargoKind: "fresh" | "processed";
  sourceId: number;
  destId: number;
  wait: number;
  parkX: number;
  parkZ: number;
}

export interface BoatAgent {
  id: number;
  x: number; // world tile coords (float), sea area
  z: number;
  state: "arriving" | "unloading" | "leaving" | "waiting";
  cargo: number;
  dermagaId: number;
  bob: number;
}

export interface Notification {
  id: number;
  text: string;
  kind: "info" | "warn" | "good";
  at: number;
}

export interface DayReport {
  day: number;
  salesFresh: number;
  salesProcessed: number;
  dockFees: number;
  wages: number;
  upkeep: number;
  net: number;
}

export interface GameState {
  version: number;
  money: number;
  day: number;
  hour: number; // 0..24 float
  weather: Weather;
  demand: number; // today's demand multiplier 0.7..1.3
  buildings: Building[];
  workers: WorkerAgent[];
  trucks: TruckAgent[];
  truckCount: number;
  boats: BoatAgent[];
  nextBoatIn: number; // game-hours until next boat spawn attempt
  totalRevenue: number;
  totalSold: number;
  stage: number;
  today: { salesFresh: number; salesProcessed: number; dockFees: number };
  lastReport: DayReport | null;
  notifications: Notification[];
  tutorialStep: number; // -1 = done/skipped
  gameOver: boolean;
  bankruptWarned: boolean;
  startedAt: number;
}

export function capacityOf(b: Building): number {
  const base = BUILDINGS[b.type].capacity;
  return Math.round(base * (1 + 0.6 * (b.level - 1)));
}

export function totalStock(b: Building): number {
  return b.stockFresh + b.stockProcessed;
}

export function buildingAt(state: GameState, x: number, z: number): Building | null {
  for (const b of state.buildings) {
    const def = BUILDINGS[b.type];
    const w = b.rot === 1 ? def.d : def.w;
    const d = b.rot === 1 ? def.w : def.d;
    if (x >= b.x && x < b.x + w && z >= b.z && z < b.z + d) return b;
  }
  return null;
}

export function footprint(b: { type: BuildingType; x: number; z: number; rot: 0 | 1 }): { x: number; z: number }[] {
  const def = BUILDINGS[b.type];
  const w = b.rot === 1 ? def.d : def.w;
  const d = b.rot === 1 ? def.w : def.d;
  const tiles: { x: number; z: number }[] = [];
  for (let dx = 0; dx < w; dx++) for (let dz = 0; dz < d; dz++) tiles.push({ x: b.x + dx, z: b.z + dz });
  return tiles;
}

export function canPlace(state: GameState, type: BuildingType, x: number, z: number, rot: 0 | 1): boolean {
  const def = BUILDINGS[type];
  const tiles = footprint({ type, x, z, rot });
  for (const t of tiles) {
    if (t.x < 0 || t.z < 0 || t.x >= COLS || t.z >= ROWS) return false;
    const isSea = t.x < SEA_COLS;
    if (def.needsShore) {
      // Dermaga must straddle the shoreline: at least one sea tile and one land tile.
      // handled below
    } else if (type === "jalan") {
      if (isSea) return false;
    } else {
      if (isSea) return false;
    }
    if (buildingAt(state, t.x, t.z)) return false;
  }
  if (def.needsShore) {
    const hasSea = tiles.some((t) => t.x < SEA_COLS);
    const hasLand = tiles.some((t) => t.x >= SEA_COLS);
    if (!hasSea || !hasLand) return false;
  }
  return true;
}

function isWalkable(state: GameState, x: number, z: number, ignoreId = -1): boolean {
  if (x < SEA_COLS || x >= COLS || z < 0 || z >= ROWS) return false;
  const b = buildingAt(state, x, z);
  if (!b) return true;
  if (b.id === ignoreId) return true;
  return b.type === "jalan";
}

function isRoad(state: GameState, x: number, z: number): boolean {
  const b = buildingAt(state, x, z);
  return !!b && b.type === "jalan";
}

/** BFS path on the land grid. Returns tile list excluding the start tile. */
export function findPath(
  state: GameState,
  sx: number, sz: number, tx: number, tz: number, roadsOnly = false,
): { x: number; z: number }[] | null {
  if (sx === tx && sz === tz) return [];
  const key = (x: number, z: number) => z * COLS + x;
  const prev = new Map<number, number>();
  const seen = new Set<number>([key(sx, sz)]);
  const queue: { x: number; z: number }[] = [{ x: sx, z: sz }];
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const [dx, dz] of dirs) {
      const nx = cur.x + dx!, nz = cur.z + dz!;
      if (nx < 0 || nz < 0 || nx >= COLS || nz >= ROWS) continue;
      const k = key(nx, nz);
      if (seen.has(k)) continue;
      const isTarget = nx === tx && nz === tz;
      if (!isTarget) {
        if (roadsOnly ? !isRoad(state, nx, nz) : !isWalkable(state, nx, nz)) continue;
      }
      seen.add(k);
      prev.set(k, key(cur.x, cur.z));
      if (isTarget) {
        const path: { x: number; z: number }[] = [];
        let ck = k;
        while (ck !== key(sx, sz)) {
          path.push({ x: ck % COLS, z: Math.floor(ck / COLS) });
          ck = prev.get(ck)!;
        }
        return path.reverse();
      }
      queue.push({ x: nx, z: nz });
    }
  }
  return null;
}

/** Nearest walkable tile adjacent to a building's footprint edge. */
export function doorTile(state: GameState, b: Building, fromX: number, fromZ: number): { x: number; z: number } | null {
  const tiles = footprint(b);
  let best: { x: number; z: number } | null = null;
  let bestDist = Infinity;
  const cand = new Set<string>();
  for (const t of tiles) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = t.x + dx!, nz = t.z + dz!;
      const k = `${nx},${nz}`;
      if (cand.has(k)) continue;
      cand.add(k);
      if (!isWalkable(state, nx, nz, b.id)) continue;
      const dist = Math.abs(nx - fromX) + Math.abs(nz - fromZ);
      if (dist < bestDist) { bestDist = dist; best = { x: nx, z: nz }; }
    }
  }
  return best;
}

export function centerOf(b: Building): { x: number; z: number } {
  const def = BUILDINGS[b.type];
  const w = b.rot === 1 ? def.d : def.w;
  const d = b.rot === 1 ? def.w : def.d;
  return { x: b.x + w / 2, z: b.z + d / 2 };
}

function notify(state: GameState, text: string, kind: Notification["kind"] = "info") {
  state.notifications.push({ id: nextId(), text, kind, at: Date.now() });
  if (state.notifications.length > 6) state.notifications.splice(0, state.notifications.length - 6);
}

export function newGame(): GameState {
  const s: GameState = {
    version: 1,
    money: 45000000,
    day: 1,
    hour: 7,
    weather: "cerah",
    demand: 1,
    buildings: [],
    workers: [],
    trucks: [],
    truckCount: 0,
    boats: [],
    nextBoatIn: 0.4,
    totalRevenue: 0,
    totalSold: 0,
    stage: 1,
    today: { salesFresh: 0, salesProcessed: 0, dockFees: 0 },
    lastReport: null,
    notifications: [],
    tutorialStep: 0,
    gameOver: false,
    bankruptWarned: false,
    startedAt: Date.now(),
  };
  const dermaga: Building = { id: nextId(), type: "dermaga", x: 6, z: 7, rot: 0, level: 1, workers: 2, stockFresh: 0, stockProcessed: 0, builtDay: 1 };
  const gudang: Building = { id: nextId(), type: "gudang_pendingin", x: 11, z: 7, rot: 0, level: 1, workers: 2, stockFresh: 10, stockProcessed: 0, builtDay: 1 };
  const pasar: Building = { id: nextId(), type: "pasar", x: 17, z: 7, rot: 0, level: 1, workers: 2, stockFresh: 6, stockProcessed: 0, builtDay: 1 };
  s.buildings.push(dermaga, gudang, pasar);
  // starter road linking the three buildings
  for (let x = 9; x <= 20; x++) {
    s.buildings.push({ id: nextId(), type: "jalan", x, z: 10, rot: 0, level: 1, workers: 0, stockFresh: 0, stockProcessed: 0, builtDay: 1 });
  }
  for (const b of [dermaga, gudang, pasar]) syncWorkers(s, b);
  notify(s, "Selamat datang di Pelabuhan Kecil! Perahu pertama segera tiba.", "good");
  return s;
}

export function syncWorkers(state: GameState, b: Building) {
  const mine = state.workers.filter((w) => w.homeId === b.id);
  const c = centerOf(b);
  if (mine.length < b.workers) {
    for (let i = mine.length; i < b.workers; i++) {
      state.workers.push({
        id: nextId(), homeId: b.id,
        x: c.x + (Math.random() - 0.5), z: c.z + 1.6,
        path: [], state: "idle", cargo: 0, cargoKind: "fresh", sourceId: -1, wait: 0,
        idleAt: Math.floor(c.x), 
      });
      const w = state.workers[state.workers.length - 1]!;
      w.idleAt = Math.floor(w.x);
    }
  } else if (mine.length > b.workers) {
    let toRemove = mine.length - b.workers;
    state.workers = state.workers.filter((w) => {
      if (w.homeId === b.id && toRemove > 0 && w.cargo === 0) { toRemove--; return false; }
      return true;
    });
    // if all remaining carry cargo, trim anyway (cargo returns to home stock)
    if (toRemove > 0) {
      state.workers = state.workers.filter((w) => {
        if (w.homeId === b.id && toRemove > 0) {
          if (w.cargoKind === "fresh") b.stockFresh += w.cargo; else b.stockProcessed += w.cargo;
          toRemove--; return false;
        }
        return true;
      });
    }
  }
}

export function totalWorkers(state: GameState): number {
  return state.buildings.reduce((n, b) => n + b.workers, 0);
}

export function dailyUpkeep(state: GameState): number {
  const base = state.buildings.reduce((n, b) => n + BUILDINGS[b.type].upkeep * (1 + 0.5 * (b.level - 1)), 0);
  return Math.round(base) + state.truckCount * TRUCK_UPKEEP;
}

export function priceMult(state: GameState): number {
  let m = 1;
  if (state.buildings.some((b) => b.type === "kantor")) m += 0.1;
  return m;
}

export function demandMult(state: GameState): number {
  let m = state.demand;
  if (state.weather === "mendung") m *= 0.9;
  if (state.weather === "hujan") m *= 0.72;
  if (state.stage >= 4) m *= 1.25;
  if (state.stage >= 5) m *= 1.25;
  return m;
}

// ---------- production chain wiring ----------

interface HaulRoute { fromTypes: BuildingType[]; kind: "fresh" | "processed" }

/** Which upstream buildings feed this building, and what cargo kind. */
function routeFor(b: Building): HaulRoute | null {
  switch (b.type) {
    case "gudang_pendingin": return { fromTypes: ["dermaga"], kind: "fresh" };
    case "pabrik": return { fromTypes: ["gudang_pendingin", "dermaga"], kind: "fresh" };
    case "gudang_umum": return { fromTypes: ["pabrik"], kind: "processed" };
    case "pasar": return null; // pasar pulls both kinds, handled specially
    default: return null;
  }
}

function spaceFor(b: Building, _kind: "fresh" | "processed"): number {
  // capacity is a single shared pool for both cargo kinds
  return capacityOf(b) - totalStock(b);
}

function pickSource(state: GameState, types: BuildingType[], kind: "fresh" | "processed", excludeId: number): Building | null {
  let best: Building | null = null;
  let bestAmt = 0;
  for (const b of state.buildings) {
    if (b.id === excludeId || !types.includes(b.type)) continue;
    const amt = kind === "fresh" ? b.stockFresh : b.stockProcessed;
    if (amt > bestAmt) { bestAmt = amt; best = b; }
  }
  return bestAmt > 0 ? best : null;
}

// ---------- main tick ----------

export interface SimEvents {
  onSale?: () => void;
  onConstruct?: () => void;
  onNotify?: () => void;
}

/**
 * Advance the simulation by dtGameHours (game time). Movement uses the same
 * clock: at 1x, 1 real second = 24/DAY_SECONDS game hours, and agents move
 * in tiles per game-hour so speed multipliers stay consistent.
 */
export function tick(state: GameState, dtHours: number, ev: SimEvents = {}) {
  if (state.gameOver) return;
  const prevHour = state.hour;
  state.hour += dtHours;

  // --- boats ---
  state.nextBoatIn -= dtHours;
  const dermagas = state.buildings.filter((b) => b.type === "dermaga");
  if (state.nextBoatIn <= 0) {
    state.nextBoatIn = 3 + Math.random() * 3.5;
    if (dermagas.length && state.boats.length < 4) {
      const d = dermagas[Math.floor(Math.random() * dermagas.length)]!;
      const c = centerOf(d);
      state.boats.push({
        id: nextId(), x: -3, z: c.z + (Math.random() - 0.5) * 1.5,
        state: "arriving", cargo: 14 + Math.floor(Math.random() * 10),
        dermagaId: d.id, bob: Math.random() * Math.PI * 2,
      });
    }
  }
  updateBoats(state, dtHours);
  updateWorkers(state, dtHours);
  updateTrucks(state, dtHours);
  updateProduction(state, dtHours, ev);

  // --- day rollover ---
  if (state.hour >= 24) {
    state.hour -= 24;
    endOfDay(state);
  } else if (Math.floor(prevHour) !== Math.floor(state.hour)) {
    // hourly ambience: nothing needed
  }
}

function updateBoats(state: GameState, dtHours: number) {
  const speed = 9 * dtHours; // tiles per game hour
  for (const boat of [...state.boats]) {
    const d = state.buildings.find((b) => b.id === boat.dermagaId);
    if (!d) { boat.state = "leaving"; }
    const dc = d ? centerOf(d) : { x: 4, z: boat.z };
    const dockX = 3.4;
    boat.bob += dtHours * 2;
    if (boat.state === "arriving" || boat.state === "waiting") {
      const busy = state.boats.some((o) => o.id !== boat.id && o.state === "unloading" && o.dermagaId === boat.dermagaId);
      const targetX = busy ? 1.2 : dockX;
      boat.state = busy ? "waiting" : "arriving";
      boat.x += Math.sign(targetX - boat.x) * Math.min(speed, Math.abs(targetX - boat.x));
      boat.z += (dc.z - boat.z) * Math.min(1, dtHours * 1.5);
      if (!busy && Math.abs(boat.x - dockX) < 0.05 && d) {
        boat.state = "unloading";
      }
    } else if (boat.state === "unloading" && d) {
      // workers at the dermaga unload; alone it still trickles slowly
      const crew = state.workers.filter((w) => w.homeId === d.id && w.state === "idle").length;
      const rate = (1.2 + crew * 1.6) * dtHours;
      const move = Math.min(boat.cargo, rate, Math.max(0, capacityOf(d) - totalStock(d)));
      if (move > 0) {
        boat.cargo -= move;
        d.stockFresh += move;
      }
      if (boat.cargo <= 0.01) {
        boat.cargo = 0;
        boat.state = "leaving";
        state.money += DOCK_FEE;
        state.today.dockFees += DOCK_FEE;
        state.totalRevenue += DOCK_FEE;
        notify(state, `Perahu selesai bongkar. Biaya sandar +${formatRp(DOCK_FEE)}.`, "good");
      } else if (capacityOf(d) - totalStock(d) <= 0 && boat.cargo > 0) {
        // dermaga full: boat waits with remaining cargo
        boat.state = "waiting";
      }
    } else if (boat.state === "leaving") {
      boat.x -= speed;
      boat.z -= dtHours * 0.6;
      if (boat.x < -4) state.boats = state.boats.filter((b) => b.id !== boat.id);
    }
  }
}

const WALK_SPEED = 14; // tiles per game hour on foot
const WALK_SPEED_ROAD = 20;

function moveAlong(state: GameState, agent: { x: number; z: number; path: { x: number; z: number }[] }, dtHours: number, baseSpeed: number) {
  let budget = baseSpeed * dtHours;
  while (budget > 0 && agent.path.length) {
    const next = agent.path[0]!;
    const tx = next.x + 0.5, tz = next.z + 0.5;
    const dx = tx - agent.x, dz = tz - agent.z;
    const dist = Math.hypot(dx, dz);
    const onRoad = isRoad(state, Math.floor(agent.x), Math.floor(agent.z));
    const step = onRoad ? budget * (WALK_SPEED_ROAD / WALK_SPEED) : budget;
    if (dist <= step) {
      agent.x = tx; agent.z = tz;
      agent.path.shift();
      budget -= dist / (onRoad ? WALK_SPEED_ROAD / WALK_SPEED : 1);
    } else {
      agent.x += (dx / dist) * step;
      agent.z += (dz / dist) * step;
      budget = 0;
    }
  }
}

function isNight(state: GameState): boolean {
  return state.hour >= 21 || state.hour < 5.5;
}

function updateWorkers(state: GameState, dtHours: number) {
  const night = isNight(state);
  for (const w of [...state.workers]) {
    const home = state.buildings.find((b) => b.id === w.homeId);
    if (!home) { state.workers = state.workers.filter((o) => o.id !== w.id); continue; }
    const hc = centerOf(home);

    if (night && w.state !== "toHome" && w.state !== "unloading") {
      // head home to rest
      if (w.cargo > 0) { /* finish the delivery first */ }
      else {
        w.state = "rest";
        w.path = [];
        w.x += (hc.x - w.x) * Math.min(1, dtHours * 2);
        w.z += (hc.z + 1.2 - w.z) * Math.min(1, dtHours * 2);
        continue;
      }
    }
    if (w.state === "rest") {
      if (!night) w.state = "idle";
      continue;
    }

    if (w.state === "idle") {
      // small idle drift toward a stand point near home so the scene feels alive
      const standX = hc.x + ((w.id % 5) - 2) * 0.35;
      const standZ = hc.z + 1.3;
      w.x += (standX - w.x) * Math.min(1, dtHours * 3);
      w.z += (standZ - w.z) * Math.min(1, dtHours * 3);
      if (night) continue;
      // decide a haul job
      let route = routeFor(home);
      let kind: "fresh" | "processed" = route?.kind ?? "fresh";
      if (home.type === "pasar") {
        // pasar pulls processed first (higher value), then fresh
        const srcP = pickSource(state, ["pabrik", "gudang_umum"], "processed", home.id);
        const srcF = pickSource(state, ["gudang_pendingin", "dermaga"], "fresh", home.id);
        if (srcP && spaceFor(home, "processed") >= 2) { route = { fromTypes: ["pabrik", "gudang_umum"], kind: "processed" }; kind = "processed"; void srcP; }
        else if (srcF && spaceFor(home, "fresh") >= 2) { route = { fromTypes: ["gudang_pendingin", "dermaga"], kind: "fresh" }; kind = "fresh"; }
        else route = null;
      }
      if (!route) continue;
      if (spaceFor(home, kind) < 1) continue;
      const src = pickSource(state, route.fromTypes, kind, home.id);
      if (!src) continue;
      const myDoor = doorTile(state, home, Math.floor(w.x), Math.floor(w.z));
      const srcDoor = doorTile(state, src, Math.floor(w.x), Math.floor(w.z));
      if (!myDoor || !srcDoor) continue;
      const startTile = { x: Math.floor(w.x), z: Math.floor(w.z) };
      const toSrc = findPath(state, startTile.x, startTile.z, srcDoor.x, srcDoor.z) ?? findPath(state, myDoor.x, myDoor.z, srcDoor.x, srcDoor.z);
      if (!toSrc) continue;
      w.path = toSrc;
      w.sourceId = src.id;
      w.cargoKind = kind;
      w.state = "toSource";
    } else if (w.state === "toSource") {
      moveAlong(state, w, dtHours, WALK_SPEED);
      if (!w.path.length) { w.state = "loading"; w.wait = 0.06; }
    } else if (w.state === "loading") {
      w.wait -= dtHours;
      if (w.wait <= 0) {
        const src = state.buildings.find((b) => b.id === w.sourceId);
        const avail = src ? (w.cargoKind === "fresh" ? src.stockFresh : src.stockProcessed) : 0;
        const take = Math.min(WORKER_CARRY, Math.floor(avail), spaceFor(home, w.cargoKind));
        if (src && take > 0) {
          if (w.cargoKind === "fresh") src.stockFresh -= take; else src.stockProcessed -= take;
          w.cargo = take;
        }
        const myDoor = doorTile(state, home, Math.floor(w.x), Math.floor(w.z));
        const path = myDoor ? findPath(state, Math.floor(w.x), Math.floor(w.z), myDoor.x, myDoor.z) : null;
        w.path = path ?? [];
        w.state = "toHome";
      }
    } else if (w.state === "toHome") {
      moveAlong(state, w, dtHours, WALK_SPEED);
      if (!w.path.length) { w.state = "unloading"; w.wait = 0.05; }
    } else if (w.state === "unloading") {
      w.wait -= dtHours;
      if (w.wait <= 0) {
        if (w.cargoKind === "fresh") home.stockFresh += w.cargo; else home.stockProcessed += w.cargo;
        w.cargo = 0;
        w.state = "idle";
      }
    }
  }
}

function updateTrucks(state: GameState, dtHours: number) {
  // ensure agent list matches purchased trucks
  while (state.trucks.length < state.truckCount) {
    const i = state.trucks.length;
    state.trucks.push({
      id: nextId(), x: 9.5 + i * 1.2, z: 12.5, path: [], state: "idle",
      cargo: 0, cargoKind: "processed", sourceId: -1, destId: -1, wait: 0,
      parkX: 9.5 + i * 1.2, parkZ: 12.5,
    });
  }
  if (state.trucks.length > state.truckCount) state.trucks.length = state.truckCount;
  const night = isNight(state);

  // candidate bulk routes, most valuable first
  const routes: { from: BuildingType[]; to: BuildingType; kind: "fresh" | "processed" }[] = [
    { from: ["pabrik"], to: "gudang_umum", kind: "processed" },
    { from: ["gudang_pendingin", "dermaga"], to: "pabrik", kind: "fresh" },
    { from: ["dermaga"], to: "gudang_pendingin", kind: "fresh" },
    { from: ["pabrik", "gudang_umum"], to: "pasar", kind: "processed" },
    { from: ["gudang_pendingin", "dermaga"], to: "pasar", kind: "fresh" },
  ];

  for (const t of state.trucks) {
    if (t.state === "idle") {
      if (night) continue;
      // drift back to parking spot
      if (Math.hypot(t.x - t.parkX, t.z - t.parkZ) > 0.6) {
        const p = findPath(state, Math.floor(t.x), Math.floor(t.z), Math.floor(t.parkX), Math.floor(t.parkZ), true);
        if (p) { t.path = p; }
        moveAlong(state, t, dtHours, 26);
        continue;
      }
      for (const r of routes) {
        const dest = state.buildings.filter((b) => b.type === r.to).sort((a, b2) => spaceFor(b2, r.kind) - spaceFor(a, r.kind))[0];
        if (!dest || spaceFor(dest, r.kind) < 8) continue;
        const src = pickSource(state, r.from, r.kind, dest.id);
        if (!src) continue;
        const avail = r.kind === "fresh" ? src.stockFresh : src.stockProcessed;
        if (avail < 8) continue;
        const srcDoor = doorTile(state, src, Math.floor(t.x), Math.floor(t.z));
        const dstDoor = doorTile(state, dest, Math.floor(t.x), Math.floor(t.z));
        if (!srcDoor || !dstDoor) continue;
        const startRoad = nearestRoad(state, Math.floor(t.x), Math.floor(t.z));
        if (!startRoad) continue;
        const toSrcRoad = findPath(state, startRoad.x, startRoad.z, srcDoor.x, srcDoor.z, true);
        if (!toSrcRoad) continue;
        t.path = toSrcRoad;
        t.sourceId = src.id;
        t.destId = dest.id;
        t.cargoKind = r.kind;
        t.state = "toSource";
        break;
      }
    } else if (t.state === "toSource") {
      moveAlong(state, t, dtHours, 26);
      if (!t.path.length) { t.state = "loading"; t.wait = 0.12; }
    } else if (t.state === "loading") {
      t.wait -= dtHours;
      if (t.wait <= 0) {
        const src = state.buildings.find((b) => b.id === t.sourceId);
        const dest = state.buildings.find((b) => b.id === t.destId);
        if (!src || !dest) { t.state = "idle"; continue; }
        const avail = t.cargoKind === "fresh" ? src.stockFresh : src.stockProcessed;
        const take = Math.min(TRUCK_CAPACITY, Math.floor(avail), spaceFor(dest, t.cargoKind));
        if (take <= 0) { t.state = "idle"; continue; }
        if (t.cargoKind === "fresh") src.stockFresh -= take; else src.stockProcessed -= take;
        t.cargo = take;
        const dstDoor = doorTile(state, dest, Math.floor(t.x), Math.floor(t.z));
        const p = dstDoor ? findPath(state, Math.floor(t.x), Math.floor(t.z), dstDoor.x, dstDoor.z, true) : null;
        if (!p) { // road vanished mid-job: return cargo and idle
          if (t.cargoKind === "fresh") src.stockFresh += take; else src.stockProcessed += take;
          t.cargo = 0; t.state = "idle"; continue;
        }
        t.path = p;
        t.state = "toDest";
      }
    } else if (t.state === "toDest") {
      moveAlong(state, t, dtHours, 26);
      if (!t.path.length) { t.state = "unloading"; t.wait = 0.12; }
    } else if (t.state === "unloading") {
      t.wait -= dtHours;
      if (t.wait <= 0) {
        const dest = state.buildings.find((b) => b.id === t.destId);
        if (dest) {
          if (t.cargoKind === "fresh") dest.stockFresh += t.cargo; else dest.stockProcessed += t.cargo;
        }
        t.cargo = 0;
        t.state = "idle";
      }
    }
  }
}

function nearestRoad(state: GameState, x: number, z: number): { x: number; z: number } | null {
  if (isRoad(state, x, z)) return { x, z };
  let best: { x: number; z: number } | null = null;
  let bd = Infinity;
  for (const b of state.buildings) {
    if (b.type !== "jalan") continue;
    const d = Math.abs(b.x - x) + Math.abs(b.z - z);
    if (d < bd) { bd = d; best = { x: b.x, z: b.z }; }
  }
  return best;
}

function updateProduction(state: GameState, dtHours: number, ev: SimEvents) {
  const night = isNight(state);
  const mult = priceMult(state);
  for (const b of state.buildings) {
    if (b.type === "pabrik") {
      if (night) continue;
      const present = state.workers.filter((w) => w.homeId === b.id && (w.state === "idle")).length;
      const eff = b.workers === 0 ? 0 : 0.35 + 0.65 * (present / Math.max(1, b.workers));
      const rate = (b.workers * 0.55 + 0.4) * eff * (1 + 0.35 * (b.level - 1)) * dtHours;
      const canMake = Math.min(b.stockFresh / PROCESS_NEED, Math.max(0, capacityOf(b) - totalStock(b) + b.stockFresh / PROCESS_NEED));
      const made = Math.max(0, Math.min(rate, canMake));
      b.stockFresh -= made * PROCESS_NEED;
      b.stockProcessed += made;
    }
    if (b.type === "pasar") {
      if (night) continue;
      const sellers = state.workers.filter((w) => w.homeId === b.id && w.state === "idle").length;
      const sellEff = b.workers === 0 ? 0.25 : 0.3 + 0.7 * (sellers / Math.max(1, b.workers));
      const dm = demandMult(state);
      // processed sells first (higher margin), then fresh
      const sellP = Math.min(b.stockProcessed, 1.5 * dm * sellEff * (1 + 0.3 * (b.level - 1)) * dtHours);
      const sellF = Math.min(b.stockFresh, 2.0 * dm * sellEff * (1 + 0.3 * (b.level - 1)) * dtHours);
      if (sellP > 0 || sellF > 0) {
        b.stockProcessed -= sellP;
        b.stockFresh -= sellF;
        const gainP = sellP * PRICE_PROCESSED * mult;
        const gainF = sellF * PRICE_FRESH * mult;
        state.money += gainP + gainF;
        state.totalRevenue += gainP + gainF;
        state.totalSold += sellP + sellF;
        state.today.salesProcessed += gainP;
        state.today.salesFresh += gainF;
        if (sellP + sellF >= 1) ev.onSale?.();
      }
    }
  }
}

function endOfDay(state: GameState) {
  const wages = totalWorkers(state) * WORKER_WAGE;
  const upkeep = dailyUpkeep(state);
  state.money -= wages + upkeep;
  const report: DayReport = {
    day: state.day,
    salesFresh: Math.round(state.today.salesFresh),
    salesProcessed: Math.round(state.today.salesProcessed),
    dockFees: Math.round(state.today.dockFees),
    wages, upkeep,
    net: Math.round(state.today.salesFresh + state.today.salesProcessed + state.today.dockFees - wages - upkeep),
  };
  state.lastReport = report;
  state.today = { salesFresh: 0, salesProcessed: 0, dockFees: 0 };
  state.day += 1;

  // weather for the new day
  const roll = Math.random();
  state.weather = roll < 0.62 ? "cerah" : roll < 0.85 ? "mendung" : "hujan";
  state.demand = 0.75 + Math.random() * 0.55;

  notify(state, `Hari ${report.day} selesai. Laba bersih ${report.net >= 0 ? "+" : ""}${formatRp(report.net)}.`, report.net >= 0 ? "good" : "warn");

  // stage progression
  const nonRoad = state.buildings.filter((b) => b.type !== "jalan").length;
  for (const s of STAGES) {
    if (s.stage === state.stage + 1 && state.totalRevenue >= s.needRevenue && nonRoad >= s.needBuildings) {
      state.stage = s.stage;
      notify(state, `Naik ke Stage ${s.stage}: ${s.name}! ${s.note}`, "good");
    }
  }

  if (state.money < 0 && !state.bankruptWarned) {
    state.bankruptWarned = true;
    notify(state, "Saldo negatif! Jual stok dan kurangi biaya sebelum bank benar-benar bangkrut.", "warn");
  }
  if (state.money >= 0) state.bankruptWarned = false;
  if (state.money < -8000000) {
    state.gameOver = true;
    notify(state, "Perusahaan bangkrut. Saldo jatuh di bawah -Rp8.000.000.", "warn");
  }
}

export function formatRp(n: number): string {
  const neg = n < 0;
  const abs = Math.abs(Math.round(n));
  const str = abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${neg ? "-" : ""}Rp${str}`;
}

export function serialize(state: GameState): string {
  const copy: GameState = {
    ...state,
    workers: state.workers.map((w) => ({ ...w, path: [] })),
    trucks: state.trucks.map((t) => ({ ...t, path: [] })),
    boats: [],
    notifications: state.notifications.slice(-3),
  };
  return JSON.stringify(copy);
}

export function deserialize(json: string): GameState | null {
  try {
    const s = JSON.parse(json) as GameState;
    if (s.version !== 1 || !Array.isArray(s.buildings)) return null;
    let maxId = 100;
    for (const b of s.buildings) maxId = Math.max(maxId, b.id);
    for (const w of s.workers) { maxId = Math.max(maxId, w.id); w.path = []; if (w.state !== "idle" && w.state !== "rest") { w.state = "idle"; w.cargo = 0; } }
    for (const t of s.trucks) { maxId = Math.max(maxId, t.id); t.path = []; t.state = "idle"; t.cargo = 0; }
    syncUid(maxId);
    s.boats = [];
    s.notifications = [];
    return s;
  } catch {
    return null;
  }
}
