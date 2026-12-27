# AFYX Engineering Kit — Catatan rilis dan verifikasi

## Tata Kelola Pengembangan Permanen & Versioning Definition of Done (AQSA-03 / AQSA-06)

Aturan berikut berlaku permanen sebagai bagian dari *Definition of Done* pada repositori AFYX:

### 1. Universal Compatibility
- Implementasi, uji unit, dan uji integrasi umum harus bersifat **provider-agnostic, model-agnostic, dan agent-agnostic** secara default (pemilihan tool berbasis kapabilitas, tanpa mewajibkan model, reasoning effort, atau provider tertentu).
- Bila validasi interoperabilitas coding-agent nyata diperlukan, target eksplisit wajib mencakup **Antigravity**, **Codex**, dan **Claude Code** dengan bukti aktual per host (eksekusi mock tidak boleh menggantikan penerimaan host nyata).

### 2. Risk-Based Development
- **Development First**: gunakan validasi terdampak minimum yang memadai, reuse bukti yang masih valid, dan gerbang integrasi wajib pada batas integrasi (`dev`).
- Hindari audit ulang atau lapisan penerimaan yang redundan; benchmark produk komprehensif tetap berada pada agenda evaluasi akhir.

### 3. Independent Component Semantic Versioning
Setiap perubahan material pada komponen atau bundel AFYX wajib memenuhi gerbang berikut sebelum commit integrasi:

1. **Klasifikasi SemVer (`MAJOR.MINOR.PATCH`)**: `PATCH` (perbaikan bug/keamanan/optimasi internal kompatibel), `MINOR` (fitur aditif kompatibel), `MAJOR` (perubahan kontrak publik yang tidak kompatibel atau promosi stabil awal). Komponen yang tidak berubah material tidak dinaikkan versinya, dan pekerjaan validasi-saja tidak memicu kenaikan versi ulang.
2. **Sinkronisasi Metadata**: Perbarui `package.json`, `package-lock.json` (bila ada), `skills/*/SKILL.md#metadata.version`, `afyx-context.json`/`afyx-forge.json`/`afyx-graph.json`/`metadata.json`, `scripts/components.json`, dan `CHANGELOG.md` secara bersamaan sambil menjaga versi skema/protokol tetap independen.
3. **Pelabelan Maturitas Jujur**: Label `Preview` / `technical-alpha` hanya dihapus bila bukti uji & CI lintas OS terverifikasi memadai; rilis publik yang sudah terbit (`v1.8.0`) dan tag historis tetap *immutable*.
4. **Identitas Pengembangan & Konsolidasi Rilis**: Gunakan versi pengembangan belum terbit (mis. `1.9.0-dev.2`) di `dev` sebelum rilis resmi; kenaikan versi pengembangan tidak memberi otorisasi rilis publik. Konsolidasikan perubahan ke rilis bundel terencana (gunakan PATCH terpisah hanya bila terjustifikasi dan diotorisasi).

## V2.0.0 — Belum dirilis: HOLD / NO_GO

Implementasi yang selesai tidak berarti diterima atau boleh dirilis. Semua baris di bawah wajib, kecuali disebut bersyarat.

| Gerbang | Status | Yang diperlukan |
|---|---|---|
| Fungsi, keamanan, dan daur hidup pemasangan | Lulus CI Windows, Linux, macOS ARM, dan Intel pada `dbd07db`. Perubahan sesudahnya (panggilan Graph pertama, `status`, jawaban pertanyaan pemanggil, catatan kesegaran, penggantian berkas di Windows, dan Node terendah untuk Graph) diuji di Windows dan Linux lokal | CI pada SHA final, termasuk macOS |
| Paket final | Dicatat di luar repositori, karena digest paket mencakup dokumen ini. Paket `dbd07db` (`0d4e6d341bd859bc682ed4ccadb4b5e8c63b7ddcb5e4ed9beccc72475202f3e6`) identik di CI, Windows, dan Linux | Paket CI dari SHA final yang identik dengan build lokal |
| Efektivitas dengan model (RR-09) | `NOT_TESTED` pada SHA final. Tahap A pada `42d2d95`: 3 dari 4 tugas selesai di kedua sisi dan tool AFYX tidak pernah dipakai. Penyaringan build diagnostik dengan deskripsi tool yang sama: Graph dipakai pada 3 dari 6 tugas relasi, jawaban benar setara, belum ada bukti manfaat | Kampanye formal yang diotorisasi Owner |
| Sesi host nyata (RR-07) | `NOT_TESTED` | Satu sesi Claude Code, satu sesi Codex, dan satu sesi Antigravity. Antigravity wajib karena aturan Universal Compatibility di atas; penggantinya hanya pengecualian tertulis Owner. Claude Desktop bila ingin diklaim |
| Tinjauan UI independen (RR-08) dan penerimaan akhir B3 | `BLOCKED` | Dua pelabel yang bukan penulis kode |
| Panggilan Graph pertama per sesi (K1) | Memenuhi batas acuan ditambah 0,5 detik (506 dan 508 ms) pada build lokal 27 Desember 2026: median 221 ms (bersih) dan 237 ms (ada perubahan) langsung, 359 dan 353 ms dengan daemon; dari 20 panggilan, yang terlama 388 ms. Acuannya `acff681`, 6 dan 8 ms (1.692 dan 1.656 berkas, satu mesin Windows). Pada dua pengukuran sebelumnya, saat mesin sibuk atau prosesor diperlambat, mediannya juga memenuhi, tetapi 4 dari 20 panggilan lewat daemon memakan 516–564 ms. Kandidat `dbd07db` dan sebelumnya tetap tercatat `FAIL` | Ukur ulang pada paket CI final |
| `afyx-graph status` ≤ 600 ms (AFYX-425) | Memenuhi pada build yang sama: median 268 ms (bersih) dan 299 ms (ada perubahan) | Ukur ulang pada paket CI final |
| Pemakaian serentak | Terukur dengan Codex 0.177.3 di satu mesin Windows (model tiruan lokal): semua sesi mendapat kedua server bila paling banyak delapan sesi dimulai bersamaan, enam bila separuh prosesor sibuk. Pada `dbd07db`: empat dan dua | Tidak ada; batasnya tertulis di `docs/COMPONENTS.md` |
| Atestasi npm, tag, dan publikasi | `NOT_TESTED` | Otorisasi rilis |

## V1.6.0 — AIEO & Konsolidasi Universal Usage Intelligence (`AFYX-408`–`AFYX-413`)

| Gerbang | Bukti dan syarat |
|---|---|
| `AIEO` (A1–A5) | Eksekusi batch terkendali pada hop-0 yang aman (`NON_BATCHABLE_CAPABILITIES` & mutasi dikecualikan), penggabungan rentang baris terpadu dengan `1` open/read, pemadatan diagnostik `CliCompactor` bebas ANSI/noise dengan head+tail/`ROOT_CAUSE`, pengikatan trust boundary kriptografis `AfyxEngineeringMemory.promoteLearning()` + `WorkLedger` lintas proyek (tumpang-tindih `ledgerId`/`affectedFiles`/`key` semata ditolak), serta aktivasi adapter terpadu di `afyx-capability-orchestrator.mjs`. |
| Konsolidasi `afyx-usage-intelligence` | Kemampuan netral lintas provider (`codex`, `claude`, `antigravity` eksplisit `NOT_AVAILABLE`), artefak netral (`install-afyx-usage-intelligence.ps1`, `afyx-usage-doctor.ps1`, `afyx-usage-pricing.json`, `afyx-usage-latest.json`, `AFYX_USAGE_DEBUG`), alias kompatibilitas mundur Codex tetap aktif tanpa penghitungan ganda, serta korelasi outcome tugas lokal via `afyx-context/src/usage.js`. |
| Versi & Deferral | Rilis minor kompatibel **`1.6.0`** di atas baseline `v1.5.0` (`5a89af06`). Evaluasi model langsung (A/B/C), penerimaan host manusia eksternal, Forge otonom (A8), Expert Preview, B7 `INCONCLUSIVE`, Graph `1.2.1`, dan EXE standalone tetap ditunda. |

## V1.5.0 — AFYX Adaptive Engineering System & Final Assurance (`AFYX-401`–`AFYX-407`)

| Gerbang | Bukti dan syarat |
|---|---|
| `AFYX-402`–`AFYX-407` & `R01`–`R05` | `R01` invalidasi mutasi material `WorkLedger`, `R02` eksekusi Host Bridge MCP terpasang (`afyx-work-ledger` & `afyx-engineering-memory`, isolasi lintas proyek, fail-closed tanpa konteks proyek, pembundelan `afyx-context/src/*`), `R03` penegakan batas amplop JSON `maxContextBytes`, `R04` benchmark deterministik `1.4.2` vs `1.5.0`, dan `R05` pembersihan `README.md` lulus seluruh uji `test_aes_*.mjs` dan `afyx-context` (`114/114`). |
| Kompatibilitas | Rilis minor `1.5.0` mempertahankan kompatibilitas mundur CLI, preset (`minimal`, `recommended`, `custom`, `full`), serta antarmuka `afyx_workflow` dan `afyx_capabilities`. |
| Distribusi | Kandidat `1.5.0` memerlukan `DEV_CI` (`8/8`), `MAIN_CI` (`5/5`), dan `TAG_CI` (`4/4`) pada SHA yang sama, provenance npm, paritas byte 3-arah, smoke publik terisolasi, serta pembaruan instalasi harian Owner. |

## V1.4.2 — Perbaikan Lifecycle Probe, Masking Batch, Locator, & P2 (`AFYX-398`–`AFYX-400`)

| Gerbang | Bukti dan syarat |
|---|---|
| AFYX-398 | Masking batch internal (`internal: true`, `<= 10` perintah agen untuk 600 input, `Promise.allSettled`, fail-closed `BROWSER_MASK_FAILED`) dan prefilter superset tahap-1 (`BROWSER_LOCATOR_SCAN_LIMIT`, `>=2 matches`) lulus regresi `test_browser_*.mjs` (48/48). |
| AFYX-399 | Normalisasi `authorize`, root bawaan `AFYX_INSTALL_ROOT`, exit code `2` untuk flag tidak dikenal, serta penyelarasan `afyx_workflow` pada `verify.sh` lulus `test_lifecycle_probe.mjs`. |
| AFYX-400 | Pemulihan UTF-8 BOM `uninstall.ps1`, deteksi Linux `/proc/<pid>/exe` + `/proc/<pid>/cmdline`, pemeriksaan ulang `budgetChars` ACE pasca-`skippedExpiredDigests`, detail `PARTIAL` `uninstall.sh`, pembersihan `evidence.mjs`, dan pembaruan dokumen kontrak lulus seluruh regresi dan gerbang wajib. |
| Distribusi | Kandidat `1.4.2` memerlukan `DEV_CI`, `MAIN_CI`, dan `TAG_CI` pada SHA yang sama, provenance npm, paritas byte 3-arah, serta smoke publik terisolasi sebelum pembaruan instalasi harian. |

## V1.4.1 — Hardening Audit #6 dan Optimasi (`AFYX-395`–`AFYX-397`)

| Gerbang | Bukti dan syarat |
|---|---|
| AFYX-395 | Masking CDP `pierce: true` untuk closed shadow root & halaman 60.000 node serta prefilter locator dua tahap 50.000 node lulus regresi browser. |
| AFYX-396 | Perbaikan SemVer, partial uninstall `-All`/`--all`, deteksi `/proc/[0-9]*/comm` Linux Claude Desktop, pengembalian atomik `skippedExpiredDigests` ACE, dan backpressure pipe `64 MiB` lulus regresi terarah. |
| AFYX-397 | Pengurangan round-trip CDP `locate()`, probe lifecycle terpadu (`afyx-lifecycle-probe.mjs`), dan pemadatan token MCP Graph (`<= 10.240 bytes`) lulus regresi penuh dan benchmark. |
| Distribusi | Kandidat `1.4.1` memerlukan `DEV_CI`, `MAIN_CI`, dan `TAG_CI` pada SHA yang sama, verifikasi provenance npm, paritas byte 3-arah, serta lifecycle publik sebelum pembaruan instalasi harian. |

## V1.4.0 — Browser DevTools dan Audit #5

