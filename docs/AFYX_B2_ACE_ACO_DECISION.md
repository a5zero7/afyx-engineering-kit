# AFYX B2 — Keputusan ACE dan ACO

## Keputusan Owner dan rekonsiliasi

Prompt Owner B2 menetapkan ACE JS/TS `KEEP`, ACO `OPTIMIZE`, kapabilitas konteks AWA yang berlaku `OPTIMIZE`, orkestrasi/discovery `CONSOLIDATE`, Graph TS `KEEP`, ACE Rust `DEFERRED`, dan PoC AFYX-440 tambahan `NOT_APPLICABLE`. Prompt yang dipakai memiliki SHA-256 `96c6c0aa0d4bbe2113357dfdf5e642a1630ceb49bcc8e83939ac8b7cefa8fc22`.

Keputusan ini menggantikan secara prospektif amendment Jira AFYX-460 tanggal 15 Desember. Bukti Rust historis tetap utuh. Dossier B1 dan kontrak TP03 K1–K16 direkonsiliasi dengan keputusan langsung Owner. Pada penerimaan final, Owner mengonfirmasi urutan resmi B0–B8, mengotorisasi konsolidasi roadmap, dan memberikan `docs/AFYX_TASK_PROMPT_ENGINEERING_STANDARD.md` v2.0.0 revisi 2026-11-29 sebagai input lokal. Salinan byte-identik dipertahankan tetapi tidak dimasukkan ke commit karena spasi akhir bawaan akan gagal pada pemeriksaan whitespace wajib; file tidak dinormalisasi. SHA-256 input Owner `CDA56C3E87A04A57CF5098FC375F93A4F576FB5B6EE92E8E11EA9D620EFB3A7C`. Standard bagian 5–8, 10–13 diterapkan pada keputusan, bukti, gate, dan checkpoint. Rekonsiliasi B2 `PASS` berdasarkan sumber tersebut.

### Roadmap konsolidasi B0–B8

Urutan resmi dikonfirmasi Owner pada 20 Desember 2026. Konsolidasi ini menggunakan keputusan Owner, dossier B1 (`AD211A37EAEDB0F4A233D523D104BE45EBC7327563683E327F3E12859577F222`), kontrak TP03 (`2023630C75B846B7B5485C0ECC59F09EFB20CDA9595F6145AF8424CCFDCA2335`), dokumen komponen, `PRODUCT_EVIDENCE.md`, dan `RELEASE_READINESS.md`. Roadmap V1 tetap arsip perencanaan historis. Setiap tahap mengikuti urutan dan kontrak penerimaan yang sudah disahkan, tanpa mendefinisikan ID atau requirement baru.

| Batch | Ruang lingkup resmi | Status saat ini |
|---|---|---|
| B0 | Evidence & Residual Resolution | GO teknis, baseline `aebc7df` |
| B1 | Consolidated RCA (AFYX-436–441) | Owner Decision Gate APPROVED |
| B2 | ACE & ACO Native Optimization (AFYX-460) | Implementasi, local acceptance, integrasi, dan exact-SHA CI `PASS`; technical readiness `GO`; Post-B2 Owner Decision Gate masih terpisah |
| B3 | AUA | DEFERRED hingga keputusan pasca-B2 |
| B4 | UHC/PXR | DEFERRED sesuai urutan |
| B5 | AWA | DEFERRED sesuai urutan; scope Context B2 terbatas pada kontrak AFYX-460 |
| B6 | AQSA | DEFERRED sesuai urutan; integritas bukti B2 wajib dipertahankan |
| B7 | TP07/TP08 | DEFERRED; G1–G4 historis NOT_MET dan efektivitas kandidat NOT_TESTED |
| B8 | TP09 Official Release | HOLD; memerlukan acceptance terkait dan otorisasi rilis terpisah |

Dependency antar-batch, ID task historis, dan acceptance contract yang ada tetap berlaku. Fast-init concurrency, AFYX-428, holdout UI, dan actual-host acceptance mengikuti disposisi pada bagian penerimaan. Tidak ada persetujuan otomatis atas B3 atau rilis.

## Batas implementasi

B2 hanya mengubah jalur ACE/ACO yang sudah ada dan optimasi orchestration/discovery yang bukti sumbernya menunjukkan pekerjaan ganda. Graph tetap TypeScript. WorkLedger, Memory, Usage, AQSA, Native Execution, installer, siklus hidup dan pekerjaan B3–B8 tidak dimigrasikan atau diambil alih. Tidak ada dependency, daemon, proxy, model runtime atau engine kedua.

Full workflow tetap kontrak publik default. Compact tersedia secara eksplisit dan mempertahankan semua relasi yang disertakan oleh query. Perubahan ini tidak mengubah format tool MCP, `ace:v1`, mode OFF, otorisasi, scope workspace, freshness atau writer ownership. Pemeriksaan Graph tetap fail closed dan JIT tetap memerlukan kebutuhan relasional serta izin yang berlaku.

