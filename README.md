# Coastal Port Tycoon

Game simulasi manajemen pelabuhan 3D berbahasa Indonesia. Pemain membangun pelabuhan pesisir tropis kecil menjadi pusat perdagangan regional: menerima perahu nelayan, mengelola rantai produksi ikan (dermaga → gudang pendingin → pabrik pengolahan → pasar), merekrut pekerja, mengatur truk distribusi, dan menaikkan stage pelabuhan lewat milestone.

## Fitur

- Dunia 3D low-poly (Three.js): laut tropis dengan gradasi kedalaman, buih pantai mengikuti kontur pulau, siklus siang–malam, cuaca yang memengaruhi permintaan pasar.
- Pembangunan di grid dengan ghost preview, rotasi, upgrade visual per level, dan demolish dengan refund.
- Enam bangunan berfungsi: Dermaga Nelayan, Gudang Pendingin, Pasar Ikan, Pabrik Pengolahan Ikan, Gudang Umum, Kantor Administrasi, plus jalan.
- Ekonomi Rupiah yang saling terhubung: biaya sandar, penjualan sesuai permintaan, gaji, pemeliharaan, laporan harian, kondisi bangkrut.
- Pekerja dengan pathfinding yang mengangkut peti antar fasilitas; truk bermuatan mulai stage 3.
- Progression 5 stage berbasis milestone, tutorial interaktif 6 langkah, audio ambient WebAudio.
- Save/load di server: autosave + 3 slot manual.

## Struktur

- `client/src/game/sim.ts` — mesin simulasi & ekonomi (tick tetap).
- `client/src/game/scene.ts` — scene 3D, air/pantai, bangunan, NPC, kamera.
- `client/src/game/audio.ts` — audio ambient & feedback sintetis.
- `client/src/App.tsx` — UI game.
- `server/src/` — aksi save/load dan skema database.
- `drizzle/` — migrasi database.

## Catatan snapshot

Snapshot teks sumber dari runtime Muse. File biner (ikon), `node_modules`, hasil build, dan database lokal (`app.db`, berisi data save) tidak disertakan.