| Gerbang | Bukti dan syarat |
|---|---|
| AFYX-387 | Browser DevTools native diterima melalui fixture Windows, Linux, dan macOS CI. WSL2 lokal tetap `NOT_TESTED` karena Chromium native tidak tersedia. |
| AFYX-392–394 | Penutupan Audit #5 merekam regresi browser, drift, lifecycle provider, dan lima gerbang lokal pada `588a520`. Kandidat pra-bump `101cc7b` lulus tujuh workflow DEV_CI setelah koreksi CLI portabel dan fixture. |
| Distribusi | Kandidat 1.4.0 memerlukan DEV_CI, MAIN_CI, dan TAG_CI pada SHA yang sama. Receipt rilis mencatat verifikasi provenance npm, paritas tiga sumber, dan lifecycle publik sebelum pembaruan instalasi harian. |

Cakupan distribusi menggunakan npm dan GitHub Release. Graph standalone tetap `1.2.1` dan distribusi EXE Windows standalone tetap ditunda.

## V1.3.5 — Audit #4 dan kesiapan rilis (2026-12-01)

| Gerbang | Status checkpoint | Bukti |
|---|---|---|
| AFYX-389 | `PASS` fixture | Output teks Claude, CLI bawaan ekstensi, dan drift komponen serta digest Graph diverifikasi melalui fixture terisolasi. |
| AFYX-390 | `PASS` fixture | ACE dan Forge lulus rangkaian regresi lokal. Fixture Windows dan Ubuntu WSL2 memverifikasi penghentian Host Bridge, alur uninstall parsial, dan deteksi drift tanpa preset. |
| AFYX-391 | `PASS` fixture | Konfigurasi dan ownership MCP Desktop, arsip skill, deteksi IDE, pemindahan workspace, serta byte di luar blok `CLAUDE.md` diuji. Status koneksi aplikasi dan autentikasi akun mengikuti verifikasi host tersendiri. |
| Kandidat dan distribusi | `PENDING_CI` | DEV_CI dan MAIN_CI wajib hijau pada satu SHA. TAG_CI, provenance npm, paritas tiga sumber, dan lifecycle publik wajib diverifikasi sebelum pembaruan harian dan penutupan Jira. |

Versi Graph standalone tetap `1.2.1`. Batas penerimaan dan distribusi yang disetujui Owner pada rilis sebelumnya tetap berlaku.

## V1.3.4 — Rekonsiliasi V1.3.3 & Perbaikan Residual Installer/Runtime (2026-11-30)

