import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Anchor, Banknote, Bell, Building2, CloudRain, CloudSun, Coins, Eraser, Factory,
  Hammer, Pause, RotateCcw, RotateCw, Save, Snowflake, Store, Sun,
  Trash2, TrendingUp, Truck, Users, Volume2, VolumeX, Warehouse, X, ZoomIn, ZoomOut,
} from "lucide-react";
import { api } from "./api";
import {
  BUILDINGS, BUILD_ORDER, STAGES, TRUCK_COST, WORKER_WAGE, buildingAt, canPlace,
  capacityOf, centerOf, dailyUpkeep, demandMult, deserialize, formatRp, newGame, nextId,
  serialize, syncWorkers, tick, totalStock, totalWorkers,
  type Building, type BuildingType, type GameState,
} from "./game/sim";
import { PortScene } from "./game/scene";
import { HarborAudio } from "./game/audio";

type Slot = "autosave" | "slot1" | "slot2" | "slot3";
const SLOT_LABEL: Record<Slot, string> = { autosave: "Simpanan Otomatis", slot1: "Slot 1", slot2: "Slot 2", slot3: "Slot 3" };

const TYPE_ICON: Record<BuildingType, typeof Anchor> = {
  dermaga: Anchor, gudang_pendingin: Snowflake, pasar: Store, pabrik: Factory,
  gudang_umum: Warehouse, kantor: Building2, jalan: Truck,
};

const TUTORIAL: { title: string; body: string }[] = [
  { title: "Selamat datang, Bos Pelabuhan!", body: "Kelola pelabuhan kecil ini menjadi pusat dagang. Geser kamera dengan WASD, putar dengan Q/E atau seret tombol tengah mouse, zoom dengan roda mouse." },
  { title: "Periksa Dermaga Nelayan", body: "Klik Dermaga Nelayan di tepi laut untuk melihat stok dan pekerjanya. Perahu akan datang membawa ikan segar dan membayar biaya sandar." },
  { title: "Bangun Jalan", body: "Pilih Jalan di menu bangun bawah, lalu klik petak tanah kosong. Jalan membuat pekerja lebih cepat dan wajib dilewati truk." },
  { title: "Rekrut Pekerja", body: "Klik Gudang Pendingin, lalu tekan tombol + Pekerja. Pekerja mengangkut ikan dari dermaga ke gudang — tanpa mereka rantai produksi berhenti." },
  { title: "Jual Ikan di Pasar", body: "Pekerja Pasar Ikan mengambil stok dari gudang dan menjualnya ke warga. Tunggu sampai penjualan pertama masuk ke saldo." },
  { title: "Rantai Produksi Berjalan!", body: "Perahu → Dermaga → Gudang Pendingin → Pasar. Nanti Pabrik Pengolahan membuka nilai jual lebih tinggi. Pantau laporan harian dan naikkan stage pelabuhanmu. Selamat berbisnis!" },
];

