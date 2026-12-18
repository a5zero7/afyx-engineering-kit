# TP08 — Live Host Routing & Effectiveness Acceptance Addendum

**Tanggal dokumentasi:** 19 Desember 2026  
**Repositori:** `a5zero7/afyx-engineering-kit`  
**Branch baseline:** `dev`  
**Candidate baseline:** `fa88897550044556ecb72fdf1790659e13b4febc` (`fa88897`)  
**Historical TP08 Stage A:** `605a7a9`  
**Source implementation:** `NO_CHANGE`  
**Release:** `v2.0.0 — NO_GO / HOLD`

Dokumen ini mengoreksi interpretasi acceptance TP08. Tujuannya memisahkan kontrak produk, deterministic local execution, hasil historis live model, dan bukti kandidat terbaru. Dokumen ini tidak mengubah kontrak produk atau menyatakan benchmark live telah dilakukan.

## 1. Ringkasan keputusan

Kontrak produk saat ini menyatakan:

> Router decision only. A host may still choose a tool.

Dengan kontrak tersebut, AFYX menyediakan kapabilitas dan keputusan routing yang dapat digunakan; AFYX tidak menjamin host atau model harus memilih tool AFYX sebelum model memilih tool lain.

Hasil historis TP08 Stage A pada `605a7a9` menunjukkan model memilih native tools dan tidak memanggil tool AFYX pada 12 sesi. Itu merupakan **observasi pemilihan tool model pada konfigurasi yang diuji**, bukan bukti mandiri bahwa implementasi AFYX rusak atau melanggar kontrak produk.

Orkestrator lokal terbukti bekerja saat `afyx_workflow` dipanggil. Host adapter tidak memiliki pre-model dispatch hook. Menambahkan hook pre-dispatch atau router kedua tidak dibenarkan oleh kontrak saat ini dan tidak dilakukan.

**Keputusan implementasi: `NO_CHANGE`.** Tidak ada source code yang dimodifikasi dalam pekerjaan ini.

## 2. Baseline dan provenance

### 2.1 Baseline Git

- Remote repository: `https://github.com/a5zero7/afyx-engineering-kit`
- Branch: `dev`
- Remote ref `dev` diverifikasi pada dokumentasi ini: `fa88897550044556ecb72fdf1790659e13b4febc`.
- Laporan operator menyatakan working tree bersih dan tidak ada proses penulis Git/Codex/Claude/OpenCode lain saat inspeksi.
- Working tree lokal dan proses pada mesin operator tidak dapat diperiksa ulang melalui pembaruan dokumentasi GitHub ini; klaim tersebut dipertahankan sebagai **operator-reported evidence**, bukan pemeriksaan lokal independen oleh penulis addendum.

### 2.2 Sumber bukti

| Bukti | Provenance | Batas interpretasi |
|---|---|---|
| Remote `dev` HEAD `fa88897` | Diverifikasi melalui GitHub pada saat penulisan | Snapshot ref; tidak membuktikan keadaan working tree lokal |
| Enam workflow CI pada `fa88897` | Diverifikasi melalui GitHub Actions | CI success bukan pengganti live model acceptance |
| `62/62` deterministic tests | Hasil eksekusi yang dilaporkan operator | Tidak dieksekusi ulang dalam pekerjaan dokumentasi ini |
| TP08 Stage A `0/12` | Transkrip historis yang dilaporkan operator pada `605a7a9` | Tidak boleh dipindahkan menjadi hasil kandidat `fa88897` |
| Ukuran instruksi dan probe dispatch | Pengukuran yang dilaporkan operator | Probe degraded bukan benchmark runtime kandidat |
| TP05 frozen corpus dan reviewer handoff | Bukti integritas yang dilaporkan operator | Independent labels belum tersedia |

## 3. Arsitektur host dan batas kontrak