## Optimasi dan bukti

Pada setiap klasifikasi, metadata file host dibaca sekali, bukan dua kali. Workflow memakai satu klasifikasi untuk preflight; lapisan orkestrator membuat klasifikasi eksekusi kedua dan membaginya antara pemeriksaan JIT dan resolusi route. Total pembacaan metadata file turun dari delapan menjadi dua untuk workflow biasa. API publik tidak menerima classification override; tes membuktikan objek palsu tidak dapat melewati audit keamanan atau OFF. Bukti ada di `scripts/tests/test_graph_jit_initialization.mjs` dan `scripts/tests/test_aqsa06_adaptive_acceptance.mjs`.

Runtime juga menghitung hash tiga modul capability bawaan di discovery dinamis, membuang hasil tersebut, lalu menghitung hash yang sama lagi untuk state capability. Perhitungan pertama yang tidak digunakan telah dihapus. State dan hash yang dikonsumsi router tetap berasal dari perhitungan yang dipakai.

Pada `compressContextItems`, budget yang tak dapat memuat item dan marker truncation menghindari pemindaian penuh teks item. Hasil omitted dan byte asli tetap dicatat. Full-suite ACE lulus 143 tes, 0 gagal, 1 skip; oracle lama cocok pada 120 fixture acak dan tes lain mencakup konten terproteksi, pemulihan, concurrency, timeout, dan fallback.

Benchmark reproduksibel `testing/integration/afyx-b2-ace-aco-20261220/bench-context-k6.mjs` membandingkan fixture 40 item × 4.096 byte dengan oracle `referenceCompress` pada `afyx-context/test/budget-and-request-contract.test.js`. Pada Windows 11 x64, Ryzen 5 8645HS, Node.js 26.12.1, 20 pasangan terinterleaved menghasilkan:

| Ukuran | Ambang K6 | Hasil B2 | Status |
|---|---:|---:|---|
| `compressContextItems` median | ≤ 7 ms | 0,338–0,698 ms | `PASS` |
| Speedup terhadap oracle | ≥ 5× | 12,80–13,02× | `PASS` |
| Output JSON oracle/kandidat | Identik | 18.707/18.707 byte | `PASS` |
| Kesetaraan output | Identik | Identik | `PASS` |

Median oracle berada pada 4,325–9,093 ms; median kandidat 0,338–0,698 ms pada dua pengambilan 20 pasangan diselang-seling. Fixture berisi 40 item × 4.096 byte, budget 16.000 byte/4.000 token/250 baris, SHA-256 `b367c80f15fbfb8c119b1ca16c13f23b0d16a1d4ad09e1f5d0817dbfffff9fb6`. Kedua pengukuran menghasilkan 18.707 byte JSON yang identik. SHA-256 `budget.js` kandidat `1fa7d7e127a37acefedc9b94658ea20d5f5335f4fdc3fb5d05aace2fafc5a668`. Bukti lengkap terbaru ada di `../testing/integration/afyx-b2-ace-aco-20261220/evidence/k6-measurement-final.json`. Hasil hanya berlaku pada fixture dan mesin ini, bukan klaim manfaat token atau model. TP08 G1–G4 tetap `NOT_MET`; target tugas sederhana ≤2%, reduksi token relasional ≥15%, mutu tanpa penurunan, serta biaya lebih rendah per tugas diterima belum terbukti pada kandidat B2.

## Acceptance dan status

| Gerbang | Hasil saat ini |
|---|---|
| ACE integrity, recovery, privacy, OFF dan fallback | `PASS` pada suite ACE lokal; 143 pass, 0 fail, 1 skip platform |
| Graph JIT, routing, OFF, Context supersede dan envelope | `PASS` pada tes terfokus final, 66/66 |
| K6 performa Context | `PASS` pada fixture terukur di atas |
| K7 p50 dingin 25 KB | `PASS` pada run follow-up sebanding 30 sampel/arm: oracle `87a6a8e` 37,37 ms, accepted B0 `aebc7df` 23,76 ms, kandidat B2 23,31 ms. |
| K8 p95 hangat 25 KB | `PASS`: 25,95 ms ≤30 ms |
| K9 kenaikan RSS host 1 MiB | `PASS`: 9,02 MiB ≤33,4 MiB |
| K10 binary | `NOT_APPLICABLE`; tidak ada binary/runtime baru |
| K11 latensi AWA/simple | `PASS` pada workload TP03: noncoding p50 −1,56%, direct-source −0,54%; Context tidak dipanggil. |
| K12/K13 default full | `NOT_MET`, pengecualian Owner yang diterima tetap berlaku |
| K14 Graph+Context envelope dan pemulihan eksak | `PASS` pada fixture 25 KB, ≥30% hemat dan byte pemulihan identik |
| K15 OFF, bypass, JIT, freshness, fallback | `PASS` pada regression suite terarah dan hermetik |
| K16 hermetic | `PASS` pada source final: 874 lulus, 0 gagal, 12 skip, audit legacy `PASS` |
| Rekonsiliasi roadmap/standard kanonis | `PASS` berdasarkan konfirmasi resmi Owner dan identitas standard v2.0.0 |
| Freshness/concurrency B0 | Source Graph tidak diubah; baseline B0 dan CI digunakan ulang |
| UI independent holdout | `BLOCKED` sampai tersedia reviewer independen dan label sah |
| Efektivitas produk/TP08 pada kandidat ini | `NOT_TESTED`; tidak ada model live |
| CI exact SHA | `PASS` pada `44040b90eb9b7a05e2c6a14913d7c53fd5fd95a8`, delapan workflow sukses setelah satu retry terarah pada job Windows Graph; kegagalan awal tetap tercatat di bawah |
| Rilis v2.0.0 | `HOLD` |