function jamLabel(hour: number): string {
  const h = Math.floor(hour);
  const m = Math.floor((hour - h) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function App() {
  const queryClient = useQueryClient();
  const containerRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<PortScene | null>(null);
  const audioRef = useRef<HarborAudio | null>(null);
  const stateRef = useRef<GameState | null>(null);
  const speedRef = useRef(1);
  const buildSelRef = useRef<BuildingType | null>(null);
  const rotRef = useRef<0 | 1>(0);
  const hoverRef = useRef<{ x: number; z: number } | null>(null);
  const selectedRef = useRef<number | null>(null);
  const lastNotifRef = useRef(0);
  const lastReportDayRef = useRef(0);
  const saleSoundAtRef = useRef(0);
  const lastDayRef = useRef(0);
  const prevMoneyRef = useRef<number | null>(null);
  const gainAccRef = useRef(0);
  const lastGainAtRef = useRef(0);

  const [, setUiTick] = useState(0);
  const [ready, setReady] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [buildSel, setBuildSel] = useState<BuildingType | null>(null);
  const [, setRot] = useState<0 | 1>(0);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [saves, setSaves] = useState<{ slot: Slot; day: number; money: number; stage: number; updatedAt: string }[]>([]);
  const [confirmNew, setConfirmNew] = useState(false);
  const [confirmDemolish, setConfirmDemolish] = useState(false);
  const [reportDismissedDay, setReportDismissedDay] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.6);
  const [saveNote, setSaveNote] = useState("");
  const [gainFlash, setGainFlash] = useState<{ amt: number; key: number } | null>(null);

  const st = stateRef.current;

  // ---------- boot: load autosave or start fresh ----------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let initial: GameState | null = null;
      try {
        const res = await api.loadSave({ slot: "autosave" });
        if (res.state) initial = deserialize(res.state);
      } catch { /* start fresh below */ }
      if (cancelled) return;
      stateRef.current = initial ?? newGame();
      setReady(true);
    })();
    return () => { cancelled = true; };
  }, []);

  // ---------- scene + main loop ----------
  useEffect(() => {
    if (!ready || !containerRef.current) return;
    const scene = new PortScene(containerRef.current);
    sceneRef.current = scene;
    if (!audioRef.current) audioRef.current = new HarborAudio();
    scene.onBoatDock = () => audioRef.current?.horn();

    scene.onTileHover = (x, z) => {
      hoverRef.current = { x, z };
      const bt = buildSelRef.current;
      if (bt && stateRef.current) {
        scene.setGhost({ x, z, rot: rotRef.current, type: bt, valid: canPlace(stateRef.current, bt, x, z, rotRef.current) });
      } else {
        scene.setGhost(null);
      }
    };
    scene.onTileClick = (x, z, button) => {
      audioRef.current?.start();
      const s = stateRef.current;
      if (!s) return;
      if (button === 2) {
        buildSelRef.current = null; setBuildSel(null);
        selectedRef.current = null; setSelectedId(null);
        scene.setGhost(null); scene.setHighlight(null);
        return;
      }
      if (button !== 0) return;
      const bt = buildSelRef.current;
      if (bt) {
        placeBuilding(x, z);
        return;
      }
      const b = buildingAt(s, x, z);
      selectedRef.current = b ? b.id : null;
      setSelectedId(b ? b.id : null);
      setConfirmDemolish(false);
      scene.setHighlight(b);
      if (b) {
        audioRef.current?.click();
        const c = centerOf(b);
        scene.focusOn(c.x, c.z);
      }
    };

    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dtReal = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = stateRef.current;
      if (s) {
        const dtHours = dtReal * speedRef.current * (24 / 150);
        let remaining = dtHours;
        while (remaining > 0) {
          const step = Math.min(0.02, remaining);
          tick(s, step, {
            onSale: () => {
              const t = performance.now();
              if (t - saleSoundAtRef.current > 2500) { saleSoundAtRef.current = t; audioRef.current?.sale(); }
            },
          });
          remaining -= step;
        }
        scene.render(s, dtReal);
      }
    };
    raf = requestAnimationFrame(loop);

    const onResize = () => scene.resize();
    window.addEventListener("resize", onResize);
    const uiTimer = window.setInterval(() => {
      setUiTick((t) => t + 1);
      const s = stateRef.current;
      if (!s) return;
      const lastN = s.notifications[s.notifications.length - 1];
      if (lastN && lastN.id !== lastNotifRef.current) {
        lastNotifRef.current = lastN.id;
        audioRef.current?.notify();
      }
      // new day: soft chime (the day report itself appears separately)
      if (lastDayRef.current !== 0 && s.day !== lastDayRef.current) audioRef.current?.dayChime();
      lastDayRef.current = s.day;
      // income feedback: aggregate gains and flash them beside the balance
      if (prevMoneyRef.current !== null && s.money > prevMoneyRef.current) {
        gainAccRef.current += s.money - prevMoneyRef.current;
      }
      prevMoneyRef.current = s.money;
      const nowMs = performance.now();
      if (gainAccRef.current >= 200000 && nowMs - lastGainAtRef.current > 1600) {
        setGainFlash({ amt: gainAccRef.current, key: nowMs });
        gainAccRef.current = 0;
        lastGainAtRef.current = nowMs;
      }
      checkTutorial(s);
    }, 200);

    const saveTimer = window.setInterval(() => { void persist("autosave", true); }, 20000);
    const onVis = () => { if (document.hidden) void persist("autosave", true); };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      cancelAnimationFrame(raf);
      window.clearInterval(uiTimer);
      window.clearInterval(saveTimer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
      scene.dispose();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  // ---------- keyboard shortcuts ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === "r" && buildSelRef.current) {
        const nr = (rotRef.current === 0 ? 1 : 0) as 0 | 1;
        rotRef.current = nr; setRot(nr);
        const h = hoverRef.current;
        const s = stateRef.current;
        if (h && s && buildSelRef.current) {
          sceneRef.current?.setGhost({ x: h.x, z: h.z, rot: nr, type: buildSelRef.current, valid: canPlace(s, buildSelRef.current, h.x, h.z, nr) });
        }
      }
      if (k === "escape") {
        buildSelRef.current = null; setBuildSel(null);
        selectedRef.current = null; setSelectedId(null);
        sceneRef.current?.setGhost(null);
        sceneRef.current?.setHighlight(null);
        setMenuOpen(false);
      }
      if (k === " ") {
        e.preventDefault();
        setSpeed((prev) => { const n = prev === 0 ? 1 : 0; speedRef.current = n; return n; });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function checkTutorial(s: GameState) {
    if (s.tutorialStep < 0 || s.tutorialStep >= TUTORIAL.length) return;
    const step = s.tutorialStep;
    let done = false;
    if (step === 1) {
      const sel = s.buildings.find((b) => b.id === selectedRef.current);
      done = sel?.type === "dermaga";
    } else if (step === 2) {
      done = s.buildings.filter((b) => b.type === "jalan").length >= 13;
    } else if (step === 3) {
      done = s.buildings.some((b) => b.type === "gudang_pendingin" && b.workers >= 3);
    } else if (step === 4) {
      done = s.totalSold >= 1;
    }
    if (done) {
      s.tutorialStep = step + 1;
      audioRef.current?.notify();
      if (s.tutorialStep >= TUTORIAL.length) s.tutorialStep = -1;
      void persist("autosave", true);
    }
  }

  async function persist(slot: Slot, silent = false) {
    const s = stateRef.current;
    if (!s) return;
    try {
      await api.saveGame({ slot, state: serialize(s), day: s.day, money: Math.round(s.money), stage: s.stage });
      if (!silent) setSaveNote(`Tersimpan di ${SLOT_LABEL[slot]} · ${new Date().toLocaleTimeString("id-ID")}`);
      queryClient.invalidateQueries({ queryKey: ["saves"] });
    } catch {
      if (!silent) setSaveNote("Gagal menyimpan. Coba lagi.");
    }
  }

  async function refreshSaves() {
    try {
      const res = await api.listSaves({});
      setSaves(res.saves as typeof saves);
    } catch { setSaves([]); }
  }

  async function loadSlot(slot: Slot) {
    try {
      const res = await api.loadSave({ slot });
      if (!res.state) { setSaveNote(`${SLOT_LABEL[slot]} masih kosong.`); return; }
      const loaded = deserialize(res.state);
      if (!loaded) { setSaveNote("Data simpanan rusak, tidak dapat dimuat."); return; }
      stateRef.current = loaded;
      selectedRef.current = null; setSelectedId(null);
      sceneRef.current?.setHighlight(null);
      setMenuOpen(false);
      setSaveNote(`Memuat ${SLOT_LABEL[slot]} — Hari ke-${loaded.day}.`);
    } catch { setSaveNote("Gagal memuat simpanan."); }
  }

  async function startNewGame() {
    try { await api.deleteSave({ slot: "autosave" }); } catch { /* ignore */ }
    stateRef.current = newGame();
    selectedRef.current = null; setSelectedId(null);
    sceneRef.current?.setHighlight(null);
    setConfirmNew(false);
    setMenuOpen(false);
    void persist("autosave", true);
  }

  function placeBuilding(x: number, z: number) {
    const s = stateRef.current;
    const bt = buildSelRef.current;
    if (!s || !bt) return;
    const def = BUILDINGS[bt];
    if (!canPlace(s, bt, x, z, rotRef.current)) { audioRef.current?.error(); return; }
    if (s.money < def.cost) {
      s.notifications.push({ id: nextId(), text: `Saldo tidak cukup untuk membangun ${def.name}.`, kind: "warn", at: Date.now() });
      audioRef.current?.error();
      return;
    }
    s.money -= def.cost;
    const b: Building = {
      id: nextId(), type: bt, x, z, rot: rotRef.current, level: 1,
      workers: bt === "jalan" || bt === "kantor" ? 0 : 1,
      stockFresh: 0, stockProcessed: 0, builtDay: s.day,
    };
    s.buildings.push(b);
    if (b.workers > 0) syncWorkers(s, b);
    audioRef.current?.construct();
    if (bt !== "jalan") { buildSelRef.current = null; setBuildSel(null); sceneRef.current?.setGhost(null); }
    selectedRef.current = b.id; setSelectedId(b.id);
    sceneRef.current?.setHighlight(b);
    const bc = centerOf(b);
    sceneRef.current?.focusOn(bc.x, bc.z);
    void persist("autosave", true);
  }

  function selectBuildType(t: BuildingType) {
    const s = stateRef.current;
    if (!s) return;
    if (s.stage < BUILDINGS[t].unlockStage) { audioRef.current?.error(); return; }
    buildSelRef.current = t; setBuildSel(t);
    audioRef.current?.start();
    audioRef.current?.click();
  }

  function changeSpeed(n: number) {
    speedRef.current = n; setSpeed(n);
    audioRef.current?.start();
  }

  const selected: Building | null = st && selectedId != null ? st.buildings.find((b) => b.id === selectedId) ?? null : null;
  const SelectedIcon = selected ? TYPE_ICON[selected.type] : Anchor;
  const todayIncome = st ? st.today.salesFresh + st.today.salesProcessed + st.today.dockFees : 0;
  const nextStage = st ? STAGES.find((x) => x.stage === st.stage + 1) : undefined;
  const nonRoadCount = st ? st.buildings.filter((b) => b.type !== "jalan").length : 0;
  const report = st?.lastReport && st.lastReport.day !== reportDismissedDay && st.day > 1 ? st.lastReport : null;
  if (report && report.day !== lastReportDayRef.current) lastReportDayRef.current = report.day;

  return (
    <div className="fixed inset-0 overflow-hidden bg-[#06161f] text-[#f5eeda] select-none">
      <div ref={containerRef} className="absolute inset-0" aria-label="Peta 3D pelabuhan" />

      {!ready && (
        <div className="absolute inset-0 grid place-items-center bg-[#06161f]">
          <p className="text-sm tracking-wide text-[#cfe3da]">Memuat pelabuhan…</p>
        </div>
      )}

      {st && (
        <>
          {/* ===== top bar ===== */}
          <header className="absolute inset-x-0 top-0 pt-safe">
            <div className="mx-2 mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-[#071c26]/94 px-3 py-2 shadow-lg ring-1 ring-[#1d4a54]">
              <div className="relative flex items-center gap-2" title="Saldo perusahaan">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-[#e07b2a] shadow">
                  <Coins className="h-4 w-4 text-white" />
                </span>
                <span className={`font-condensed text-[22px] font-bold leading-none tracking-wide tabular-nums ${st.money < 0 ? "text-[#ff8a7a]" : "text-[#ffe9b0]"}`}>{formatRp(st.money)}</span>
                {gainFlash && (
                  <span key={gainFlash.key} className="anim-gain pointer-events-none absolute -bottom-4 left-9 text-[11px] font-bold tabular-nums text-[#7fd08c]">
                    +{formatRp(gainFlash.amt)}
                  </span>
                )}
              </div>
              <div className="hidden items-center gap-1.5 text-xs text-[#bcd6cb] sm:flex" title="Pendapatan hari ini">
                <TrendingUp className="h-3.5 w-3.5 text-[#7fd08c]" />
                <span className="tabular-nums">+{formatRp(todayIncome)}</span>
              </div>
              <div className="hidden items-center gap-1.5 text-xs text-[#bcd6cb] md:flex" title="Perkiraan biaya harian (gaji + pemeliharaan)">
                <Banknote className="h-3.5 w-3.5 text-[#e08a7a]" />
                <span className="tabular-nums">-{formatRp(totalWorkers(st) * WORKER_WAGE + dailyUpkeep(st))}/hari</span>
              </div>
              <div className="flex items-center gap-1.5 text-xs text-[#bcd6cb]">
                <span className="font-semibold text-[#f5eeda]">Hari {st.day}</span>
                <span className="tabular-nums">{jamLabel(st.hour)}</span>
                <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-[#05161d] sm:block" aria-hidden="true">
                  <span className="block h-full rounded-full bg-[#7fd8e8]" style={{ width: `${Math.min(100, (st.hour / 24) * 100)}%` }} />
                </span>
                <span className="inline-flex items-center gap-1">
                  {st.weather === "cerah" ? <Sun className="h-3.5 w-3.5 text-[#ffd873]" /> : st.weather === "mendung" ? <CloudSun className="h-3.5 w-3.5 text-[#bcd6cb]" /> : <CloudRain className="h-3.5 w-3.5 text-[#8fc3e8]" />}
                  {st.weather === "cerah" ? "Cerah" : st.weather === "mendung" ? "Mendung" : "Hujan"}
                </span>
                <span className="hidden lg:inline text-[#7fa8b8]">Permintaan {Math.round(demandMult(st) * 100)}%</span>
              </div>
              <div className="ms-auto flex items-center gap-1">
                <div className="flex shrink-0 overflow-hidden rounded-lg ring-1 ring-[#1d4a54]" role="group" aria-label="Kecepatan permainan">
                  <button type="button" aria-label="Jeda" onClick={() => changeSpeed(0)} className={`px-2 py-1.5 ${speed === 0 ? "bg-[#e07b2a] text-white" : "bg-[#0d2f3a] text-[#bcd6cb]"}`}><Pause className="h-4 w-4" /></button>
                  {[1, 2, 3].map((n) => (
                    <button key={n} type="button" aria-label={`Kecepatan ${n}x`} onClick={() => changeSpeed(n)} className={`px-2 py-1.5 text-xs font-bold ${speed === n ? "bg-[#e07b2a] text-white" : "bg-[#0d2f3a] text-[#bcd6cb]"}`}>{n}x</button>
                  ))}
                </div>
                <button type="button" aria-label="Putar kamera kiri" onClick={() => sceneRef.current?.rotate(1)} className="hidden rounded-lg bg-[#0d2f3a] p-2 text-[#bcd6cb] ring-1 ring-[#1d4a54] sm:block"><RotateCcw className="h-4 w-4" /></button>
                <button type="button" aria-label="Putar kamera kanan" onClick={() => sceneRef.current?.rotate(-1)} className="hidden rounded-lg bg-[#0d2f3a] p-2 text-[#bcd6cb] ring-1 ring-[#1d4a54] sm:block"><RotateCw className="h-4 w-4" /></button>
                <button type="button" aria-label="Perbesar" onClick={() => sceneRef.current?.zoom(1)} className="hidden rounded-lg bg-[#0d2f3a] p-2 text-[#bcd6cb] ring-1 ring-[#1d4a54] sm:block"><ZoomIn className="h-4 w-4" /></button>
                <button type="button" aria-label="Perkecil" onClick={() => sceneRef.current?.zoom(-1)} className="hidden rounded-lg bg-[#0d2f3a] p-2 text-[#bcd6cb] ring-1 ring-[#1d4a54] sm:block"><ZoomOut className="h-4 w-4" /></button>
                <button type="button" aria-label={muted ? "Nyalakan suara" : "Matikan suara"} onClick={() => { const m = !muted; setMuted(m); audioRef.current?.start(); audioRef.current?.setMuted(m); }} className="rounded-lg bg-[#0d2f3a] p-2 text-[#bcd6cb] ring-1 ring-[#1d4a54]">{muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}</button>
                <button type="button" onClick={() => { setMenuOpen(true); void refreshSaves(); }} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-[#e07b2a] px-3 py-2 text-xs font-bold text-white"><Save className="h-4 w-4" /> <span className="hidden min-[420px]:inline">Simpan / Menu</span><span className="min-[420px]:hidden">Menu</span></button>
              </div>
            </div>
          </header>

          {/* ===== stage chip ===== */}
          <div className="absolute left-2 top-[7.25rem] max-w-[240px] rounded-xl bg-[#071c26]/94 px-3 py-2 text-xs shadow-lg ring-1 ring-[#1d4a54] sm:top-[4.25rem]">
            <p className="font-condensed text-[15px] font-bold tracking-wide text-[#ffd873]">Stage {st.stage} — {STAGES[st.stage - 1]!.name}</p>
            {nextStage ? (
              <div className="mt-1 hidden min-[420px]:block">
                <p className="leading-snug text-[#bcd6cb]">Berikutnya: {nextStage.name}</p>
                <div className="mt-1.5 space-y-1.5">
                  <div>
                    <div className="flex justify-between text-[10px] tabular-nums text-[#7fa8b8]"><span>Pendapatan</span><span>{formatRp(Math.min(st.totalRevenue, nextStage.needRevenue))} / {formatRp(nextStage.needRevenue)}</span></div>
                    <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-[#05161d]"><div className="h-full rounded-full bg-[#e07b2a]" style={{ width: `${Math.min(100, (st.totalRevenue / nextStage.needRevenue) * 100)}%` }} /></div>
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] tabular-nums text-[#7fa8b8]"><span>Bangunan</span><span>{Math.min(nonRoadCount, nextStage.needBuildings)} / {nextStage.needBuildings}</span></div>
                    <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-[#05161d]"><div className="h-full rounded-full bg-[#7fd8e8]" style={{ width: `${Math.min(100, (nonRoadCount / nextStage.needBuildings) * 100)}%` }} /></div>
                  </div>
                </div>
              </div>
            ) : (
              <p className="mt-0.5 text-[#bcd6cb]">Tahap tertinggi tercapai. Pelabuhanmu pusat dagang kawasan!</p>
            )}
            {st.stage >= 3 && <p className="mt-1 flex items-center gap-1 text-[#bcd6cb]"><Truck className="h-3.5 w-3.5" /> Truk: {st.truckCount} unit</p>}
          </div>

          {/* ===== notifications ===== */}
          <div className="pointer-events-none absolute left-2 top-[11rem] flex w-[260px] flex-col gap-1.5 sm:top-40" aria-live="polite">
            {st.notifications.slice(-3).map((n) => (
              <div key={n.id} className={`anim-notif flex items-start gap-2 rounded-lg px-2.5 py-2 text-xs shadow ring-1 ${n.kind === "warn" ? "bg-[#4a2320]/95 ring-[#8a4a3a] text-[#ffd9d2]" : n.kind === "good" ? "bg-[#173d2a]/95 ring-[#2e6a4a] text-[#d2f0da]" : "bg-[#071c26]/94 ring-[#1d4a54] text-[#d8e8de]"}`}>
                <Bell className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span className="leading-snug">{n.text}</span>
              </div>
            ))}
          </div>

          {/* ===== daily report ===== */}
          {report && (
            <div className={`absolute left-2 z-10 w-[270px] rounded-xl bg-[#071c26]/96 p-3 text-xs shadow-xl ring-1 ring-[#1d4a54] sm:bottom-28 ${st.tutorialStep >= 0 ? "bottom-[19.5rem] sm:bottom-28" : "bottom-[10.5rem]"}`}>
              <div className="flex items-center justify-between">
                <p className="font-condensed text-[15px] font-bold tracking-wide text-[#ffd873]">Laporan Hari {report.day}</p>
                <button type="button" aria-label="Tutup laporan" onClick={() => setReportDismissedDay(report.day)} className="text-[#bcd6cb]"><X className="h-4 w-4" /></button>
              </div>
              <dl className="mt-1.5 space-y-0.5 tabular-nums text-[#d8e8de]">
                <div className="flex justify-between"><dt>Penjualan ikan segar</dt><dd>{formatRp(report.salesFresh)}</dd></div>
                <div className="flex justify-between"><dt>Penjualan ikan olahan</dt><dd>{formatRp(report.salesProcessed)}</dd></div>
                <div className="flex justify-between"><dt>Biaya sandar</dt><dd>{formatRp(report.dockFees)}</dd></div>
                <div className="flex justify-between"><dt>Gaji pekerja</dt><dd>-{formatRp(report.wages)}</dd></div>
                <div className="flex justify-between"><dt>Pemeliharaan</dt><dd>-{formatRp(report.upkeep)}</dd></div>
                <div className="flex justify-between border-t border-[#1d4a54] pt-1 font-bold"><dt>Laba bersih</dt><dd className={report.net >= 0 ? "text-[#7fd08c]" : "text-[#ff8a7a]"}>{report.net >= 0 ? "+" : ""}{formatRp(report.net)}</dd></div>
              </dl>
            </div>
          )}

          {/* ===== selected building panel ===== */}
          {selected && (
            <aside className="absolute right-2 top-[7.25rem] max-h-[calc(100dvh-15rem)] w-[248px] overflow-y-auto rounded-xl bg-[#071c26]/96 p-3 shadow-xl ring-1 ring-[#1d4a54] sm:top-[4.25rem] sm:max-h-none" aria-label={`Info ${BUILDINGS[selected.type].name}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[#0d2f3a] ring-1 ring-[#1d4a54]">
                    <SelectedIcon className="h-5 w-5 text-[#7fd8e8]" />
                  </span>
                  <div>
                    <h2 className="font-condensed text-[17px] font-bold leading-tight tracking-wide">{BUILDINGS[selected.type].name}</h2>
                    <p className="text-[11px] text-[#7fa8b8]">Level {selected.level} · Dibangun hari ke-{selected.builtDay}</p>
                  </div>
                </div>
                <button type="button" aria-label="Tutup panel" onClick={() => { selectedRef.current = null; setSelectedId(null); sceneRef.current?.setHighlight(null); }} className="text-[#bcd6cb]"><X className="h-4 w-4" /></button>
              </div>
              <p className="mt-1.5 text-xs leading-snug text-[#bcd6cb]">{BUILDINGS[selected.type].desc}</p>
              <p className="mt-2 text-xs font-semibold text-[#ffd873]">{statusText(st, selected)}</p>
              {BUILDINGS[selected.type].capacity > 0 && (
                <div className="mt-2 space-y-1.5 text-xs">
                  <StockBar label="Ikan segar" value={selected.stockFresh} cap={capacityOf(selected)} color="#7fd0e8" />
                  <StockBar label="Ikan olahan" value={selected.stockProcessed} cap={capacityOf(selected)} color="#f0a832" />
                  <p className="text-[11px] text-[#7fa8b8]">Kapasitas total {capacityOf(selected)} unit</p>
                </div>
              )}
              {BUILDINGS[selected.type].maxWorkers > 0 && (
                <div className="mt-3 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs"><Users className="h-4 w-4 text-[#bcd6cb]" /> Pekerja</span>
                  <div className="flex items-center gap-2">
                    <button type="button" aria-label="Kurangi pekerja" disabled={selected.workers <= 0} onClick={() => { selected.workers = Math.max(0, selected.workers - 1); syncWorkers(st, selected); audioRef.current?.click(); }} className="h-7 w-7 rounded-md bg-[#0d2f3a] text-base font-bold ring-1 ring-[#1d4a54] disabled:opacity-40">−</button>
                    <span className="w-6 text-center text-sm font-bold tabular-nums">{selected.workers}</span>
                    <button type="button" aria-label="Tambah pekerja" disabled={selected.workers >= BUILDINGS[selected.type].maxWorkers + (selected.level - 1) * 2} onClick={() => { selected.workers += 1; syncWorkers(st, selected); audioRef.current?.click(); }} className="h-7 w-7 rounded-md bg-[#0d2f3a] text-base font-bold ring-1 ring-[#1d4a54] disabled:opacity-40">+</button>
                  </div>
                </div>
              )}
              <p className="mt-1 text-[11px] text-[#7fa8b8]">Gaji {formatRp(WORKER_WAGE)}/pekerja/hari · Pemeliharaan {formatRp(Math.round(BUILDINGS[selected.type].upkeep * (1 + 0.5 * (selected.level - 1))))}/hari</p>
              {(selected.type === "gudang_pendingin" || selected.type === "gudang_umum") && st.stage >= 3 && (
                <button type="button" onClick={() => {
                  if (st.money < TRUCK_COST) { st.notifications.push({ id: nextId(), text: "Saldo tidak cukup untuk membeli truk.", kind: "warn", at: Date.now() }); return; }
                  st.money -= TRUCK_COST; st.truckCount += 1; audioRef.current?.construct();
                }} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#2e6a8a] px-3 py-2 text-xs font-bold text-white">
                  <Truck className="h-4 w-4" /> Beli Truk · {formatRp(TRUCK_COST)}
                </button>
              )}
              <div className="mt-3 flex gap-2">
                {selected.level < 3 ? (
                  <button type="button" onClick={() => {
                    const cost = Math.round(BUILDINGS[selected.type].cost * 0.7 * selected.level);
                    if (st.money < cost) { st.notifications.push({ id: nextId(), text: "Saldo tidak cukup untuk upgrade.", kind: "warn", at: Date.now() }); audioRef.current?.error(); return; }
                    st.money -= cost; selected.level += 1; syncWorkers(st, selected); audioRef.current?.upgrade();
                  }} className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-[#e07b2a] px-2 py-2 text-xs font-bold text-white">
                    <Hammer className="h-3.5 w-3.5" /> Upgrade {formatRp(Math.round(BUILDINGS[selected.type].cost * 0.7 * selected.level))}
                  </button>
                ) : (
                  <span className="flex-1 rounded-lg bg-[#0d2f3a] px-2 py-2 text-center text-xs text-[#bcd6cb] ring-1 ring-[#1d4a54]">Level maksimum</span>
                )}
                {confirmDemolish ? (
                  <button type="button" onClick={() => {
                    const refund = Math.round(BUILDINGS[selected.type].cost * (1 + 0.7 * (selected.level - 1)) * 0.5);
                    st.money += refund;
                    st.workers = st.workers.filter((w) => w.homeId !== selected.id);
                    st.buildings = st.buildings.filter((b) => b.id !== selected.id);
                    selectedRef.current = null; setSelectedId(null);
                    sceneRef.current?.setHighlight(null);
                    audioRef.current?.demolish();
                    void persist("autosave", true);
                  }} className="flex items-center justify-center gap-1 rounded-lg bg-[#b03a2e] px-2 py-2 text-xs font-bold text-white">
                    <Trash2 className="h-3.5 w-3.5" /> Yakin? +{formatRp(Math.round(BUILDINGS[selected.type].cost * (1 + 0.7 * (selected.level - 1)) * 0.5))}
                  </button>
                ) : (
                  <button type="button" onClick={() => setConfirmDemolish(true)} className="flex items-center justify-center gap-1 rounded-lg bg-[#0d2f3a] px-2 py-2 text-xs font-bold text-[#ff9a8a] ring-1 ring-[#1d4a54]">
                    <Eraser className="h-3.5 w-3.5" /> Bongkar
                  </button>
                )}
              </div>
            </aside>
          )}

          {/* ===== tutorial ===== */}
          {st.tutorialStep >= 0 && st.tutorialStep < TUTORIAL.length && (
            <div className="absolute bottom-[10.5rem] left-1/2 z-10 max-h-[38dvh] w-[min(92vw,430px)] -translate-x-1/2 overflow-y-auto rounded-xl bg-[#fdf6e0] p-3.5 text-[#20302a] shadow-2xl ring-1 ring-[#c9a86a] sm:bottom-28 sm:max-h-none">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#a06a1c]">Tutorial · Langkah {st.tutorialStep + 1} dari {TUTORIAL.length}</p>
              <h3 className="mt-0.5 text-base font-bold">{TUTORIAL[st.tutorialStep]!.title}</h3>
              <p className="mt-1 text-sm leading-snug">{TUTORIAL[st.tutorialStep]!.body}</p>
              <div className="mt-2.5 flex gap-2">
                {(st.tutorialStep === 0 || st.tutorialStep === TUTORIAL.length - 1) && (
                  <button type="button" onClick={() => {
                    if (st.tutorialStep === TUTORIAL.length - 1) st.tutorialStep = -1;
                    else st.tutorialStep += 1;
                    audioRef.current?.click();
                    void persist("autosave", true);
                  }} className="rounded-lg bg-[#e07b2a] px-3 py-2 text-xs font-bold text-white">
                    {st.tutorialStep === 0 ? "Mulai" : "Selesai"}
                  </button>
                )}
                <button type="button" onClick={() => { st.tutorialStep = -1; void persist("autosave", true); }} className="rounded-lg px-3 py-2 text-xs font-semibold text-[#7a6a4a] ring-1 ring-[#c9a86a]">Lewati tutorial</button>
              </div>
            </div>
          )}

          {/* ===== build menu ===== */}
          <nav className="absolute inset-x-0 bottom-0 pb-safe" aria-label="Menu bangun">
            <div className="mx-2 mb-2 rounded-xl bg-[#071c26]/94 p-2 shadow-lg ring-1 ring-[#1d4a54]">
              {buildSel && (
                <p className="px-1 pb-1.5 text-[11px] text-[#ffd873]">
                  Menempatkan: <b>{BUILDINGS[buildSel].name}</b> — klik petak untuk membangun, tekan R untuk memutar, klik kanan untuk batal.
                </p>
              )}
              <div className="flex gap-1.5 overflow-x-auto">
                {BUILD_ORDER.map((t) => {
                  const def = BUILDINGS[t];
                  const Icon = TYPE_ICON[t];
                  const locked = st.stage < def.unlockStage;
                  const active = buildSel === t;
                  return (
                    <button key={t} type="button" disabled={locked}
                      aria-label={locked ? `${def.name}, terkunci sampai stage ${def.unlockStage}` : `Bangun ${def.name}, biaya ${formatRp(def.cost)}`}
                      onClick={() => selectBuildType(t)}
                      className={`flex min-w-[86px] flex-1 flex-col items-center gap-1 rounded-lg px-2 py-2 text-center ring-1 transition-all ${active ? "bg-[#e07b2a] text-white ring-[#e07b2a] shadow-[0_4px_14px_rgba(224,123,42,0.45)]" : locked ? "bg-[#05161d] text-[#5f7f76] ring-[#14333c]" : "bg-[#0d2f3a] text-[#d8e8de] ring-[#1d4a54] hover:bg-[#11404e] hover:ring-[#2a6a78]"}`}>
                      <span className={`grid h-8 w-8 place-items-center rounded-md ${active ? "bg-white/20" : locked ? "bg-[#05161d]" : "bg-[#071c26]"}`}>
                        <Icon className={`h-5 w-5 ${active ? "text-white" : locked ? "text-[#5f7f76]" : "text-[#7fd8e8]"}`} />
                      </span>
                      <span className="text-[11px] font-bold leading-tight">{def.name}</span>
                      <span className={`text-[10px] tabular-nums ${active ? "text-white/90" : locked ? "" : "text-[#ffd873]"}`}>{locked ? `Stage ${def.unlockStage}` : formatRp(def.cost)}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </nav>

          {/* ===== menu modal ===== */}
          {menuOpen && (
            <div className="absolute inset-0 z-20 grid place-items-center bg-black/50 p-4" role="dialog" aria-label="Menu simpan dan pengaturan">
              <div className="w-[min(92vw,420px)] rounded-2xl bg-[#081f2b] p-4 shadow-2xl ring-1 ring-[#1d4a54]">
                <div className="flex items-center justify-between">
                  <h2 className="font-condensed text-lg font-bold tracking-wide">Simpan & Pengaturan</h2>
                  <button type="button" aria-label="Tutup menu" onClick={() => setMenuOpen(false)} className="text-[#bcd6cb]"><X className="h-5 w-5" /></button>
                </div>
                <div className="mt-3 space-y-2">
                  {(Object.keys(SLOT_LABEL) as Slot[]).map((slot) => {
                    const info = saves.find((s) => s.slot === slot);
                    return (
                      <div key={slot} className="flex items-center gap-2 rounded-lg bg-[#0d2f3a] px-3 py-2 ring-1 ring-[#1d4a54]">
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold">{SLOT_LABEL[slot]}</p>
                          <p className="truncate text-[11px] text-[#7fa8b8]">
                            {info ? `Hari ${info.day} · ${formatRp(info.money)} · Stage ${info.stage} · ${new Date(info.updatedAt).toLocaleString("id-ID")}` : "Kosong"}
                          </p>
                        </div>
                        <button type="button" onClick={() => { void persist(slot).then(refreshSaves); }} className="rounded-md bg-[#e07b2a] px-2.5 py-1.5 text-xs font-bold text-white">Simpan</button>
                        <button type="button" disabled={!info} onClick={() => void loadSlot(slot)} className="rounded-md bg-[#155263] px-2.5 py-1.5 text-xs font-bold text-[#d8e8de] ring-1 ring-[#1d4a54] disabled:opacity-40">Muat</button>
                      </div>
                    );
                  })}
                </div>
                {saveNote && <p role="status" className="mt-2 text-xs text-[#ffd873]">{saveNote}</p>}
                <div className="mt-4 flex items-center gap-3">
                  <Volume2 className="h-4 w-4 text-[#bcd6cb]" />
                  <label htmlFor="vol" className="text-xs text-[#bcd6cb]">Volume</label>
                  <input id="vol" type="range" min={0} max={100} value={Math.round(volume * 100)} aria-label="Volume suara"
                    onChange={(e) => { const v = Number(e.target.value) / 100; setVolume(v); audioRef.current?.start(); audioRef.current?.setVolume(v); }}
                    className="flex-1 accent-[#e07b2a]" />
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button type="button" onClick={() => { st.tutorialStep = 0; setMenuOpen(false); }} className="rounded-lg bg-[#0d2f3a] px-3 py-2 text-xs font-bold ring-1 ring-[#1d4a54]">Ulangi Tutorial</button>
                  {confirmNew ? (
                    <button type="button" onClick={() => void startNewGame()} className="rounded-lg bg-[#b03a2e] px-3 py-2 text-xs font-bold text-white">Yakin mulai baru? Simpanan otomatis terhapus</button>
                  ) : (
                    <button type="button" onClick={() => setConfirmNew(true)} className="rounded-lg bg-[#0d2f3a] px-3 py-2 text-xs font-bold text-[#ff9a8a] ring-1 ring-[#1d4a54]">Game Baru</button>
                  )}
                </div>
                <p className="mt-3 text-[11px] leading-snug text-[#7fa8b8]">Kontrol: WASD geser kamera · Q/E putar · roda mouse zoom · seret tombol tengah untuk memutar · R memutar bangunan · Spasi jeda · Esc batal/tutup.</p>
              </div>
            </div>
          )}

          {/* ===== game over ===== */}
          {st.gameOver && (
            <div className="absolute inset-0 z-30 grid place-items-center bg-black/60 p-4">
              <div className="w-[min(92vw,400px)] rounded-2xl bg-[#2a1210] p-5 text-center shadow-2xl ring-1 ring-[#8a4a3a]">
                <h2 className="text-xl font-bold text-[#ffb3a6]">Perusahaan Bangkrut</h2>
                <p className="mt-2 text-sm leading-relaxed text-[#f0d8d2]">Saldo jatuh di bawah -Rp8.000.000 pada hari ke-{st.day}. Gaji dan pemeliharaan melebihi pendapatan pelabuhan.</p>
                <button type="button" onClick={() => void startNewGame()} className="mt-4 rounded-lg bg-[#e07b2a] px-4 py-2.5 text-sm font-bold text-white">Mulai Game Baru</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StockBar({ label, value, cap, color }: { label: string; value: number; cap: number; color: string }) {
  const pct = cap > 0 ? Math.min(100, (value / cap) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-[11px] text-[#bcd6cb]"><span>{label}</span><span className="tabular-nums">{Math.floor(value)} unit</span></div>
      <div className="mt-0.5 h-2 overflow-hidden rounded bg-[#05161d]">
        <div className="h-full rounded" style={{ width: `${pct}%`, backgroundColor: color }} />
      </div>
    </div>
  );
}

function statusText(st: GameState, b: Building): string {
  const night = st.hour >= 21 || st.hour < 5.5;
  if (night && b.type !== "dermaga") return "Istirahat malam — operasi lanjut pukul 05.30.";
  switch (b.type) {
    case "dermaga": {
      const boat = st.boats.find((x) => x.dermagaId === b.id && x.state === "unloading");
      const waiting = st.boats.find((x) => x.dermagaId === b.id && x.state === "waiting");
      if (boat) return `Sedang membongkar perahu (${Math.ceil(boat.cargo)} unit tersisa).`;
      if (waiting) return "Perahu menunggu — dermaga penuh, kosongkan stok ke gudang.";
      if (totalStock(b) >= capacityOf(b)) return "Penuh! Ikan menumpuk, perahu tidak bisa bongkar.";
      return "Menunggu perahu nelayan berikutnya.";
    }
    case "gudang_pendingin":
      if (b.workers === 0) return "Tidak ada pekerja — ikan tidak diangkut dari dermaga.";
      if (totalStock(b) >= capacityOf(b)) return "Penuh! Distribusi ke pabrik/pasar terhambat.";
      return b.stockFresh > 0 ? "Menyimpan ikan segar, siap didistribusikan." : "Kosong — menunggu kiriman dari dermaga.";
    case "pabrik":
      if (b.workers === 0) return "Tidak ada pekerja — produksi berhenti.";
      if (b.stockFresh < 2) return "Kehabisan ikan segar — produksi berhenti.";
      if (totalStock(b) >= capacityOf(b)) return "Gudang pabrik penuh — olahan tidak tertampung.";
      return "Berproduksi: mengolah ikan segar menjadi ikan olahan.";
    case "pasar":
      if (totalStock(b) === 0) return "Tidak ada stok untuk dijual.";
      if (b.workers === 0) return "Tidak ada penjaga — penjualan sangat lambat.";
      return `Menjual ke warga (permintaan ${Math.round(demandMult(st) * 100)}%).`;
    case "gudang_umum":
      return b.stockProcessed > 0 ? "Menyimpan ikan olahan untuk pasar dan distribusi." : "Kosong — menunggu olahan dari pabrik.";
    case "kantor":
      return "Aktif: harga jual pasar +10%, perizinan kontrak terurus.";
    case "jalan":
      return "Jalan aktif: truk dan pekerja bergerak lebih cepat di sini.";
    default:
      return "";
  }
}