| Tahap | Hasil inspeksi | Makna |
|---|---|---|
| Capability discovery | **TERBUKTI** | MCP `afyx_graph` dan `afyx_workflow` terhubung; empat MCP tools dan tiga skills terlihat pada `system:init` dalam transkrip yang diperiksa |
| Recommendation di dalam AFYX | **TERBUKTI SECARA LOKAL** | `classifyTaskIntent`, `resolveAfyxCapabilityRoute`, dan `resolveAssuranceLevel` dipanggil oleh universal runtime di dalam `afyx_workflow` |
| Pre-model host recommendation | **TIDAK DIIMPLEMENTASIKAN** | Tidak ditemukan `UserPromptSubmit` atau `PreToolUse` hook pada adapter host yang memanggil orchestrator sebelum model memilih tool |
| Dispatch | **HOST/MODEL-SELECTED** | Host menyajikan instruksi dan deskripsi tool; pemilihan tool tetap berada pada model/host |
| Consumption pada live TP08 Stage A | **TIDAK TERJADI DALAM SAMPEL** | Tidak ada pemanggilan tool AFYX pada 12 sesi historis |
| Consumption melalui deterministic local workflow | **LULUS DALAM UJI LOKAL** | Orkestrator dan jalur workflow berjalan ketika dipanggil dalam pengujian deterministik |

### 3.1 Interpretasi hasil historis

Pada TP08 Stage A, commit `605a7a9`, model `claude-sonnet-5-5` memilih native tools seperti `Grep`, `Read`, dan `Bash` pada 12 dari 12 sesi. MCP tools dan skills terlihat oleh model, tetapi tidak dipilih.

Pernyataan yang didukung bukti:

> Pada konfigurasi historis yang diuji, model tidak memilih tool AFYX meskipun tool tersedia. Perilaku ini sesuai dengan kontrak routing opsional yang berlaku.

Pernyataan yang **tidak** boleh disimpulkan:

- Orkestrator lokal gagal.
- MCP discovery gagal.
- AFYX menjamin aktivasi tool pada semua tugas relevan.
- Kandidat `fa88897` memiliki hasil live yang sama atau berbeda.
- Model eksternal merupakan satu-satunya akar masalah universal di semua host/provider.

## 4. Acceptance matrix yang dikoreksi

| ID | Kriteria | Status | Batas |
|---|---|---|---|
| R1 | Jalur eksekusi host ditelusuri | **PASS** | Berdasarkan inspeksi kode dan transkrip yang dilaporkan |
| R2 | Discovery, recommendation, dispatch, consumption dibedakan | **PASS** | PASS untuk verifikasi dan klasifikasi tahapan, bukan klaim bahwa semua tahap selalu dieksekusi |
| R3 | Hasil pemilihan tool pada TP08 historis diidentifikasi | **PASS** | Hasil 0/12 adalah observasi pada `605a7a9` |
| R4 | Tidak ada router duplikat atau perubahan spekulatif | **PASS** | Implementasi source tetap `NO_CHANGE` |
| R5a | Tugas relevan mengaktifkan Graph melalui workflow lokal saat workflow dipanggil | **PASS** | Deterministic local test evidence: 62/62 dilaporkan PASS |
| R5b | Host wajib melakukan routing sebelum model memilih tool | **NOT_APPLICABLE** | Bukan kewajiban dalam kontrak produk saat ini |
| R5c | Aktivasi live host pada kandidat `fa88897` | **NOT_TESTED** | Belum ada benchmark live kandidat |
| R6 | Tugas sederhana/tidak relevan menghindari Graph yang tidak diperlukan | **PASS** | Dalam cakupan deterministic local tests yang dilaporkan |
| R7 | Otorisasi, validasi argumen, timeout, dan fallback aman | **PASS** | Dalam cakupan deterministic local tests yang dilaporkan |
| R8a | Deterministic local host-bridge/orchestrator integration tests | **PASS — 62/62** | Perintah dan hasil berasal dari laporan operator; tidak dijalankan ulang saat dokumentasi |
| R8b | End-to-end live host activation pada `fa88897` | **NOT_TESTED** | Discovery saja tidak membuktikan pemilihan, dispatch, atau consumption |
| R9a | Ukuran byte instruksi statis | **PASS** | Hanya ukuran byte yang dilaporkan |
| R9b | Overhead historis TP08 pada `605a7a9` | **PASS — HISTORICAL MEASUREMENT** | Tidak mewakili kandidat `fa88897` |
| R9c | Token, latency, dan resource overhead runtime kandidat `fa88897` | **NOT_TESTED** | Belum ada pengukuran kandidat yang valid |
| R10 | Tidak ada benchmark live, panggilan model, operasi Git/Jira, atau rilis tanpa otorisasi | **PASS** | Dalam cakupan pekerjaan ini |