Tes terfokus pada working tree final lulus 66/66. Run hermetik terdahulu 872 lulus, 2 gagal, 12 skip tetap dipertahankan sebagai bukti historis. Pemilihan executable Python 3.12.10 melalui PATH dan `PYTHON_EXECUTABLE` khusus proses menyelesaikan Python ENOENT, dan tes Bash terisolasi lulus dengan timeout asli. Run final `npm test` exit 0, 874 lulus, 0 gagal, 12 skip, 886 tes dalam 22 menit 37 detik, audit legacy `PASS`. Tes TUI dan Bash yang sebelumnya gagal juga lulus dalam run tersebut. Akar timeout Bash historis masih `INCONCLUSIVE`.

Pengukuran K7–K9 dan K11 memakai fixture serta metode TP03 beku, 30 sampel interleaved, kandidat working tree di atas `aebc7df53f959697c8c3df6fdcd9124946fca5b4`. Pengukuran tiga sisi yang terisolasi menunjukkan K7 p50 oracle `87a6a8e` 37,37 ms, accepted B0 `aebc7df` 23,76 ms, kandidat B2 23,31 ms. K7 `PASS` terhadap target ≤25 ms. Run terdahulu 37,73 ms tumpang tindih dengan suite hermetik aktif dan mencerminkan beban CPU, bukan regresi B2. `engine.js` reduce dan dependensinya tidak berubah dari B0. K8 (25,95 ms), K9 (9,02 MiB) dan K11 lulus. Bukti pengukuran dan suite final ada di direktori evidence B2 pada workspace luar repository.

Rekomendasi pasca-B2: ACE JS/TS, Graph TS, ACO, AWA Context, konsolidasi orchestration/discovery, dan integritas AQSA `KEEP` berdasarkan bukti fungsi yang ada. Migrasi Rust dan perluasan baru `DEFERRED`; keputusan untuk melanjutkan B3 menunggu penerimaan B2. K12/K13 `NOT_MET` dengan pengecualian Owner yang sama. UI independen tetap `BLOCKED`, actual-host acceptance `DEFERRED`, TP08 kandidat B2 `NOT_TESTED`, dan rilis v2.0.0 tetap `HOLD`.

**Status:** `B2_IMPLEMENTATION: PASS`, `B2_LOCAL_ACCEPTANCE: PASS`, `B2_INTEGRATION: PASS`, `B2_EXACT_SHA_CI: PASS`, `B2_TECHNICAL_READINESS: GO`, `POST_B2_OWNER_DECISION: PENDING` untuk keputusan B3, `RELEASE_READINESS: HOLD`. Fast-init SQLite concurrency tetap `DEFERRED`, AFYX-428 tetap limitation diterima dengan monitoring, dan batasan legacy writers tetap berlaku.

## Ringkasan siap Jira AFYX-460

B2 mempertahankan ACE JS/TS dan Graph TS; K6 `PASS` 12,80–13,02× dengan output identik; pembacaan metadata turun dari delapan menjadi dua per workflow. K7 `PASS` 23,31 ms terhadap ambang ≤25 ms. Tes terfokus 66/66 dan K16 874 lulus, 0 gagal, 12 skip; delapan workflow exact-SHA berakhir sukses setelah satu retry terarah Graph Windows. Kegagalan awal assertion shutdown daemon tetap dicatat dengan akar sebab `INCONCLUSIVE`. K12/K13 tetap `NOT_MET` dengan pengecualian Owner. TP08 kandidat `NOT_TESTED`, actual-host `DEFERRED`, UI `BLOCKED`, dan SQLite fast-init concurrency `DEFERRED`. B2 technical readiness `GO`; keputusan Owner pasca-B2 untuk B3 masih pending. Rilis `HOLD`. Tidak ada perubahan Jira.