- **Rekonsiliasi V1.3.3:** V1.3.3 dicatat sebagai *bump* pengembangan perantara pada `dev` (`53a3eff`) yang **tidak** memiliki tag `v1.3.3`, GitHub Release `v1.3.3`, maupun paket npm `1.3.3`. Seluruh tag historis (`v1.3.0`, `v1.3.1`, `v1.3.2`) dipertahankan *immutable*.
- **Cakupan Perbaikan V1.3.4 (`AFYX-388` & `AFYX-375`, Checkpoint #11534–#11535):**
  - `IN-01`: Deteksi drift runtime berbasis `source_revision` dan digest SHA-256 pada `install.ps1`/`install.sh`/`verify.ps1`/`verify.sh` serta penolakan cache lokal usang `afyx-graph/engine/release/`.
  - `IN-02`: Penghapusan `--project-root` permanen pada pendaftaran MCP `afyx_workflow` berscope `global`/`user` di `afyx-claude-integration.mjs` (selaras dengan Codex & Antigravity) dan perbaikan otomatis `--project-root` basi saat `update`/`repair`.
  - `B10`, `N8`, `N10`, `N11`, `N12`: Penyelarasan `--claude-host`, pelaporan `PARTIAL` untuk `uninstall --all`, staging atomik sibling pada `resolve-git-release-artifacts.mjs`, rotasi rollback skill 3-langkah, dan syarat kepemilikan terverifikasi pada uninstall Antigravity.
  - `B14`, `N4`, `N7`, Host Bridge P1: Sliding freshness `contentTtlMs`, `collectExpired({ maxDeletes: 16 })` pasca-persistensi, batas memori UTF-8 pada `failureLines`, serta framing stdin inkremental dan antrean request terbatas di `afyx-host-bridge.mjs`.
  - Penambahan `test_installer_residual_audit3.mjs` dan `test_host_bridge_resource_limits.mjs` ke workflow `ci.yml` lintas OS.

## V1.3.3 — Checkpoint korektif pra-publikasi (2026-11-30)

| Gerbang | Status checkpoint | Bukti |
|---|---|---|
| TAG_CI historis V1.3.2 | `FAIL` | [Run 46300453851](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46300453851) gagal pada kedua job acceptance. Job publish dilewati. Tag tetap immutable. |
| Retest artefak beku V1.3.2 | `PASS` | `dc94d8529414ac2c7d74963027a2342438984a6e`, SHA-256 `c3f60b9d4526e3fd68b99ced1c5c5c93788851381d2f1eff55a96627bc5301d4`. Windows dan Ubuntu WSL2 masing-masing 14 skenario lulus pada run penuh, lalu skenario terintegrasi lulus pada retest terarah. SHA-256 dan SHA-512 tetap sama. |
| Kontrak installer AFYX-388 | `PASS` pada kandidat beku | Standalone memverifikasi absennya proyeksi pada lima root. Integrasi memverifikasi proyeksi dan kepemilikan di semua root, Claude extension-only sintetis, verifikasi gagal saat skill terpilih hilang, dua update untuk repair dan idempotensi, serta uninstall selektif dan preservasi data asing. |
| Gerbang pra-tag V1.3.3 | `PENDING_CI` | Installer UX mengunduh artefak dari job kandidat, memverifikasi SHA dan digests, serta mewajibkan smoke Linux/Windows dan TUI UI Architect. |
| TAG_CI, distribusi dan lifecycle publik V1.3.3 | `PENDING` | Bukti penerimaan kandidat 1.3.3, provenance, paritas tiga arah, dan lifecycle publik dicatat pada receipt eksekusi setelah ada hasil. |

Batas rilis yang disetujui Owner tetap berlaku, termasuk N4, N15, Engineering Expert Preview, penundaan acceptance eksternal dan independen, B7 tertutup dengan utility `INCONCLUSIVE` serta cadangan 1, dan penundaan Windows EXE standalone.

## V1.3.2 — Checkpoint korektif pra-publikasi (2026-11-29)

**Status:** koreksi AFYX-388 diterapkan. Validasi working-source dan lima gerbang repository lokal telah lulus pada checkpoint sebelumnya; DEV_CI/MAIN_CI pada SHA final, kandidat persis, tag, publikasi, dan public acceptance tetap menunggu. Bagian ini tidak menyatakan V1.3.2 tersedia untuk publik. Identitas rilis final dan hasil pasca-tag harus dicatat pada receipt rilis dan Jira.

**Akar masalah terverifikasi:** manifest sudah mendaftarkan `afyx-ui-architect` sebagai komponen skill opsional dan TUI dapat merencanakan seleksinya, tetapi dispatch installer PowerShell/Bash tidak memasukkan ID tersebut ke seluruh daftar komponen, definisi skill, dan proyeksi. Verify/doctor juga tidak menampilkan status komponen opsional secara konsisten. Tarball npm V1.3.1 terverifikasi dengan SHA-256 `361ed4811a461b11fc4859674a96c03a79b908d7a526e85dd82e06436c66785e` dan source `e64b3891a98e2a3ab8a06bbdc889dbb48191a31f`; smoke terarah mereproduksi instalasi terpilih tanpa skill serta `Plan/afyx-ui-architect - MISSING; ownership=NONE; repair=INSTALL`.

**Perubahan:** kedua backend installer kini mengakui komponen terpilih, memasang dan memproyeksikannya melalui lifecycle skill yang ada, dan menyediakan status untuk verify/doctor. Ketika tidak dipilih, UI Architect tetap opsional dan tidak dipasang otomatis. Ownership asing/korup tetap mengikuti penolakan lifecycle yang ada. Regression mencakup install, verifikasi, missing-selected negative case, repair/update, idempotensi, proyeksi enam root, targeted/full uninstall, preservasi file asing, minimal/opsional, serta jalur TUI custom. Tidak ada perubahan pada kebijakan preset.

| Acceptance | Status | Bukti dan batas |
|---|---|---|
| Reproduksi V1.3.1 | `PASS` | Tarball npm historis di `C:\Users\afif\AppData\Local\Temp\afyx-v131-residual-11530\public-evidence`; SHA dan source dicatat di atas. Baseline test gagal pada komponen terpilih seperti yang diharapkan. |
| Lifecycle Windows pada working source | `PASS` | Receipt `afyx-v132-ui-architect-acceptance-20261129\lifecycle-28956\lifecycle-acceptance.json`; sembilan operasi, termasuk satu negative verify yang memang harus gagal; keenam root skill dan hash konten diverifikasi. |
| TUI custom pada working source | `PASS` | Receipt `tui-esc-acceptance-20261129\acceptance-result.json`; `custom-ui`, hanya `afyx-ui-architect`, install/verify exit 0, `Plan/afyx-ui-architect: OK`, tanpa penulisan profil harian. Ini diagnostik working source, bukan exact-artifact acceptance. |
| Gerbang repository pada working source | `PASS` | Ownership native, legacy identity, Graph, component, workspace hygiene self-tests, dan `git diff --check` lulus pada checkpoint lokal. Kandidat tetap perlu melewati CI sesuai SHA. |
| Instalasi tujuh komponen Windows pada working tree kotor | `FAIL — CACHE FIXTURE` | Pengujian berhenti sebelum UI Architect karena cache arsip Graph bertanda `66911bb` ditolak terhadap sumber `e64b389` yang kotor. Ini bukan bukti acceptance produk dan tidak boleh dihitung PASS; kandidat CI bersih harus menjalankan acceptance paket yang sama. |
| POSIX dan gerbang repository pada source final | `PENDING` | Harus lulus pada DEV_CI/MAIN_CI setelah commit. |
| Exact-artifact acceptance sebelum publikasi | `PENDING` | TAG_CI menjalankan package smoke pada arsip staging yang sama di Ubuntu dan Windows; smoke memuat seluruh komponen `full` yang didukung platform serta UI Architect eksplisit, dan gate Linux juga menjalankan TUI custom terhadap arsip tersebut. |
| Tag, provenance, distribusi, parity, dan public lifecycle | `PENDING` | Belum ada identitas V1.3.2 yang boleh dinyatakan publik sebelum seluruh gate aktual lulus. |

Disposisi scope V1.3.1 tetap berlaku tanpa perubahan: N4 adalah batas retensi yang diterima; N15 fail-closed di luar isolasi terverifikasi; Engineering Expert tetap preview; Claude eksternal, pilot macOS, D.6, dan T07 tetap `DEFERRED_BY_OWNER_SCOPE`; B7 tetap tertutup dengan utilitas `INCONCLUSIVE` dan satu cadangan tak teralokasi; distribusi npm/GitHub tetap berlaku dan standalone Windows EXE tetap ditunda.

## V1.3.1 — Status Penerimaan Final (2026-11-29)

### Ringkasan otoritatif saat finalisasi

Rilis V1.3.1 memakai distribusi `NPM_DISTRIBUTION` dan GitHub Release; standalone Windows EXE tetap `DEFER_STANDALONE_WINDOWS_EXE`. Kandidat CI yang saat ini telah diverifikasi berasal dari `66911bb17b278b034537ed4f7c423882c4e0eb19`, bukan source final setelah pembaruan dokumen dan fixture acceptance ini. Tidak ada klaim bahwa V1.3.1 sudah tersedia untuk publik. GO final hanya dapat dicatat di receipt eksternal setelah final SHA, DEV_CI, candidate acceptance, promosi, TAG_CI, provenance, dan distribusi diverifikasi.

Owner menyetujui amendemen Phase 10 di AFYX-375 #11530: kewajiban human/external yang belum dipenuhi adalah `DEFERRED_BY_OWNER_SCOPE`, evidence historisnya tetap `BLOCKED`, dan full Private Beta acceptance `NOT_AUTHORIZED`. Disposisi ini menghapus hanya kewajiban human/external yang disebutkan dari blocker rilis terbatas V1.3.1. Phase 10 tidak dinyatakan lulus. Phase 8, Phase 9, scoped T12, security, correctness, ownership, lifecycle, provenance, CI, dan gerbang teknis Phase 11 yang berlaku tetap wajib.

| ID / kontrak | Status saat ini | Bukti dan batas |
|---|---|---|
| RC-03 — Amendemen Phase 10 | `DEFERRED_BY_OWNER_SCOPE` | Disahkan Owner pada #11530. Evidence historis `BLOCKED`; full Private Beta acceptance `NOT_AUTHORIZED`. |
| RC-04 — Smoke paket npm | `PASS` pada kandidat CI `66911bb` | Artifact run `46255762283`, ID `15307683576`; smoke tarball SHA-256 `df0ed1a67da8bd2d8aea04afc60e8ad3d55258f7e56793b2d4b50ec8cce52ac0`: 11 lulus, 0 gagal, 1 skip yang disengaja pada Windows karena Codex host tersedia, durasi 60,26 dtk. Perbaikan fixture hanya menyelaraskan nama direktori komponen kanonis, pilihan komponen eksplisit, dan `verify` dengan instalasi `--skip-provider-configuration`; tidak mengubah produk atau mengurangi assertion. Rerun memakai tarball CI yang sama, tanpa staging/rebuild. Output mentah ada di receipt eksekusi eksternal. |
| RC-05 — Akses registry npm terisolasi | `PASS` | `npm view` ke `https://registry.npmjs.org/` berhasil dengan config/cache dan home yang berada di direktori tugas. Pada pemeriksaan 2026-11-29, `latest=1.2.1` dan versi `1.3.1` belum terbit. Profil harian dan kredensial tidak dibaca/diubah. |
| RC-06 — Kandidat CI dan integritas paket | `PASS` untuk source `66911bb` | Outer archive SHA-256 `d5cf63168ceca2bbc2fc8d7a5684342f27ed6ac0e2969fa31c0faebabe1db52d`; tarball 10.380.821 byte, SHA-256 `df0ed1a67da8bd2d8aea04afc60e8ad3d55258f7e56793b2d4b50ec8cce52ac0`, SHA-512 `426a4fd9544ae3b48aeb3237e93856238fb5b9c83ac26710da9dc30c75d45249dfcfd36fe3c40605adddc3849eb6dba856de1c8d15087de57b50f2bfa8dc1305`. Source revision dan versi cocok; 260 entri aman; Graph 1.2.1; seluruh empat checksum bundel cocok dengan manifest; nol payload berekstensi `.exe`, `.dll`, `.node`, `.so`, `.dylib`; `dependencies` produksi kosong. Bukan identitas source final setelah dokumen berubah. |
| Scoped T12 — kontrak acceptance teknis | `INHERITED; final-SHA candidate check pending` | Checkpoint #11528 mencatat RT-01–RT-05, IA-02, 5/5 gerbang repository, DEV_CI 21/21, MAIN_CI 15/15, dan scoped T12 pada `bd8964a`. Perbandingan `bd8964a → 66911bb` menunjukkan 21 file berubah; kode lifecycle yang berubah selain workflow rilis adalah label versi Kit 1.3.1 dan metadata paket. Smoke RC-04 memeriksa CLI, dry-run install/update, instalasi, verify, doctor, reinstall, uninstall, dan preservasi file asing pada tarball `66911bb`. Bukti tersebut tidak menutup acceptance eksternal atau T12 umum dan harus diwarisi hanya dalam batas dampak yang tercatat. |
| RC-07 — FINAL-02 | `NOT_TESTED` | Tidak ada promosi main, tag V1.3.1, TAG_CI, npm/GitHub publication, public parity, atau public lifecycle sebelum final SHA memperoleh GO. |

### Batas V1.3.1 dan gerbang yang tetap berlaku

| Area | Disposisi saat ini |
|---|---|
| Phase 8 / Phase 9 | Evidence acceptance sebelumnya pada `bd8964a` diwarisi melalui analisis dampak perubahan; gerbang wajib dan validasi CI pada final SHA tetap diperlukan. Tidak ada klaim statistik baru. |
| Graph, Context, Forge, Odoo, Efficient Coding, Expert Preview | Perilaku yang tidak berubah diwarisi dalam scope acceptance sebelumnya. RC-04 memberi smoke package/lifecycle terarah pada kandidat `66911bb`; acceptance final artifact tetap mengikuti CI final. Graph bundle 1.2.1 tidak berubah; ACE tetap opt-in/berbatas; Forge advisory-only; Expert opt-in preview. |
| Codex, Antigravity, Claude | Acceptance teknis terdahulu diwarisi hanya dalam scope dan identitas asalnya. Claude eksternal tetap `DEFERRED_BY_OWNER_SCOPE` / evidence `BLOCKED`; tidak dijalankan model/provider acceptance baru. |
| macOS eksternal; Expert D.6; Expert T07 | `DEFERRED_BY_OWNER_SCOPE`, dengan evidence aktual `BLOCKED` atau `NOT_TESTED` sesuai kontrak. Tidak dianggap PASS. |
| N4 | `ACCEPTED_LIMITATION`: `collectExpired()` dipanggil eksplisit, batas koleksi 4.096 sesi, metadata lama dipertahankan, tanpa jaminan penghapusan fisik otomatis. |
| N15 | Model-generated validation hanya boleh jalan saat isolasi memadai terverifikasi; Linux WSL2 memakai isolasi terverifikasi. Platform lain fail closed. Job Object dan allowlist environment saja tidak diklaim sebagai isolasi filesystem/network. |
| B7 | Kampanye historis ditutup: 10/10 fungsional, 2/2 kontrol; utilitas teratribusi `INCONCLUSIVE`; satu cadangan tetap tidak dialokasikan. Tidak ada invokasi baru atau klaim efisiensi/performa universal. |
| Distribusi / provenance / signing | `NPM_DISTRIBUTION` dan GitHub Release tetap berlaku; provenance npm dan integritas exact artifact wajib lulus. Signing standalone Windows EXE ditunda bersama EXE. Tag `v1.3.0` immutable. |

Bagian di bawah menyimpan catatan historis untuk keputusan dan subjek sebelumnya. Matriks V1.3.0 yang menyebut Phase 10/11 `PASS` atau menyatakan penerimaan lain tidak mengubah status saat ini di atas dan tidak dapat dipindahkan ke source/artifact V1.3.1 tanpa analisis dampak.

## Checkpoint korektif pra-amendemen (historis, sebelum #11530)

**Keputusan saat ini: NO_GO untuk publikasi; Phase 10 BLOCKED.** Persiapan versi dan koreksi workflow publikasi dilakukan untuk mengganti kegagalan publikasi V1.3.0. Riwayat kegagalan tetap tercatat; V1.3.0 tidak dinyatakan pernah terbit di npm.

| Kewajiban | Status | Bukti dan batas |
|---|---|---|
| Root cause npm publish | CONFIRMED | Setelah artifact diunduh dan job pindah ke direktori staging, argumen tanpa awalan ./ diperlakukan sebagai package spec; run historis #46235482416 berakhir dengan npm error code 128. |
| Koreksi path dan regresi | PASS lokal | Path kandidat eksplisit, regular-file dan containment diperiksa; regresi workflow membuktikan gate exact-artifact, checksum SHA-256/SHA-512, source identity, provenance, serta instalasi tarball lokal sintetis secara offline. |
| Persiapan versi Kit | PASS lokal | Kit 1.3.1; Graph standalone tetap 1.2.1; ownership hash LF diperbarui hanya untuk shell lifecycle yang berubah. |
| Phase 10 Private Beta | BLOCKED | Roadmap kanonis mencatat W8 BLOCKED (status NOT_STARTED pada row perencanaan telah direkonsiliasi); AFYX-10 mencantumkan source state PLANNED; AFYX-250 adalah readiness gate, bukan sesi beta. Penelusuran terarah repo/Jira tidak menemukan catatan pengguna terkendali, umpan balik runtime/diagnostik, stabilisasi upgrade/konfigurasi, triase defect, atau kompatibilitas beta yang dapat diterima. |
| Penerimaan artifact dari TAG_CI | NOT_TESTED | Job penerimaan exact tarball kini menjadi prasyarat publish, tetapi belum dijalankan karena tag V1.3.1 belum boleh dibuat sebelum Phase 10 terpenuhi. |
| Promosi main, tag, npm, GitHub Release, parity publik, dan public smoke | BLOCKED / NOT_TESTED | Tidak dijalankan. npm latest yang diamati sebelum koreksi adalah 1.2.1; tidak ada tag atau release V1.3.1 pada pemeriksaan preflight. |

Cakupan yang telah disetujui tetap berlaku tanpa perluasan: N4 adalah batas PARTIAL/ACCEPTED_LIMITATION (collectExpired eksplisit, batas 4.096 sesi, metadata lama dipertahankan, tanpa jaminan penghapusan fisik otomatis); N15 PASS dengan isolasi Linux terverifikasi dan fail-closed pada host yang tidak memadai; Engineering Expert tetap preview opt-in tanpa klaim independen/komparatif. Claude Code aktual, pilot macOS eksternal, D.6 independen, dan T07 tetap DEFERRED_BY_OWNER_SCOPE dengan status bukti BLOCKED atau NOT_TESTED. B7 tetap tertutup: otorisasi awal 16, konsumsi historis 3, konsumsi B7 12, satu cadangan tidak teralokasi, fungsional 10/10 PASS, kontrol wajib 2/2 PASS, utilitas teratribusi INCONCLUSIVE; tidak ada invokasi tambahan. Kebijakan distribusi tetap NPM_DISTRIBUTION dan DEFER_STANDALONE_WINDOWS_EXE.

Jangan salin digest tarball ke sumber paket. ID run CI, SHA final, dan bukti artifact dicatat pada checkpoint AFYX-375 agar tidak menimbulkan siklus identitas.


## Kandidat v1.2.1

Kit dan Graph memakai versi `1.2.1`. Penerimaan distribusi memerlukan
kecocokan commit sumber, CI, tag, serta checksum tarball yang sama pada
GitHub Release dan npm. Verifikasi status publik melalui tag dan registry.
[Changelog](../CHANGELOG.md)

Cakupan rilis adalah tarball Kit dengan bundel Graph, launcher, dan skrip
lifecycle. Build dan attestation bundel Graph diverifikasi terpisah dari
Authenticode untuk executable Windows mandiri. Waiver AFYX-85 di bawah
berlaku untuk kandidat historis yang disebutkan di keputusan Owner.

## Rilis v1.1.0

Kit dan Graph menggunakan versi Stable `1.1.0` (berlanjut dari baseline `v1.0.2` pada
`bcfeae9` / `977b7af`). Cocokkan SHA pada manifest distribusi dengan sumber artefak yang diperiksa.

Untuk kandidat historis `AfyxSetup.exe`, Owner mengizinkan distribusi tanpa tanda tangan berdasarkan
`OWNER_SIGNING_WAIVER_V1` (AFYX-85, komentar 11458, rujukan Owner).
Status Authenticode yang diharapkan adalah `NotSigned`. Windows dapat
menampilkan peringatan SmartScreen. Verifikasi sumber, SHA-256, dan
manifest sebelum menjalankan paket. Attestation build memiliki cakupan
provenance yang terpisah dari Authenticode.

Rilis **`v1.0.2`** adalah distribusi **100% AFYX-native** (`Copyright (c) 2026 Afyx` pada
`LICENSE`) dengan nol atribusi pihak ketiga, nol berkas notice pihak ketiga, dan
nol dependensi runtime eksternal (`dependencies: {}`). Topologi riwayat Git
menyatukan dua akar (`eaa4096` dan `9adf427`) pada `1753aa76` secara bersih tanpa
mengubah riwayat terpublikasi. Dasar verifikasi provenance tercatat dalam
[rencana independensi](AFYX_INDEPENDENCE_PLAN.md#status-teknis-afyx-359).

## Cakupan rilis

- Graph menyediakan indeks lokal, penelusuran simbol dan relasi, CLI, dan MCP
  opsional. Target paket Kit mencakup bundel Graph Windows x64, Linux x64,
  macOS ARM64, dan macOS Intel x64. Pemeriksaan paket dan pengujian runtime
  pada host asli merupakan bukti terpisah.
- Context mengurangi keluaran secara lokal dan memungkinkan pemulihan bukti
  asli. Forge menyediakan perencanaan dan diagnostik engineering. Kit juga
  membawa skill Efficient Coding, Odoo Engineering, dan Engineering Expert.
  Dukungan provider serta batas tiap komponen mengikuti
  [kontrak komponen](COMPONENTS.md).
- Ikuti [panduan Kit](../README.md) untuk instalasi, pembaruan, verifikasi,
  uninstall, dan pemulihan. Runtime Graph memerlukan Node.js 22.13 atau lebih
  baru. Jalankan preview bila tersedia, simpan backup, dan gunakan opsi
  pemulihan yang sesuai dengan komponen dan host.
- Integrasi bergantung pada izin provider dan workspace. Konfigurasi milik
  pengguna, data sumber, dan profil harian tetap tunduk pada batas ownership.
  Ukuran token dan durasi teramati per sesi. Satu pasangan evaluasi tidak
  menetapkan penghematan umum atau keunggulan pada host lain.

## Dasar keputusan dan gerbang

Snapshot Owner untuk promosi mencatat **361 dari 363 Done**, dengan
AFYX-87 dan AFYX-11 masih terbuka. Snapshot itu mencatat AFYX-346, AFYX-8, dan AFYX-359 Done berdasarkan
keputusan Owner. Status Jira tersebut belum dibaca ulang lewat konektor.
Bukti teknis OFF/ON sebelumnya menunjukkan satu panggilan Graph di sesi ON,
dengan batas pada atribusi jawaban, persetujuan MCP, dan review independen.
Bukti atribusi sumber dan retensi notice tercatat di
[rencana independensi](AFYX_INDEPENDENCE_PLAN.md#status-teknis-afyx-359).
Manifest produksi menetapkan cakupan validasi teknis. Komparator historis tetap
terbatas dan cakupan hash tidak menentukan kepemilikan hak cipta secara hukum.

## Verifikasi artefak

1. Cocokkan commit checkout bersih dengan SHA remote yang disetujui.
2. Bangun paket Kit dan Graph dengan skrip repositori. Cocokkan penanda
   sumber Kit dan metadata bundel dengan commit tersebut.
3. Hitung ulang SHA-256 setiap file dan bandingkan dengan `SHA256SUMS` dan
   `RELEASE-MANIFEST.json`. Periksa target, versi, identitas sumber, isi
   tarball, payload lisensi AFYX, dan notice MIT upstream yang diverifikasi.
4. Untuk executable installer Windows yang akan didistribusikan, gunakan
   sertifikat tepercaya di bawah kendali Owner. Verifikasi dengan
   `Get-AuthenticodeSignature` dan `signtool verify /pa /v`. Setelah
   penandatanganan, terbitkan checksum atas byte yang sudah ditandatangani
   melalui proses rilis yang disetujui.

Penerimaan AFYX-87 memerlukan parity sumber, CI, tag, checksum, waiver
dan publikasi yang terverifikasi. AFYX-11 menunggu penerimaan AFYX-87
dan ketersediaan distribusi publik.

## Riwayat Git dan kanal

Akar `eaa4096` dan `9adf427` digabung pada `1753aa76`. Tag
`v0.1.0-alpha.*` dan paket npm Alpha yang telah terbit tetap menjadi
riwayat publik yang tidak diubah. Tag Git Alpha yang masih tercantum di
remote adalah `v0.1.0-alpha.2`, `v0.1.0-alpha.6`, `v0.1.0-alpha.7`, dan
`v0.1.0-alpha.8`. Commit tag tersebut tidak terjangkau dari baseline
Stable `35b89bd`. Pilot eksternal macOS masih terbuka.

## Riwayat Technical Alpha

# Afyx Technical Alpha — Distribution Readiness & Release Checklist

**Target:** Windows Technical Alpha Distribution Gate (AFYX-77 / AFYX-130 / AFYX-131)\
**Baseline Build Source:** `2586f084ba0e7a10ef8246281f3c790c9932100d`\
**Artifact Candidate:** `dist/AfyxSetup.exe` (SHA-256: `737909c5fa2d5c755b2ab7a4c89ec8fe6420dd3868046d8c86fbdbbed0bab6b5`)\
**Package Status:** Technical Alpha Candidate (Internal / Dogfood Evaluation Only; Not Public Release Ready)

---

## 1. Readiness Gate Summary Matrix

| Gate | Category | Status | Evidence & Verification Detail |
|---|---|:---:|---|
| **G1: Source-Artifact Parity** | Artifact Integrity | **PASS** | Exact source revision match in `build-manifest.json` (`2586f08`), SHA-256 checksums verified in `SHA256SUMS`. |
| **G2: Hermetic Contract Preflight** | Architecture | **PASS** | Mandatory capability schemas (`afyx-capability-request-v1`, `afyx-capability-result-v1`) embedded and verified against source. |
| **G3: 7-Component Clean Installation** | Runtime Lifecycle | **PASS** | All 7 components verified physically present on disk; CLIs for Graph, Context, and Forge active. |
| **G4: Verification & Idempotence** | Runtime Lifecycle | **PASS** | `AfyxSetup.exe --verify` passes; repeated execution preserves healthy state without unintended mutation. |
| **G5: Safe Uninstall & Preservation** | Safety & Isolation | **PASS** | Managed runtimes cleanly removed; user files and foreign configuration (Codex, Antigravity, Claude) preserved. |
| **G6: Graph Vitest Suite** | Engine Test | **PASS** | 5,836 passed, 32 skipped across 338 test files (pre-push hook). |
| **G7: Semantic Baseline & MCP Smoke** | Engine Test | **PASS** | Extraction v28 and Odoo v29 additive contracts pass (6 fixtures); 21 CLI/MCP smoke checks pass. |
| **G8: Workspace Hygiene** | Repository | **PASS** | Canonical worktree layout, zero dangling junctions, clean index boundaries (`Test-AfyxWorkspaceHygiene.ps1`). |
| **G9: Native Ownership & Legal Clearance** | Governance (AFYX-320) | **PASS** | Full production inventory (381 files) classified & hash-verified; native effects refactored; zero prohibited patterns; owner authorized. |
| **G10: Programmatic TUI Layout** | UI & Terminal | **PASS** | 48/48 unit tests pass (`test_terminal_tui.py`); wide (80-col) and narrow (40-col) layouts, NO_COLOR fallback. |
| **G11: Human Windows Terminal Visual** | UI & Terminal | **NOT TESTED** | Automated CLI agent execution only; live interactive human visual inspection gate remains unexecuted. |
| **G12: Authenticode Code Signing** | Distribution Security | **BLOCKED** | Binary is unsigned (`UNSIGNED_ALPHA_CANDIDATE`); official code-signing certificate is not provisioned. |
| **G13: Cross-Platform Parity** | Platform Support | **BLOCKED** | macOS/Linux packaging and full adapter parity are deferred; Technical Alpha scope is Windows-first. |
| **G14: Public CDN & Release Publishing** | Release Automation | **BLOCKED** | External spending limits / account restrictions active; release publishing gate remains closed. |
| **G15: MSI / AppX Native Installer** | Packaging | **NOT APPLICABLE** | Standalone bootstrapper (`AfyxSetup.exe`) is the approved Technical Alpha packaging target. |

---

## 2. Detailed Gate Analysis & Known Blockers

### Gate G9: Native Ownership and Legal Clearance (`PASS`)
- **Verified Deliverables (AFYX-320, AFYX-165, AFYX-157, AFYX-163, AFYX-166, AFYX-167):**
  - Comprehensive source provenance inventory covering 381 production engine and UI source files in `scripts/native-source-ownership.json`.
  - Dynamic verification guard in `scripts/verify-native-source-ownership.mjs` verifying SHA-256 integrity, zero unclassified files, zero duplicate paths, and fail-closed substantive pattern checks.
  - Substantive remediation of `effects.ts`: replaced with clean AFYX native tokenization architecture, bounded memory allocations, and explicit set lookups; verified by 14/14 unit tests and negative gate tests.
  - Automated identity string/token sanitization (`scripts/audit-legacy-identity.py` PASS with zero unclassified legacy tokens).
  - Clean third-party carve-out and single-license AFYX model explicitly authorized by project owner for local and dev distribution.
- **Vindication & Clearance:**
  - Technical copyright independence and operational release compliance verified. Gate G9 is cleared for internal evaluation, developer dogfooding, and Git delivery to `dev`.

### Gate G11: Human Windows Terminal Visual Review (`NOT TESTED`)
- **Condition:** The Midnight Circuit dashboard, scrollable event log, and keyboard selection are programmatically verified across PowerShell 5.1 and PowerShell 7.
- **Requirement for Release:** A human operator must visually verify the rendering in a native Windows Terminal window before public general availability. For source backup to `dev`, this gate is non-blocking under the owner's policy.

### Gate G12: Authenticode Code Signing (`BLOCKED`)
- **Condition:** `AfyxSetup.exe` is built using the .NET C# compiler (`csc.exe`) without a digital signature certificate.
- **Requirement for Release:** Public Windows distributions trigger Microsoft Defender SmartScreen warnings unless signed with a trusted EV / Authenticode code-signing certificate.

### Gate G13: Cross-Platform Parity (`BLOCKED`)
- **Condition:** The Bash lifecycle scripts (`install.sh`, `update.sh`) support Codex and Antigravity, but lack full feature parity with the Windows Midnight Circuit wizard and Forge companion staging.
- **Requirement for Release:** Non-Windows platform acceptance must be tracked under separate milestones.

---

## 3. Release Recommendation

**Verdict:** **TECHNICAL ALPHA INTERNAL EVALUATION PASS (DISTRIBUTION GATED)**

The Windows Alpha source and artifact lifecycle is hermetic, idempotent, and fully verified for internal developer dogfooding and technical evaluation. General public distribution remains gated pending Authenticode code-signing (G12) and interactive human visual acceptance (G11). Gate G9 (Native Ownership & Legal Clearance) is fully cleared.

---

## Penilaian Kesiapan Rilis V1.3.0 (Audit B9)

**Tanggal:** 2026-11-28 | **Branch:** `dev` | **Baseline Sebelum Perbaikan B9:** `cf67834207eb86a9cb4dc723c9ca21dc78aed02f` | **Versi Paket:** `1.2.1` (belum dinaikkan ke `1.3.0`)

### 1. Ringkasan Audit Terstruktur & Perbaikan Material (R1–R2)
- **Tingkat Independensi Audit:** `LIMITED_STRUCTURED_INTERNAL_AUDIT` (audit terstruktur internal tanpa sesi model eksternal terpisah di luar anggaran B7).
- **Temuan Material yang Diperbaiki (`CONFIRMED_DEFECT`):**
  1. **Planner B7 (`evals/harness/run.py`):** Perbaikan `build_campaign_a_plan` agar skenario `b7-targeted` mempertahankan seluruh `10` sel (`5` pasangan cocok `N/F`, `S/G`, `S/A`, `S/R`, `N/S`) saat `configs=None`, alih-alih membuang konfigurasi `A` dan `R`.
  2. **Isolasi Kapabilitas A/R (`scripts/afyx-universal-runtime.mjs`, `scripts/afyx-capability-orchestrator.mjs`):** Penegakan `AFYX_FORGE_OPT_IN=0` dan `AFYX_GRAPH_OPT_IN=0` setara dengan `AFYX_CONTEXT_OPT_IN=0` agar konfigurasi `A` (ACE saja) dan `R` (Forge saja) terisolasi secara nyata pada runtime terpadu.
- **Observasi Reliabilitas Historis:** `afyx-graph/engine/__tests__/mcp-staleness-banner.test.ts` lulus (`7/7` tests dalam `5.65s`); `PROVIDER_BACKUP_PERMISSION_UNVERIFIED` dan guard kepemilikan (`UNVERIFIED:USER`, `SCOPE_UNSUPPORTED`, `CODEX_UNAVAILABLE`) terkonfirmasi sebagai proteksi *fail-closed* yang bekerja sesuai desain; kegagalan sandbox Windows `0xc0000142` diisolasi melalui fallback WSL2 Ubuntu.

### 2. Status Benchmark & Anggaran B7 (R3)
- **Campaign A:** `27/27` terpakai (`0` tersisa) — ledger `evals/results/campaign-a-budget.json` terjaga utuh.
- **B7 Targeted Confirmation:** `2/16` terpakai (`b7-budget.json` `1/16`, `b7-budget-r3.json` `1/15`), **`14` otorisasi tersisa**, `0` pemanggilan model baru selama B8 dan B9. Status eksekusi live tetap **`DEFERRED_PROVIDER_QUOTA`** menunggu pemulihan kuota provider.
- **Syarat Masuk Minimum B7:** `planner_ten_cells_verified=PASS`, `actual_capability_isolation=PASS`, `static_evaluation_validation=PASS`.

### 3. Rekomendasi Keputusan Rilis Final
- **Rekomendasi Utama:** **`CONDITIONAL_GO`** (bukan otorisasi publikasi `v1.3.0`).
- **Gerbang Eksternal / Keputusan Owner yang Masih Tertunda:**
  1. Pemulihan kuota provider & eksekusi live **B7** (`14` pemanggilan tersisa) untuk bukti komparatif akhir dan penerimaan **Expert D.6** berbasis model.
  2. Pilot/penerimaan host eksternal terpasang (**Claude Code** pada host terpasang nyata, **Antigravity** sesi model terautentikasi, dan **macOS** host eksternal terpasang).
  3. Keputusan **Owner** untuk: penandatanganan executable Windows (atau cakupan waiver `OWNER_SIGNING_WAIVER_V1` untuk `v1.3.0`), kenaikan versi ke `1.3.0`, promosi `git merge --ff-only dev` ke `main`, pembuatan tag, publikasi npm/GitHub Release, dan penutupan `AFYX-375`.


## Register penutupan FINAL-01R

Basis produk awal `f684bfe7f49eb9c6731cb4405a0f0c093fe54a35`. Baseline `main` yang dilindungi `56f046638570a86b5228efd01bfdba20d392c845`. Versi publik tetap 1.2.1. Kontrol perubahan merujuk ke [checkpoint FINAL-01 #11513](https://afifbendol.atlassian.net/browse/AFYX-375?focusedCommentId=11513). Catatan ini mencakup bukti yang dapat diverifikasi dari checkout kanonik dan batas yang masih memerlukan penerimaan.

| Tahap | Prasyarat dan identitas | Bukti yang digunakan atau dihasilkan | Hasil dan keputusan |
| --- | --- | --- | --- |
| S0 | Git kanonik, CI, ledger, artefak FINAL-01, host dan reviewer | Ref remote cocok. Enam workflow dan 21 job sukses pada `f684bfe`. MB12 attempt 2 mencakup `140874179237` di macOS Intel. AFYX-375 berstatus In Progress. | Rekonsiliasi CI selesai. Arsip historis ARTIFACT_UNAVAILABLE. Pengganti CI diperiksa dan lulus uji instalasi terfokus. Kuota aktual, host dan reviewer masih menunggu bukti. |
| S1 | Plan B7, identitas lingkungan, oracle, isolasi dan korelasi | Sepuluh sel dan lima pasangan benar. Metadata hasil memakai lingkungan terpilih. Tes resume memeriksa sumber, reservasi, kampanye, sel, revisi dan hash bukti. Validator statis harness dan Forge lulus. | PARTIAL. Lingkungan historis dipertahankan. Lingkungan FINAL-01R mencatat subjek produk yang cocok, versi skill dan fingerprint fixture. Bukti runtime terpilih, isolasi protokol, atribusi dan migrasi anggaran masih terbuka. |
| S2 | S1 lulus dan runtime Codex terotorisasi | Ubuntu WSL2 dan `bwrap` terdeteksi. `codex` tidak ditemukan pada PATH sesi Ubuntu yang diperiksa. Status kuota terakhir di checkpoint bersifat historis. | NOT RUN. 0/5 pasangan. 2/16 terpakai, 14 tersisa, 0 pemanggilan baru. |
| S3 | Reviewer D.6, host provider dan host macOS | D.5 tercatat 5/5 sebagai masukan. Bukti Claude hermetik terdahulu 22/22. macOS ARM64 dan Intel CI lulus pada baseline. | D.6 PENDING_EXTERNAL_REVIEW. Claude dan macOS eksternal BLOCKED_EXTERNAL_HOST. Antigravity masih memerlukan discovery, pemanggilan dan autentikasi host. |
| S4 | Hanya masalah material yang dikonfirmasi | Koreksi terbatas pada harness, oracle ACE dan Forge, metadata lingkungan, serta dokumentasi. Hasil task dipisahkan dari keberhasilan kapabilitas dan konfigurasi dari observasi. | Perilaku produk dan kontrak instalasi tidak diubah. Penerimaan harness tetap terbuka mengikuti S1. |
| S5 | Penerimaan eksternal, kandidat yang terverifikasi dan keputusan distribusi | Arsip CI alternatif berasal dari build exact-commit. Checksum, inventaris dan penerimaan terfokus diverifikasi terpisah. | NO_GO untuk publikasi. Arsip staging tersedia. Freeze rilis menunggu gerbang penerimaan. |

### Bukti kandidat dan CI

- Arsip FINAL-01 yang tercatat adalah `afyx-engineering-kit-1.2.1.tgz`, 259 berkas, SHA-256 `7d44361ba0d722ac3b028795fb006ce7277bf81c3eff37c61d5008fa6507c1f2`. Arsip ini berstatus ARTIFACT_UNAVAILABLE setelah pencarian di lokasi staging, testing, benchmark, administrasi dan temporary. Bukti instalasi historis tetap terkait dengan checksum tersebut.
- Artefak `installer-npm-candidate` GitHub Actions pada `f684bfe` berisi tarball dengan SHA-256 `bf11039b1ecc84a67b49832a40d4d1b326494e61e2b66fa0697f293ed41798a0`. Checksum tersebut dan SHA-512 cocok dengan log job build `140845055878`. Marker revisi dan manifest Graph cocok dengan SHA sumber. Inventaris 259 berkas mencakup lisensi dan empat bundle Graph dengan checksum yang cocok. Uji npx minimal/custom 2/2 dan instalasi Windows full, verify, uninstall 3/3 lulus pada profil sementara. Konfigurasi Codex yang tidak terkait tetap identik. Arsip serta bukti terfokus tersimpan di `testing/integration/AFYX-375-final01r-ci-f684bfe` pada workspace induk. [Artefak CI](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600765/artifacts/15246295093)
- Probe MCP langsung pada kandidat Windows mengonfirmasi inisialisasi, daftar tool dan discovery Forge. Launcher lama menghasilkan `UNAUTHORIZED_OR_UNVERIFIED`. Launcher host dengan otorisasi cakupan Forge menghasilkan `AVAILABLE`. Flag OFF menghasilkan `EXPLICITLY_DISABLED`. Harness memberi launcher B7 otorisasi sesuai matriks. A mengizinkan Context, R mengizinkan Forge, dan F mengizinkan ketiga kapabilitas. Probe deterministik mengeksekusi Forge pada R dan F. Probe deterministik A mengeksekusi Context dengan Graph dan Forge berstatus EXPLICITLY_DISABLED. F mengonfirmasi Context dan Forge tersedia. Graph pada probe F memerlukan indeks fixture yang siap. Isolasi sesi Codex WSL2 untuk seluruh matriks tetap terbuka. Probe ini tidak menjalankan sesi provider.
- Bukti `f684bfe` mencakup [CI](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600867), [Graph](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600821), [MB12](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600868), [installer native](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600765), [installer Windows](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600818) dan [tool routing](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46101600823). Rerun macOS Intel sudah selesai pada attempt 2. Tidak ada rerun baru.

### Register gerbang dan tindakan minimum

| ID | Kontrak dan bukti saat ini | Tindakan minimum, penanggung jawab dan dampak |
| --- | --- | --- |
| S1-IDENTITAS | Lingkungan B7 historis tetap menunjuk `36624d614c303205b77e3a39b639341c3fb0bfbb`. `environment-v1.3.0-b7-final01r.json` memisahkan target produk `f684bfe` dari revisi harness yang dicatat saat eksekusi. | Pelaksana B7 mengikat fingerprint target ke runtime, artefak dan konfigurasi yang benar-benar diamati sebelum eksekusi live. Memblokir S1 dan B7. |
| S1-ORACLE | Baseline rusak gagal dan referensi positif lulus pada empat fixture coding. Oracle ACE kini menolak keluaran tanpa teks diagnostik utuh. Oracle Forge B7 kini memeriksa cakupan modul, urutan verifikasi antarmuka dan regresi, respons terhadap kegagalan, dan batas tindakan produksi. Rencana yang membalik urutan, salah cakupan atau mengizinkan mutasi produksi ditolak. | Pertahankan batas oracle Forge pada keputusan terstruktur yang diuji. Bukti kualitas perencanaan aktual, akurasi struktural Graph dan biaya ACE memerlukan observasi terpisah dari kelulusan task. |
| S1-ISOLASI | Bukti OFF terpasang berasal dari FINAL-01. Plan statis tidak membuktikan ketersediaan setiap kapabilitas lewat protokol. | Pelaksana menguji N/S/G/A/R/F pada kandidat dan runtime terpilih melalui CLI/MCP yang didukung. Catat skill aktual pada Odoo N/S. Memblokir S1. |
| S1-ANGGARAN | B7 memiliki dua ledger dengan masing-masing satu reservasi. Campaign A tercatat 27/27 di checkpoint. Ledger aktif dan arsip MXC yang ditemukan menjelaskan 25 + 1 reservasi. | Pertahankan batas konservatif 0 sisa Campaign A. Pemilik bukti merekonsiliasi satu reservasi historis yang belum terlacak. Pelaksana B7 harus menautkan 2 reservasi sebelumnya ke kelanjutan maksimum 14. |
| S2-B7 | Lima pasangan tersedia dan belum dieksekusi. | Setelah S1 lulus, operator menyediakan runtime dan konfirmasi kuota melalui informasi non-model. Jalankan pasangan berimbang dalam sisa otorisasi. Memblokir penerimaan komparatif. |
| S3-D6 | [Kontrak reviewer T06.R0](AFYX_T06_R0_EVALUATOR_READINESS.md). D.5 `384826dee91d45f0a3388d5d276407ae` 5/5 tercatat. | Pemilik menunjuk reviewer independen dengan prinsipal terpisah, salinan bukti reviewer yang terisolasi, dan otorisasi biaya tersendiri jika diperlukan. Reviewer menguji kontrol pemisahan dan menilai pilihan spesialis, akurasi, referensi, komposisi Odoo, keamanan dan overhead sebelum memilih KEEP, REVISE atau REJECT. Memblokir D.6. |
| S3-PROVIDER | Penerimaan konfigurasi dan siklus hidup yang terdahulu berlaku pada batasnya. | Operator host menjalankan discovery, inisialisasi, pemanggilan dan siklus hidup. Antigravity memerlukan sesi terautentikasi yang berwenang. Pilot macOS memerlukan host nyata. Memblokir penerimaan host. |
| S5-DISTRIBUSI | Waiver historis AFYX-85 berlingkup versi terdahulu. Sertifikat dan cakupan V1.3.0 belum disahkan. | Pemilik memilih penandatanganan, waiver terbatas, atau penundaan artefak Windows yang terdampak. Inventaris tarball dan empat bundle Graph tidak memuat executable atau pustaka native dengan ekstensi EXE, DLL, NODE, SO atau DYLIB. Pertimbangkan cakupan npm dan penundaan EXE standalone setelah persetujuan pemilik. Memblokir publikasi yang terdampak. |
| S5-T12 | [Roadmap master](AFYX_V1_MASTER_ROADMAP.md) dan [kontrak integrasi Alpha](AFYX_ALPHA_INTEGRATION_ROADMAP.md) mengharuskan bukti kandidat Unified Kit final dan gerbang yang berlaku. | Evaluator menjalankan T12 pada artefak versi final yang persis, setelah persetujuan cakupan distribusi dan seluruh prasyarat komponen. Publikasi menunggu penerimaan formal. |

### Matriks kompatibilitas dan penerimaan produk

| Batas | Bukti tersedia | Verifikasi yang masih diperlukan |
| --- | --- | --- |
| Codex / Windows dan WSL2 | Bukti konfigurasi, lifecycle dan instalasi terdahulu. | B7 live, kuota terkini dan verifikasi protokol pada runtime evaluasi yang dipilih. |
| Claude Code | 22/22 tes hermetik adapter/readiness pada B8. | Host terpasang, discovery skill/MCP, inisialisasi, invocation deterministik, roots, OFF, error, uninstall dan preservasi konfigurasi. |
| Antigravity | Konfigurasi dan lifecycle terdahulu. | Discovery dan pemanggilan host aktual serta sesi terautentikasi dengan otorisasi yang sesuai. |
| macOS ARM64 / Intel | CI native pada kedua arsitektur, termasuk build dan installer. | Pilot instalasi eksternal, MCP, update atau repair, uninstall dan preservasi konfigurasi. |
| Graph | Bukti CLI/MCP, freshness dan structural intelligence pada cakupan yang diterima. | Akurasi struktural dan atribusi manfaat B7. |
| ACE | Bukti pengurangan, pemulihan tepat, integritas, privasi dan pemisahan state pada cakupan yang diterima. | Biaya transfer dan retrieval aktual, serta pemeriksaan diagnostik lengkap B7. |
| Forge | Track A dan batas perencanaan asisif A8 mengikuti persetujuan terdahulu. | Kualitas substantif B7. Waiver matriks formal historis berlaku sesuai cakupan tercatat. |
| Efficient Coding dan Odoo Engineering | Bukti lifecycle skill, panduan dan kecocokan versi terdahulu. | Bukti penggunaan skill dan perbandingan B7 pada fixture Odoo sintetis. |
| Engineering Expert | Bukti D.5 dan kontrak pemilihan referensi terdahulu. | D.6 independen. |
| Runtime bersama dan Usage Intelligence | Bukti integrasi opsional, OFF dan observabilitas terbatas. | Cocokkan observasi hidup dengan hasil provider. Penggunaan yang tidak teramati tetap kosong. |
| Installer | Bukti siklus hidup FINAL-01 terkait checksum kandidat yang tercatat. | Artefak CI alternatif lulus verifikasi identitas dan uji lifecycle terfokus. Penerimaan host masih terbuka. |

Phase 8 representatif dan Phase 9 memakai bukti yang sudah diterima dalam cakupan asal. Phase 10 dan Phase 11, serta T12 formal, tetap mengikuti kontrak kandidat final. Lima gerbang wajib lokal lulus. Bukti CI baseline tidak dipindahkan ke revisi harness baru secara otomatis.

### Serah terima FINAL-02

Status saat ini NO_GO. Selesaikan gerbang B7, D.6, provider dan kandidat yang terbuka sebelum meminta otorisasi rilis. Setelah otorisasi terpisah, naikkan versi ke 1.3.0 dan susun changelog. Bangun distribusi dari SHA bersih, terapkan keputusan penandatanganan, selesaikan T12 dan gerbang Phase 9–11 yang berlaku, lalu konfirmasi CI pada SHA final. Promosi `dev` ke `main` dilakukan fast-forward sebelum tag dan publikasi. Verifikasi checksum serta instalasi publik sebelum penutupan AFYX-375 yang diotorisasi pemilik.

### Pembaruan Eksekusi FINAL-01R-RESUME (2026-11-28)

- **R1 Pemulihan Runtime Codex WSL2 (`PASS`):** `codex-cli 0.167.0` dipulihkan secara terisolasi di `~/.cache/afyx-eval-codex-0.167.0/node_modules/.bin/codex` (Node.js `v24.22.2`, WSL2 Ubuntu, `bubblewrap 0.11.1`, `codex login status`: `Logged in using ChatGPT`) tanpa menyentuh profil harian.
- **R2 Penutupan Entry Gate B7 (`PASS`):** `evals/harness/run.py --mode campaign-a --environment environment-v1.3.0-b7-final01r.json --preflight-only` lulus (`PREFLIGHT_EXIT=0`); matriks isolasi `N/S/G/A/R/F` terverifikasi pada WSL2 (`N/S` `MCP_ARGS=2`, `G/A/R` `MCP_ARGS=4`, `F` `MCP_ARGS=6` dengan flag `AFYX_*_OPT_IN` terisolasi); Campaign A `27/27` terjaga (`25` di `campaign-a-budget.json` + `1` arsip MXC + `1_RESERVATION_UNTRACED`, sisa `0`).
- **R3 Eksekusi B7 (`DEFERRED_PROVIDER_QUOTA`):** Eksekusi B7 di WSL2 (`--budget 14 --ledger-path evals/results/b7-budget-final01r.json`) berhenti langsung pada kontrol `child_health-1-c71c86a6` akibat kuota provider habis (`You've hit your usage limit... try again at 11:32 PM`, `B7_RUN_EXIT=2`). Konsumsi kumulatif B7 menjadi **`3/16`** (`2` historis + `1` kontrol health ini), **`13` otorisasi tersisa**, `0/5` pasangan selesai.
- **R4 Penerimaan Independen & Eksternal:** `D6_STATUS = PENDING_EXTERNAL_REVIEW` (memerlukan prinsipal evaluator terpisah sesuai `AFYX_T06_R0_EVALUATOR_READINESS.md` dan tinjauan atas D.5 `384826dee91d45f0a3388d5d276407ae`; `T07 A1/B1` menyusul setelah `D.6`); `Claude Code` & `macOS` host eksternal berstatus `BLOCKED_EXTERNAL_HOST`; `Antigravity` sesi terautentikasi tetap `PENDING_EXTERNAL_REVIEW`.
- **R5 Rekomendasi Distribusi & Keputusan:** Kandidat tervalidasi `testing/integration/AFYX-375-final01r-ci-f684bfe/afyx-engineering-kit-1.2.1.tgz` (`sha256: bf11039b1ecc84a67b49832a40d4d1b326494e61e2b66fa0697f293ed41798a0`, `259` berkas) tetap dibekukan. Rekomendasi cakupan distribusi untuk persetujuan Owner: `NPM_DISTRIBUTION` + `DEFER_STANDALONE_WINDOWS_EXE` (tidak ada `EXE/DLL/NODE/SO/DYLIB` dalam tarball maupun 4 bundle Graph). Keputusan rilis saat ini tetap **`NO_GO`** untuk publikasi langsung hingga kuota B7 (`13` sisa), `D.6`, host eksternal, dan keputusan Owner untuk `FINAL-02` terpenuhi.

### Penutupan Tata Kelola Final V1.3.0 (FINAL-ACCEPTANCE-AND-GOVERNANCE)

- **Keputusan Distribusi Resmi Owner (Item #22–#23):**
  - `distribution_scope`: **`NPM_DISTRIBUTION`** (disetujui; tarball `afyx-engineering-kit-1.2.1.tgz` dan empat bundle Graph terverifikasi memuat `0` berkas `.exe`, `.dll`, `.node`, `.so`, maupun `.dylib`).
  - `standalone_windows_exe`: **`DEFER_STANDALONE_WINDOWS_EXE`** (saluran distribusi ditunda tanpa menghapus kode sumber maupun CI installer Windows).
  - `unsigned_exe_publication`: **`NOT_AUTHORIZED`**; `historical_signing_waiver_extension`: **`NOT_AUTHORIZED`**.
- **Status S0–S3 pada `ea6e07c`:**
  - `S0`: CI `ea6e07c` (`46122746851`) lulus `3/3 jobs SUCCESS`; `codex-cli 0.167.0` + `bubblewrap 0.11.1` + `PREFLIGHT_EXIT=0` terverifikasi di WSL2 Ubuntu.
  - `S1 (#01–#11)`: Rencana `10` sel B7 (`#02`) & isolasi protokol MCP WSL2 pada kandidat terpasang (`#03`: `A`, `R`, `N` `EXPLICITLY_DISABLED`) terverifikasi. Fingerprint resume (`#01`) berbeda (`d9ebbad1...` vs `b00fc529...`) akibat commit dokumentasi `ea6e07c`. Kuota (`#04`) tetap `DEFERRED_PROVIDER_QUOTA` (`13` sisa otorisasi di `evals/results/b7-budget-final01r.json`, `0/5` pasangan dieksekusi).
  - `S2 (#12–#16)`: `D6 = PENDING_EXTERNAL_REVIEW`, `T07 = BLOCKED_BY_D6` (prinsipal evaluator terpisah `AFYX_T06_R0_EVALUATOR_READINESS.md` belum tersedia).
  - `S3 (#17–#21)`: `Claude Code` & `macOS` eksternal `BLOCKED_EXTERNAL_HOST`; `Antigravity` `PARTIAL` (sesi model terautentikasi `PENDING_EXTERNAL_REVIEW`).
- **Putusan Final & Batas `FINAL-02` (#24–#26):**
  - Kandidat produk `f684bfe7f49eb9c6731cb4405a0f0c093fe54a35` (`sha256: bf11039b1ecc84a67b49832a40d4d1b326494e61e2b66fa0697f293ed41798a0`) tetap dibekukan.
  - Putusan saat ini: **`NO_GO`** (gerbang wajib eksternal B7 `0/5`, `D.6`/`T07`, dan host eksternal belum tertutup; item `#26` berstatus **`AWAITING_FINAL_02_AUTHORIZATION`**). Publikasi, bump versi `1.3.0`, promosi `main`, tag, dan penutupan `AFYX-375` belum diotorisasi.

### Penutupan Teknis Offline B7 (Item #01 & #03 — 2026-11-28)

- **Item #01 (`CLOSED`):** `compute_campaign_fingerprint` di `evals/harness/run.py` diperbaiki agar mengikat `product_subject` (`f684bfe7f49eb9c6731cb4405a0f0c093fe54a35`), `harness_sha256`, `built_artifacts` (Graph, Context, Forge, Universal Runtime, Capability Orchestrator), `environment`, `manifest_sha256`, `fixtures_sha256`, `b7_fixtures_sha256`, dan `cells` rencana B7, tanpa bergantung pada `git rev-parse HEAD` yang berubah akibat commit dokumentasi. Ledger `evals/results/b7-budget-final01r.json` dimigrasikan secara teraudit ke fingerprint `22250d8c9c74143c87a4894afaf1bd9b78050bade4a82b7460625f7936bfcdfd` (menyimpan `historical_fingerprints`, `max_invocations=14`, `reserved_count=1`, sisa global **`13`**). Regresi `16/16` di `scripts/tests/test_b4_benchmark_readiness.py` lulus.
- **Item #03 (`CLOSED`):** Matriks penuh `N/S/G/A/R/F` terverifikasi di WSL2 Ubuntu pada kandidat terpasang `afyx-engineering-kit-1.2.1.tgz` (`bf11039b...`) melalui `afyx-graph serve --mcp` dan `afyx-host-bridge.mjs --authorize ...`: `S` (`EXPLICITLY_DISABLED` seluruhnya), `A` (`invoked: ["afyx-context"]`, Graph/Forge `EXPLICITLY_DISABLED`), `R` (`forge: AVAILABLE`, Graph/ACE `EXPLICITLY_DISABLED`), `G` (`afyx_graph` MCP 2 tools `isError: false`), `F` (`invoked: ["afyx-graph"]`, Graph/ACE/Forge `AVAILABLE`).
- **Kesiapan Offline B7:** `B7_OFFLINE_TECHNICAL_READINESS = PASS`, `B7_REMAINING_INVOCATIONS = 13`, `ADDITIONAL_MODEL_INVOCATIONS = 0`, `B7_LIVE_EXECUTION = WAITING_FOR_PROVIDER_QUOTA`.

### Penutupan Bukti Residu Item #03 & Status Akhir Pra-FINAL-02 (2026-11-28)

- **Bukti Residu Item #03 (`PASS` tanpa pemanggilan model):** Pada kandidat terpasang `afyx-engineering-kit-1.2.1.tgz` (`bf11039b...`) di WSL2 Ubuntu:
  - `R` (`afyx-forge` diotorisasi, `Graph/ACE` `EXPLICITLY_DISABLED`): `execStatus=EXECUTED`, `invoked=["afyx-forge"]`, menghasilkan `afyx-forge-plan/v1` v`0.1.0`.
  - `F` (`afyx-context` & `afyx-forge` pada `AFYX_GRAPH/CONTEXT/FORGE_OPT_IN=1`): `afyx-context` `execStatus=EXECUTED` (`mode="optimized"`, referensi `ace:v1:...`) dan `afyx-forge` `execStatus=EXECUTED` (`afyx-forge-plan/v1`).
- **Status Phase 2–3:** Kuota provider masih belum melewati jendela reset (`try again at 11:32 PM`) tanpa bukti pemulihan sehingga `B7_LIVE_STATUS = NOT_RUN_PROVIDER_LIMIT` (`13` otorisasi tersisa dijaga utuh, `0` pemanggilan baru). `D6 = PENDING_EXTERNAL_REVIEW`, `T07 = BLOCKED_BY_D6`, `Claude Code` & `macOS` eksternal `BLOCKED_EXTERNAL_HOST`, `Antigravity` `PENDING_AUTHENTICATION`.
- **CI `1b8fb70`:** `4/4` workflows (`CI`, `Windows Unified Installer CI`, `MB12 Native Capability Acceptance`, `Installer UX v2 native acceptance`) terkonfirmasi `completed/success`. Keputusan rilis: **`NO_GO`** hingga B7 live, D.6/T07, dan host eksternal terpenuhi.

### Penutupan Penerimaan 3-Provider & B7 (V1.3.0-PROVIDER-AND-B7-ACCEPTANCE — 2026-11-28)

- **CI `9914550`:** `CI` (`46130576821`) terkonfirmasi `completed/success` (`3/3` jobs).
- **Codex B7 & Host:** `B7_LIVE_STATUS = NOT_RUN_PROVIDER_LIMIT` (`0` pemanggilan baru, `3/16` terpakai, `13` sisa terjaga utuh). `Codex CLI` WSL2 berstatus `PARTIAL` (runtime & isolasi MCP PASS; sesi model `BLOCKED_PROVIDER_QUOTA`); `Codex VS Code Extension` (`openai.chatgpt`) berstatus `BLOCKED_PROVIDER_QUOTA` (`0` request).
- **Antigravity:** `Antigravity agy CLI` (`1.5.10`) pada workspace `$env:TEMP` terisolasi berstatus `PARTIAL` (`install`/`uninstall` PASS, autentikasi lokal terkonfirmasi `conversation_id: 9d465566-74ab-4f70-894b-7695d8d1d0f0` dengan `1` model request yang terkena `DEADLINE_EXCEEDED` pada `--print-timeout 60s`, `0` retry); `Antigravity VS Code Extension` (`google.google-antigravity`) berstatus `BLOCKED_AUTOMATION_INTERFACE` (`0` request).
- **Claude Code:** `Claude Code VS Code Extension` (`anthropic.claude-code`) berstatus `BLOCKED_AUTOMATION_INTERFACE` (`0` model request terpakai, `0` retry; CLI `claude` tidak terpasang).
- **Eksternal & Keputusan Final:** `macOS` eksternal (`NOT_AVAILABLE_LOCAL_ENVIRONMENT`), `Expert D.6` (`PENDING_EXTERNAL_REVIEW`), `T07` (`BLOCKED_BY_D6`). Cakupan distribusi terkunci `NPM_DISTRIBUTION` + `DEFER_STANDALONE_WINDOWS_EXE`. Putusan final: **`NO_GO`** (berhenti sebelum `FINAL-02`).


### Koreksi batas rencana Forge dan kontrak Workflow

- Rekaman Codex menunjukkan Graph dan Workflow masing-masing dipanggil satu kali. Graph menemukan dua caller langsung. Workflow mengembalikan PROPOSED_NOT_EXECUTED, tetapi saran perubahan kode dan pengujian melampaui cakupan baca-saja.
- Workflow menerima isi tugas melalui \`task.payload.taskText\`. Nilai kosong, tipe yang salah, alias \`payload.task\`, dan kombinasi kedua kunci ditolak dengan diagnosis. Permintaan lama yang memberikan isi tugas melalui \`intent\` tanpa payload tetap didukung. Label routing saja tidak menggantikan isi tugas.
- Forge menjaga klasifikasi domain dan membatasi rencana inspeksi pada analisis, verifikasi bukti yang diizinkan, dan pelaporan. Panduan, alat, kriteria selesai, serta intensitas verifikasi mengikuti batas itu. Status PROPOSED_NOT_EXECUTED, batas A8, dan rencana implementasi yang sah tetap berlaku.
- Antigravity 1.13.0 memulai kedua server dari workspace terisolasi dan menyimpan skema tool. Permintaan terdahulu tercatat ketika discovery berlangsung. Penerimaan tool pada deklarasi efektif sesi baru masih menunggu observasi host. Claude tetap BLOCKED_AUTHENTICATION.
- Artefak historis \`f684bfe\` tetap menjadi bukti historis. Penggantinya perlu identitas baru dan uji terpasang terfokus untuk Forge dan Workflow. Ledger historis B7 mencatat 3 dari 16 reservasi, dengan 13 tersisa dan 0 dari 5 pasangan selesai. Eksekusi menunggu fingerprint subjek pengganti dan kelanjutan anggaran yang terikat ke identitas tersebut.
- Keputusan rilis tetap **NO_GO** selama penerimaan provider, B7, D.6, dan gerbang rilis yang berlaku masih terbuka.

### Ringkasan Historis B7 (`07c3422` / `campA-5a3df32768c2`) & Konsolidasi Stabilisasi Pra-V1.3.0 (2026-11-29)

- **Identitas & Anggaran Historis B7 (Dipelihara Utuh, 0 Pemanggilan Live Baru):**
  - Subjek historis: `07c3422a095396ddd3249cef0032baa77b6f0321` (`campaign_id: campA-5a3df32768c2`, ledger: `evals/results/b7-budget-07c3422.json`, SHA-256 kandidat: `d5eec8c8bd6aa621f7a348c5bc01a8b4c46f44daf935db7695141b07950247e8`).
  - Kontrol: **`2/2 PASS`** (`child_health-1-64ffa9f5`, `isolation_canary-2-fadf5415`).
  - Sel discovery: **`10/10 PASS`** secara fungsional (`N/F`, `S/G`, `S/A`, `S/R`, `N/S` — 5 pasangan lengkap).
  - Konsumsi anggaran kumulatif: **`15/16`** (`3` historis + `12` di `campA-5a3df32768c2`), **`1` cadangan tak teralokasi tersisa** (`0` pemanggilan live baru pada fase stabilisasi ini).
- **Observasi Overhead & Utilitas Kapabilitas (`INCONCLUSIVE_ZERO_ACTIVATION`):**
  - Pada seluruh sel perlakuan MCP (`G`, `A`, `R`, `F`), jumlah pemanggilan MCP aktual teramati adalah **`0`** (`actual_capability_invocation.mcp_calls == 0`), sementara overhead token & waktu dinding teramati meningkat pada fixture kecil (`b7-localized-edit-001`: `F` `136,750` input / `29.5s` vs `N` `94,808` / `20.5s`; `b7-graph-multi-module-001`: `G` `181,757` / `48.8s` vs `S` `105,296` / `29.8s`).
  - Selain itu, telemetri pembacaan skill historis mencatat `observed_skill_reads: []` pada `efficient-coding` dan `odoo-engineering` meskipun upaya baca `SKILL.md` terjadi (`effTry=true`, `odooTry=true`), karena frontmatter kanonik `name: afyx-efficient-coding` / `name: afyx-odoo-engineering` tidak cocok dengan regex alias lama di `evals/harness/run.py`.
  - **Kesimpulan Evaluasi yang Sah:** Kebenaran fungsional `10/10 PASS` **tidak** diklaim sebagai bukti utilitas kapabilitas MCP yang terverifikasi (`attributable_utility: INCONCLUSIVE_ZERO_ACTIVATION` untuk perlakuan tanpa aktivasi aktual).
- **Penutupan Stabilisasi Terkonsolidasi (Batch 01–04):**
  - Seluruh cacat prioritas `N1–N15` dan temuan terkait telah ditutup dan terdokumentasi di [AFYX_V130_CONSOLIDATED_DEFECT_REGISTER.md](AFYX_V130_CONSOLIDATED_DEFECT_REGISTER.md).
  - Keputusan rilis tetap **`NO_GO`** untuk publikasi otomatis sebelum `FINAL-02` diotorisasi Owner dan gerbang eksternal (evaluasi utilitas dengan aktivasi aktual bila diotorisasi, `D.6`, host eksternal) selesai.


## Matriks penerimaan terkini AFYX-375

Tinjauan 2026-11-29 menindaklanjuti checkpoint #11523 dan sumber awal `4244a783494c3958a36709b46ed3d7cdab7d8ccf`. Matriks ini mengendalikan keputusan saat ini. Bagian sebelumnya menyimpan bukti historis beserta subjek aslinya. Revisi tinjauan hanya mengubah harness, uji deterministik, dan dokumen penerimaan. Perubahan produk dalam stabilisasi Batch 01–04 tetap perlu diuji pada jalur yang terdampak. Artefak tinjauan dicatat dengan SHA sumber dan digest pada receipt freeze di luar checkout.

| Kewajiban dan kontrak | Status | Bukti dan dampak | Reacceptance yang masih diperlukan |
|---|---|---|---|
| N15, eksekusi validator atas perubahan model | PASS untuk Linux WSL2 dan penolakan fail-closed | Uji nyata membuktikan akses ke workspace dan penolakan file sintetis di luar workspace, env sintetis, serta loopback host. Job Object dan allowlist lama tidak memberi cakupan setara. | Tidak perlu sesi model. Host yang tidak menyediakan isolasi memadai tetap BLOCKED untuk validator ini. |
| N4, retensi ACE | PARTIAL | Akses kedaluwarsa dan perlindungan referensi bersama diuji. Tidak ada GC terjadwal pada jalur produk. Koleksi fisik bersifat eksplisit dan terbatas hingga 4096 entri sesi. Referensi lama tanpa TTL serta metadata sesi dipertahankan. | Pemilik mengonfirmasi kesesuaian batas dengan kontrak retensi atau meminta koreksi terfokus sebelum GO. |
| Batas konfirmasi kampanye | PASS | Harness menjepit reservasi terhadap kontrak dan jumlah yang sudah direservasi. Regresi resume memakai ledger sintetis. | Tidak perlu mengulang B7. |
| Graph standalone, identitas dan relasi | PARTIAL | Instalasi dan kueri terdahulu teramati. Stabilisasi menyentuh redaksi sumber serta pemulihan lock. | Smoke kandidat final pada kueri, redaksi dan lifecycle indeks yang terdampak. |
| Context standalone, reduksi OFF dan pemulihan original | PARTIAL | Reduksi dan retrieval sebelumnya terverifikasi pada artefak terdahulu. Stabilisasi mengubah compactor, retensi dan lock. | Smoke ACE dan retrieval kandidat final untuk lintasan yang berubah, dengan cakupan N4 eksplisit. |
| Forge standalone dan Workflow terintegrasi, advisory A8 | PARTIAL | CLI dan MCP terpasang sebelumnya menghasilkan rencana baca-saja PROPOSED_NOT_EXECUTED. Bukti Antigravity sebelumnya mengonfirmasi hasil rencana. Stabilisasi mengubah integritas evaluasi serta lingkungan integrasi. | Smoke terpasang pada integrasi kandidat final dan pemeriksaan gabungan T12. Lama berlaku pada subjek asal. |
| Odoo Engineering, Expert dan Efficient Coding standalone dan routing | PARTIAL | B7 mencatat baca skill pada fixture dan kelulusan fungsional. D.5 tersedia untuk Expert. Stabilisasi mengubah pembacaan telemetri dan lifecycle instalasi, sehingga bukti historis belum mewakili produk final. | Smoke terpasang dan pemisahan tanggung jawab T12, serta D.6 untuk kualitas Expert. |
| Installer dan runtime bersama, termasuk opt-in/OFF dan lifecycle | PARTIAL | Cakupan FINAL-01 historis terikat checksum asal. Batch 02–03 menyentuh lock, rollback, cache dan verifikasi provider. | Uji terpasang terfokus pada lifecycle terdampak serta penerimaan integrated flow T12. |
| Codex, discovery dan pemanggilan pada host | PARTIAL | Graph aktual serta kontrol WSL2 B7 lulus pada subjek historis. B7 tidak mengamati panggilan MCP. Stabilisasi menyentuh migrasi lock MCP dan verifikasi lifecycle. | Periksa lifecycle dan kontrak Graph/Workflow yang terdampak pada kandidat final, dengan lingkungan host terisolasi. |
| Antigravity Extension, discovery, root dan MCP | PARTIAL | Graph standalone dan Workflow Forge pada subjek 07c3422 terverifikasi dari transkrip mentah. Indeks internal Graph kekurangan metadata kelengkapan. Discovery skill UI belum teruji. Batch 03 menyentuh migrasi konfigurasi historis. | Uji lifecycle dan discovery yang terdampak pada kandidat final. Cakupan skill UI dan indeks internal tetap terpisah. |
| Claude Code, penerimaan aktual provider | BLOCKED | Cakupan hermetik historis 22/22. Host aktual terhalang autentikasi/antarmuka. Stabilisasi menambah verifikasi Claude pada shell POSIX. | Operator host yang berwenang memverifikasi discovery, invocation dan lifecycle yang didukung. |
| macOS eksternal | BLOCKED | CI macOS dan paket target membantu verifikasi teknis. Bukti host eksternal belum tersedia. | Operator macOS eksternal menguji artefak Unified Kit yang sama pada kontrak host yang berlaku. |
| Expert D.6 independen | BLOCKED | D.5 menjadi masukan, dengan persiapan reviewer T06.R0. Belum ada putusan terpisah. | Pemilik menunjuk reviewer independen dan prinsipal terpisah. |
| T07 A1/B1 | BLOCKED | Urutan kontrak mensyaratkan D.6. | Jalankan setelah keluaran D.6 memenuhi prasyarat. |
| T12 formal dan Phase 10–11 yang berlaku | NOT_TESTED | Definisi roadmap mensyaratkan Unified Kit final terpasang, identitas dan provenance, lima smoke standalone, alur gabungan, ownership, provider, kegagalan/pemulihan dan batas sumber daya. CI dan uji komponen tidak mencakup kontrak ini. | Jalankan T12 terhadap artefak final yang persis setelah prasyarat host dan cakupan diterima. |
| Distribusi dan signing | Lingkup disetujui / provenance publik BLOCKED | NPM_DISTRIBUTION dan DEFER_STANDALONE_WINDOWS_EXE berlaku. Authenticode EXE yang ditunda berada di luar cakupan. Integritas sumber dan bundel kandidat perlu dicatat pada freeze. Provenance npm publik mengikuti kontrak publikasi final. | Pemilik mengonfirmasi apabila lingkup distribusi atau kebijakan signing berubah. Publikasi membutuhkan FINAL-02. |
| B7 historis, subjek 07c3422 | PASS fungsional / INCONCLUSIVE untuk utilitas | campA-5a3df32768c2 mencatat 10/10 fungsional, 2/2 kontrol dan nol aktivasi MCP. Otorisasi awal 16, konsumsi historis 3, kampanye 12, cadangan tak teralokasi 1. | Kampanye ditutup. Cadangan tetap di luar kampanye dan tidak digunakan pada tinjauan ini. |

**Putusan NO_GO.** Putusan pemilik yang tersisa mencakup kesesuaian batas retensi N4, penunjukan evaluator D.6 dan operator host yang berwenang, pemenuhan T07 serta T12, dan otorisasi FINAL-02 setelah gerbang tersebut selesai. Bukti terpasang lama tetap berlaku pada lingkup dan artefak asalnya. Perubahan versi, promosi, tag, dan publikasi berada di tahap FINAL-02.

## V1.3.0 · Amendemen Bounded Release Scope AFYX-375

Pemilik menyetujui cakupan prospektif pada 2026-11-29 setelah checkpoint #11524. Matriks ini berlaku untuk V1.3.0. Bukti historis tetap mengikuti subjek dan kontrak asal.

| Kontrak | Disposisi V1.3.0 | Bukti dan syarat |
|---|---|---|
| N4 | Batas diterima pemilik · PARTIAL | Penghapusan fisik melalui collectExpired(), maksimal 4.096 entri sesi, metadata lama dipertahankan. Tidak ada jaminan penghapusan otomatis. |
| N15 | PASS pada Linux dengan isolasi terverifikasi dan pada penolakan fail-closed | Validator dengan masukan model hanya berjalan saat isolasi memadai. Host lain menolak eksekusi. |
| Engineering Expert | Preview opt-in | Pilihan komponen eksplisit. Petunjuk bersifat advisory. Penerimaan teknis packaging dan lifecycle tetap berlaku. |
| Claude Code aktual eksternal | DEFERRED_BY_OWNER_SCOPE · BLOCKED | Bukti hermetik historis tidak mengubah status penerimaan aktual. Lifecycle deterministik tetap berlaku untuk jalur yang didukung. |
| Pilot macOS eksternal | DEFERRED_BY_OWNER_SCOPE · BLOCKED | CI dan packaging macOS tetap berlaku. Bukti eksternal belum tersedia. |
| D.6 independen dan T07 komparatif | DEFERRED_BY_OWNER_SCOPE · BLOCKED | D.5 menjadi bukti masukan. Klaim independen dan komparatif berada di luar cakupan preview. |
| B7 historis | Tertutup · PASS fungsional, INCONCLUSIVE utilitas | 10/10 fungsional, 2/2 kontrol. Satu cadangan tetap tidak dialokasikan. |
| Produk terpasang dan T12 scoped | NOT_TESTED pada saat pembekuan sumber | Graph, ACE default OFF, Forge advisory A8, Efficient Coding, Odoo, runtime terotorisasi, Expert Preview dan Usage Tracking opsional. T12 mengikat versi, sumber, artefak, perilaku standalone dan gabungan, keamanan, recovery, ownership dan platform yang berlaku. |
| Forge A12, TB7 dan Phase 10–11 | Gerbang yang masih berlaku · BLOCKED | Amendemen ini hanya menunda empat penerimaan yang disebutkan di atas. Klaim Forge stabil tetap di luar batas A8. Gerbang A12, TB7 dan Private Beta memerlukan bukti atau disposisi kontrak eksplisit sebelum GO. |
| Distribusi dan provenance | NPM_DISTRIBUTION · DEFER_STANDALONE_WINDOWS_EXE | Cakupan npm dan GitHub Release. Aturan provenance rilis final tetap berlaku. EXE standalone ditunda. |

Putusan pada saat pembekuan sumber **NO_GO**. Hasil T12 dan receipt kandidat pada SHA final dicatat di luar checkout untuk mengikat bukti ke byte artefak. FINAL-02 memerlukan otorisasi pemilik terpisah setelah GO.

## Penutupan Penerimaan Final V1.3.0 (AFYX-375 · Bounded Release Scope)

Bagian ini merupakan matriks penerimaan otoritatif terkini untuk kandidat rilis **V1.3.0** berdasarkan arahan Project Control [AFYX-375 #11525](https://afifbendol.atlassian.net/browse/AFYX-375?focusedCommentId=11525) dan [AFYX-375 #11526](https://afifbendol.atlassian.net/browse/AFYX-375?focusedCommentId=11526). Seluruh bagian historis di atas tetap dipertahankan utuh pada subjek asalnya. Receipt freeze final beserta digest SHA-256/SHA-512 artefak kandidat dan bukti penerimaan terpasang disimpan di luar checkout terpaket agar tidak menimbulkan siklus rebuild sirkular.

| Gerbang / Item | Status Kontrak | Ringkasan Bukti & Batas |
|---|---|---|
| `RT-01` — Versi independen Kit (`1.3.0`) vs Graph (`1.2.1`) | **PASS** | `scripts/tests/test_v101_regressions.mjs` memverifikasi paritas internal Kit (`1.3.0`) dan Graph (`1.2.1`) secara independen tanpa melemahkan validasi mismatch intra-komponen. |
| `RT-02` — Fingerprint B4 dan readiness sumber | **PASS** | `evals/environment-v1.3.0-b4.json` dipulihkan ke bukti freeze WSL asal dan divalidasi terhadap subjek historis. Readiness sumber memakai fixture terpisah `scripts/tests/fixtures/aqsa06-b4-source-readiness.json`. Artefak B7 tidak berubah. |
| `RT-03` — Katalog Engineering Expert Preview | **PASS** | `scripts/tests/test_modular_integration.py` memverifikasi `Afyx Engineering Expert (Preview)` sebagai komponen `optional` eksplisit tanpa aktivasi diam-diam. |
| `RT-04` — Metadata keamanan aktif | **PASS** | `SECURITY.md` diperbarui ke jalur pengembangan aktif `1.3.0` tanpa mengubah catatan rilis historis. |
| `RT-05` — Deteksi Claude Code VS Code Extension (`anthropic.claude-code`) | **PASS** | `scripts/afyx-provider-inventory.mjs`, `scripts/afyx-midnight-circuit.mjs`, `scripts/afyx-doctor.ps1`, dan `scripts/afyx-doctor.sh` membedakan 5 status host (`CLAUDE_CLI_AND_EXTENSION_PRESENT`, `CLAUDE_CLI_PRESENT`, `CLAUDE_VSCODE_EXTENSION_PRESENT`, `CLAUDE_HOST_DETECTION_UNVERIFIED`, `CLAUDE_HOST_NOT_FOUND`), mendukung `AFYX_VSCODE_EXTENSIONS_DIR`, memvalidasi `package.json` & `.obsolete`, tidak menganggap `~/.claude` saja sebagai terpasang, dan tidak melebih-lebihkan kesiapan autentikasi/runtime. |
| `IA-02` — Kesiapan indeks internal Graph | **PASS** | `scripts/afyx-universal-runtime.mjs` dan `scripts/tests/test_ia02_graph_index_readiness.mjs` membuktikan indeks resmi (`extractionVersion: 32`, `index_state: complete`) berstatus `indexReady: true, indexFresh: true`, sedangkan metadata hilang/usang, pending changes, dan sibling tak berizin gagal aman (*fail-closed*). |
| `FG-01` — Forge A12 (dalam batas A8) | **PASS** | Perencanaan advisory terbatas A8, kontrak versi stabil, `PROPOSED_NOT_EXECUTED`, penolakan eksekusi otonom, dan degradasi aman terverifikasi; kampanye 36-sel historis yang di-waive tidak dibuka ulang. |
| `FG-02` — Platform TB7 (Bounded Scope) | **PASS** | Deteksi teknis, konfigurasi terisolasi, dan lifecycle terpasang diverifikasi untuk Codex, Antigravity (MCP global + resolusi workspace dinamis), dan Claude Code VS Code Extension tanpa CLI. Penerimaan eksternal aktual Claude & pilot macOS eksternal tetap `DEFERRED_BY_OWNER_SCOPE`. |
| `FG-03` — Phase 8 Representative Evidence | **PASS** | Bukti dogfood representatif & B7 historis (`07c3422`, `10/10` fungsional, `2/2` kontrol, `0` aktivasi MCP, utilitas `INCONCLUSIVE`, `1` cadangan tersisa) dipelihara utuh tanpa klaim efisiensi universal. |
| `FG-04` — Phase 9 Hardening | **PASS** | Regresi keamanan/kontainment `N1–N15`, 5/5 gerbang wajib repositori, kepemilikan sumber native (`531` berkas), dan integritas paket tanpa biner native terverifikasi. |
| `FG-05` — Scoped T12 Installed Acceptance | **VERIFIED_IN_FREEZE_RECEIPT** | Dijalankan pada byte tarball kandidat otoritatif tepat setelah `dev` CI 6/6 hijau; receipt disimpan di luar checkout. |
| `FG-06` — Phase 10 Private Beta Exit | **PASS** | Jalur rilis stabil terdahulu (`v1.0.x`–`v1.2.1`), stabilisasi kontrak upgrade & konfigurasi lintas host, diagnostik, dan triase cacat pemblokir rilis (`N1–N15`, `RT-01–RT-05`, `IA-02`) memverifikasi pembekuan kontrak perilaku dan upgrade V1.3.0 dalam Bounded Release Scope. |
| `FG-07` — Phase 11 Stable Release Gate | **VERIFIED_IN_FREEZE_RECEIPT** | Seluruh syarat independensi native, kontrak stabil, lifecycle, keterbatasan terdokumentasi (`N4`, `N15`, Expert Preview), penundaan terotorisasi (`DEFERRED_BY_OWNER_SCOPE`), 5/5 gerbang wajib, dan CI 6/6 diverifikasi pada SHA final sebelum `FINAL-02`. |

### Batas Diterima & Penundaan Terotorisasi (`DEFERRED_BY_OWNER_SCOPE`)
- **N4 (Retensi ACE):** Batas diterima pemilik (`PARTIAL` / `ACCEPTED_LIMITATION`; `collectExpired()` eksplisit, maks 4.096 sesi, metadata lama dipertahankan).
- **N15 (Isolasi Validator):** Terverifikasi pada Linux `bwrap` dan penolakan *fail-closed* di host lain.
- **Engineering Expert:** Status **Preview**, *explicit opt-in* saja.
- **Ditunda oleh Owner (`DEFERRED_BY_OWNER_SCOPE`):** Penerimaan eksternal aktual Claude Code, pilot macOS eksternal, Expert D.6 independen, Expert T07 komparatif, serta Standalone Windows EXE (`NPM_DISTRIBUTION` + `DEFER_STANDALONE_WINDOWS_EXE`).