**Catatan R5:** status `BLOCKED` untuk mandatory pre-model routing dihapus. Kriteria tersebut bukan kewajiban kontrak sekarang. Jika Owner ingin menjadikannya kewajiban, hal itu harus diproses sebagai perubahan kontrak produk dan keputusan arsitektur terpisah.

**Catatan R8:** 62/62 adalah deterministic local integration evidence, bukan bukti live model activation.

## 5. Hasil deterministic local tests

Perintah yang dilaporkan:

```bash
node --test scripts/tests/test_host_bridge.mjs scripts/tests/test_capability_orchestrator.mjs scripts/tests/test_universal_runtime.mjs
```

Hasil yang dilaporkan operator: **62/62 PASS, 0 FAIL**, durasi 3,173.17 ms.

Dijalankan ulang secara independen pada 2026-12-19, commit `f535e3f` (sumber sama dengan `fa88897`), dengan `--test-concurrency=1`: **62/62 PASS, 0 FAIL**, 6.091 ms. Test compact dan bukti Graph terkait (`test_graph_result_compaction`, `test_workflow_envelope_projection`, `test_graph_evidence_consumption`, `test_cross_repo_forge_integration`, `test_graph_context_supersede`): **30/30 PASS**.

Cakupan yang dilaporkan:
- tugas relasi relevan → Graph + Context;
- edit sederhana → direct source, tanpa invocation Graph;
- kapabilitas tidak relevan → idle;
- tool tidak tersedia → `DIRECT_SOURCE` fallback;
- penolakan otorisasi → fail-closed;
- argumen cacat → error validasi `-32602`/`-32601`;
- timeout adapter terbatas;
- follow-up duplikat/siklik ditekan;
- hasil `compact` dan `full` dipropagasikan.

Hasil ini mendukung correctness jalur lokal dalam cakupan tes tersebut. Hasil ini tidak membuktikan tool selection oleh live model.

## 6. Koreksi pengukuran overhead (R9)

### 6.1 Ukuran instruksi statis

| Item | Hasil | Jenis bukti |
|---|---:|---|
| `afyx-global-routing-policy.md` | 774 byte | Ukuran byte |
| Policy dengan marker `CLAUDE.md` | 812 byte (811 byte blok ditambah satu akhir baris) | Ukuran byte |
| `SERVER_INSTRUCTIONS` | 974 byte | Ukuran byte |

Ukuran byte tidak boleh dilabeli sebagai token.

### 6.2 Hasil historis — TP08 Stage A, `605a7a9`

| Metrik | Hasil historis | Status |
|---|---:|---|
| Fixed overhead | sekitar 1.837 token/request | Historical |
| MCP startup | sekitar 2,6 detik/session | Historical |
| Peak memory increase | sekitar 380 MB | Historical |
| G1 | +8,1% terhadap target maksimum +2% | NOT_MET |
| G2 | +27,5% terhadap target pengurangan minimal 15% | NOT_MET |
| G1–G4 | — | NOT_MET |

Semua angka pada bagian ini milik eksperimen historis `605a7a9`, bukan `fa88897`.

### 6.3 Probe dispatch pada kandidat

Laporan pengukuran menyebut percobaan pertama berakhir dengan exit code `1`. Penyebabnya **NOT_CLASSIFIED** karena diagnostic output dan root-cause evidence tidak disertakan dalam laporan.

Probe berikutnya terhadap instalasi harian `v1.8.0` menghasilkan:
- `status: DEGRADED`;
- `executionStatus: NOT_RUN`;
- durasi teramati sekitar 51–65 ms;
- output sekitar 2.091–2.545 byte.

Probe tersebut gagal melewati isolasi versi/otorisasi dan tidak mengeksekusi workflow kandidat. Karena itu angka durasi dan byte tersebut **bukan** latency atau overhead runtime kandidat `fa88897`.

Runtime kandidat yang dijalankan secara terisolasi dalam test suite dilaporkan berjalan normal. Ini adalah bukti fungsional, bukan benchmark performa.