## Integrasi akhir B2

Kandidat sumber B2 ada pada commit `44040b90eb9b7a05e2c6a14913d7c53fd5fd95a8`, branch `dev`, remote `origin/dev`. Delapan workflow applicable menguji exact SHA tersebut dan semuanya berakhir `success`:

| Workflow | Run |
|---|---|
| CI | [50653735842](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735842) |
| Tool family routing contract | [50653735870](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735870) |
| MB12 Native Capability Acceptance | [50653735754](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735754) |
| Phase 8 Representative Dogfood | [50653735756](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735756) |
| Installer UX v2 native acceptance | [50653735926](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735926) |
| Afyx Context Build | [50653735911](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735911) |
| Afyx Graph Build | [50653735772](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735772) — attempt 2 |
| Windows Unified Installer CI | [50653735933](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/50653735933) |

Percobaan awal Afyx Graph Build Windows gagal pada `afyx-graph/engine/__tests__/mcp-daemon.test.ts:373`: daemon tidak terdeteksi keluar dalam batas delapan detik (6112 lulus, 1 gagal, 33 skip). Baseline B0 Windows pada run `50634703360` meluluskan tes yang sama dalam 5712 ms (6113 lulus, 33 skip); file di bawah `afyx-graph/` tidak berubah antara B0 dan kandidat. Retry hanya pada job Windows di SHA sama lulus seluruh unit test, regression, semantic, smoke, kompatibilitas, dan installer. Akar sebab tetap `INCONCLUSIVE`; dugaan variasi scheduler/timing belum dikonfirmasi. Assertion dan timeout tidak diubah, kegagalan awal dipertahankan dalam riwayat, dan hasil akhir workflow `PASS`.

Keputusan akhir: B2 teknis `GO` berdasarkan acceptance lokal dan exact-SHA CI final. Risiko reliabilitas test daemon Windows dicatat untuk pemantauan. `POST_B2_OWNER_DECISION` tetap `PENDING`; status teknis tidak mengotorisasi B3. Rilis v2.0.0 tetap `HOLD`.

## Rekonsiliasi Keputusan Owner 21 Desember 2026 & Aktivasi B3

Pada 21 Desember 2026, Owner menyetujui penutupan administratif dan teknis B0–B2 serta mengotorisasi aktivasi **Master Task B3 — AFYX Adaptive UI/UX Assurance (`AFYX-429`–`435`)**:

- **Keputusan Batch:** B0 `ACCEPTED`, B1 `APPROVED`, B2 `ACCEPTED`, Post-B2 Owner Decision `APPROVED`, RR-01 `ACCEPTED` pada `460b834bec26fc7ee5b00a66316f441ecb112804` (6/6 exact-SHA CI `success`: `50756707320`, `50756707209`, `50756707211`, `50756707201`, `50756707222`, `50756707189`).
- **Rekonsiliasi Jira:** `AFYX-424`–`428` (`Done`), `AFYX-436`–`441` (`Done`), `AFYX-460` (`Done`).
- **Keputusan Arsitektur Terkunci:** ACE JS/TS `KEEP`, Graph TypeScript `KEEP`, ACO native optimization `KEEP`, AWA Context optimization `KEEP`, orchestration/discovery consolidation `KEEP`, AQSA evidence integrity `KEEP`, tambahan optimasi B2 tanpa profil `STOP`, ACE Rust migration `DEFERRED`, tambahan PoC `AFYX-440` `NOT_APPLICABLE`.
- **Peta Jalan 9-Batch Terkunci:** `B0 → B1 → B2 → B3 AUA → B4 UHC/PXR → B5 AWA → B6 AQSA → B7 TP07/TP08 → B8 Official Release`.
- **Kontrak Schema Historis:** Kompatibilitas read-only schema v9 pada `FileReader` (`460b834`) diterima. Tidak ada kontrak wajib read-only komprehensif untuk schema v8; schema v8 didukung melalui migrasi writer `runMigrations` (v8→v10) dan `FileReader` memproyeksikan `0 AS generated` secara aman.
- **Sisa Register Residual:** `RR-01` `PASS` (`460b834`), `RR-02` `MONITOR`, `RR-03` `MONITOR`, `RR-04` `KEEP`, `RR-05` `KEEP`, `RR-06` `KEEP`, `RR-07` `DEFERRED`, `RR-08` `BLOCKED` (tanpa label independen), `RR-09` `DEFERRED`/`BLOCKED`, `RR-10` `PENDING`, Rust migration `DEFERRED`.
- **Batas B3 & Rilis:** AUA-06 (`AFYX-435`) disetujui untuk `DEFERRED` ke rilis resmi B8; `B3_OWNER_DECISION: PENDING`, `RELEASE_READINESS: HOLD`.