### 6.4 Status R9

- R9a — ukuran byte instruksi statis: **PASS**.
- R9b — pengukuran historis `605a7a9`: **PASS sebagai bukti historis**, sementara target G1–G4 tetap **NOT_MET**.
- R9c — overhead runtime kandidat `fa88897`: **NOT_TESTED**.

Tidak ada dasar untuk menyatakan token, latency, startup, atau peak memory kandidat `fa88897` telah terukur.

## 7. CI kandidat

Enam workflow GitHub Actions untuk `fa88897` diverifikasi berstatus `completed/success`:

| Workflow | Run ID | Hasil |
|---|---:|---|
| Phase 8 Representative Dogfood | 50264475291 | PASS |
| Windows Unified Installer CI | 50264474984 | PASS |
| MB12 Native Capability Acceptance | 50264475141 | PASS |
| Installer UX v2 native acceptance | 50264475142 | PASS |
| CI | 50264475143 | PASS |
| Afyx Graph Build | 50264475033 | PASS |

CI PASS tidak menggantikan TP08 live effectiveness benchmark maupun TP05 independent acceptance.

## 8. Blocker dan status terpisah

### TP08
- Deterministic local integration: **PASS — 62/62** (operator-reported).
- Live activation/effectiveness pada `fa88897`: **NOT_TESTED**.
- Historical G1–G4 pada `605a7a9`: **NOT_MET**.
- Live benchmark: menunggu otorisasi Owner yang eksplisit. Tidak ada otorisasi benchmark yang diasumsikan dari dokumen ini.

### TP05 / AFYX-429
- Frozen corpus: 89 file, terdiri dari 19 React, 40 Odoo views, 15 HTML, dan 15 CSS.
- Wiring changes: 40; source blobs: 169; missing blobs: 0 (sesuai laporan integritas).
- Independent labels: **NOT_AVAILABLE**.
- AUA execution: **NOT_RUN**.
- Status: **BLOCKED** menunggu pelabelan independen oleh reviewer yang tidak terlibat dalam pembuatan UI detector.

Engineering agent tidak boleh membuat label pengganti atau menyatakan acceptance independen tanpa reviewer yang memenuhi syarat.

### Release
- `v2.0.0`: **NO_GO / HOLD**.
- `AFYX-463`: tetap terbuka; tidak ada transisi Jira dalam pekerjaan ini.
- `AFYX-429`: tetap terbuka; tidak ada transisi Jira dalam pekerjaan ini.
- Tidak ada release, tag, merge, atau publikasi yang dilakukan.

## 9. Batas tindakan dan rekomendasi

1. Pertahankan kontrak routing opsional yang berlaku. Jangan menambahkan pre-dispatch hook atau router kedua tanpa perubahan kontrak yang disetujui.
2. Jangan menjalankan benchmark live atau memanggil model eksternal tanpa otorisasi Owner yang menyebut kandidat, jumlah panggilan, dan batas biaya.
3. Jika benchmark disetujui, ukur activation, dispatch, consumption, correctness, token usage dari sumber provider yang sah, latency, dan resource pada kandidat yang identitasnya dibekukan. Pisahkan tugas Graph-relevant dari direct-source tasks.
4. Selesaikan TP05 melalui independent labeling dan AUA sesuai acceptance contract.
5. Pertahankan `NO_GO / HOLD` sampai seluruh mandatory release gates dipenuhi dan diterima.

## 10. Rekam perubahan dokumen

- Dokumen ini adalah addendum korektif untuk interpretasi TP08.
- Source implementation: **NO_CHANGE**.
- Tidak ada hasil historis yang dipindahkan menjadi hasil kandidat.
- Tidak ada missing measurement yang dinaikkan menjadi PASS.
- Tidak ada benchmark live, perubahan Jira, atau operasi release yang dilakukan.
- 2026-12-19: test deterministik pada bagian 5 dijalankan ulang secara independen (62/62 PASS). Ukuran permukaan statis diukur ulang pada `fa88897` dan sama dengan TP07 (6.550 byte, ditambah blok `CLAUDE.md` 811 byte). Source implementation tetap **NO_CHANGE**.
