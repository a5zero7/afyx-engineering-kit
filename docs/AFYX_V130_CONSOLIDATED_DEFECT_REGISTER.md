# AFYX V1.3.0 — Consolidated Defect Register (N1–N15 & Related Stabilization)

## Audit #6 — Kandidat V1.4.1 (2026-12-04)

| Tiket | Disposisi | Bukti |
|---|---|---|
| AFYX-395 | Masking CDP `pierce: true` untuk closed shadow root & 60k node; prefilter locator dua tahap 50k node + `BROWSER_LOCATOR_TIMEOUT` | Regresi browser `test_browser_*.mjs` (`46/46`). |
| AFYX-396 | Urutan prerelease SemVer, partial uninstall continuation, deteksi Claude Desktop Linux `/proc`, ACE `skippedExpiredDigests` atomik, dan backpressure pipe `64 MiB` | Regresi Claude/Desktop, ACE, dan Browser security. |
| AFYX-397 | Optimasi round-trip CDP `locate()`, unified lifecycle probe (`afyx-lifecycle-probe.mjs`), dan pemadatan skema/instruksi MCP | Benchmark terukur + regresi penuh `5.977` Vitest & `5/5` gerbang wajib. |

Ketiga tiket tercatat `Done` (`397/397`). Status distribusi `1.4.1` mengikuti receipt rilis.

## Audit #5 — Kandidat V1.4.0

| Tiket | Disposisi | Bukti |
|---|---|---|
| AFYX-392 | Konfigurasi Claude workspace dan status tindakan yang diperlukan, pipe CDP privat, serta kontrol origin worker dan OOPIF | Regresi browser dan provider. Opt-in portabel diuji pada paket pra-tag Windows dan Linux. |
| AFYX-393 | Retensi referensi ACE, lifecycle Claude Desktop, shutdown Host Bridge, verifikasi drift, dan uninstall provider milik AFYX | Regresi retensi, doctor, lifecycle, dan fixture perubahan payload Graph, Context, dan Forge. |
| AFYX-394 | Anggaran dan cleanup browser, locator halaman besar, masking, deteksi kanal Chromium, dan gerbang CI | Regresi 42/42 pada penutupan AUDIT5, termasuk Edge aktual. |

Ketiga tiket tercatat `Done`. Status distribusi 1.4.0 mengikuti receipt rilis.

## Audit #4 — Kandidat V1.3.5 (2026-12-01)

| Tiket | Temuan audit | Disposisi kandidasi |
|---|---|---|
| AFYX-389 | B1, B2, B7, B8 | Parser teks Claude, pemilihan CLI ekstensi dan drift berbasis revisi komponen serta digest diperbaiki. Fixture mencakup penolakan scope/koneksi yang salah dan receipt yang tidak dapat diverifikasi. |
| AFYX-390 | B3, B4, B5, B6, B9, N8 residual, `verify.sh` | TTL absolut ACE, pencatatan GC, framing dan penghentian Host Bridge, fallback CLI, uninstall parsial, dan deteksi drift diuji lokal. |
| AFYX-391 | Ekosistem Claude | Fixture memverifikasi lifecycle Desktop, IDE, Code tab, workspace dan instruksi global. Pembuktian fixture mencakup konfigurasi dan handshake lokal. |

Status publikasi dan penutupan Jira mengikuti gerbang exact-artifact V1.3.5 pada catatan kesiapan rilis.

## Checkpoint korektif V1.3.3 — AFYX-388 (2026-11-30)

| Temuan | Disposisi | Bukti |
|---|---|---|
| Kontrak smoke test V1.3.2 | `CORRECTED` | Tes standalone yang melewati konfigurasi provider sebelumnya juga mewajibkan proyeksi Codex. [TAG_CI 46300453851](https://github.com/a5zero7/afyx-engineering-kit/actions/runs/46300453851) gagal pada Linux dan Windows. Hasil historis itu tetap `FAIL`. |
| Retest kandidat beku V1.3.2 | `PASS` | Artefak identik `c3f60b9d…` lulus pada Windows dan Ubuntu WSL2. Tes memisahkan negasi lima root provider dari integrasi tiga provider dan menguji kepemilikan, Claude extension-only sintetis, repair, idempotensi, serta penghapusan selektif. |
| Urutan acceptance paket | `IMPLEMENTED`, hasil CI `PENDING` | Smoke artefak persis Linux/Windows dan TUI UI Architect wajib lulus sebelum tagging. TAG_CI tetap memeriksa artefak yang akan diterbitkan. |

## Checkpoint korektif V1.3.2 — AFYX-388 (2026-11-29)

**Status:** koreksi diterapkan; penerimaan lintas-platform pada SHA final dan exact-artifact masih menunggu. Jangan menutup AFYX-388 sebelum bukti kandidat persis, CI yang berlaku, dan public acceptance yang diwajibkan tersedia.

**Defect terkonfirmasi:** alur installer statis PowerShell/Bash tidak merutekan `afyx-ui-architect` yang dipilih dari manifest/TUI ke seluruh tindakan lifecycle. Verify/doctor juga belum menunjukkan keadaan opt-in dengan konsisten. Pada tarball npm V1.3.1 (`e64b3891a98e2a3ab8a06bbdc889dbb48191a31f`, SHA-256 `361ed4811a461b11fc4859674a96c03a79b908d7a526e85dd82e06436c66785e`), smoke baseline mereproduksi UI Architect tidak terpasang pada seleksi eksplisit dan baris plan `MISSING` dengan ownership `NONE`.

**Koreksi minimum:** daftarkan ID pada dispatch installer, versi/manifest validasi, definisi skill dan provider projection PowerShell/Bash; samakan status verify/doctor; biarkan komponen tidak terpilih tetap opsional. Repair/update dan uninstall menggunakan lifecycle/ownership yang ada. Tidak ada perubahan preset atau konten engineering skill.

**Evidence saat checkpoint:** lifecycle Windows working-source mencakup selected install, verify, expected missing failure, repair/update, repeated install, enam root, targeted/full uninstall dan preservasi file asing. TUI custom working-source lulus setelah harness menutup layar akhir dengan Esc sesuai aksi yang dinyatakan TUI; receipt merekam seleksi hanya UI Architect, `Plan/afyx-ui-architect: OK`, exit 0, serta tidak ada penulisan konfigurasi harian. Pengujian tujuh komponen Windows pada checkout kotor gagal sebelum mencapai UI Architect karena cache Graph lama (`66911bb`) tidak cocok dengan sumber working tree; hasil itu tidak dihitung sebagai acceptance produk. Gate acceptance paket kini menjalankan selection penuh yang sesuai platform dan UI Architect eksplisit dari tarball staging persis di Windows/Ubuntu, dengan penjagaan User PATH. CI POSIX, exact-artifact, tag, dan public acceptance belum dinyatakan lulus di checkpoint ini.

## Checkpoint korektif V1.3.1 — 2026-11-29

- **Defect publikasi dikonfirmasi:** job publish mengubah direktori ke hasil unduhan artifact tetapi memakai package spec tanpa awalan ./ . Koreksi kandidat memakai path lokal eksplisit, menolak file bukan regular atau di luar staging, dan mempertahankan verifikasi digest serta .afyx-source-revision.
- **Gate artifact:** job accept mengunduh artifact yang sama dari stage, memverifikasi versi, identitas sumber, checksum, inventory, dan smoke package terinstal sebelum job publish dapat berjalan. Job accept tidak mendapat NPM_TOKEN atau izin OIDC.
- **Regresi lokal:** 4/4 PASS, termasuk resolusi tarball lokal sintetis dengan npm offline. Penerimaan artifact TAG_CI belum dijalankan karena Phase 10 masih wajib dan BLOCKED.
- **Phase 10:** tetap BLOCKED. Roadmap kini mencatat W8 BLOCKED; AFYX-10 menyebut source state PLANNED dan AFYX-250 hanya readiness. Status Jira Done tidak dipakai sebagai bukti beta.
- Putusan rilis V1.3.1: NO_GO sampai bukti Phase 10 yang memenuhi kontrak tersedia. Tidak ada tag, promosi main, publikasi, atau penutupan AFYX-375.

Lihat tabel V1.3.1 pada docs/RELEASE_READINESS.md sebagai ringkasan status saat ini; bagian historis register ini dipertahankan.


**Governance:** Epic `AFYX-375` | **Baseline Sebelum Stabilisasi:** `07c3422a095396ddd3249cef0032baa77b6f0321` | **Package Version:** `1.2.1` (belum dinaikkan ke `1.3.0`)

Dokumen ini merupakan register kanonik tunggal untuk seluruh cacat keamanan, kontainment, reliabilitas state, integritas siklus hidup installer/provider, dan integritas evaluasi yang ditutup pada fase stabilisasi terkonsolidasi pra-V1.3.0, beserta optimasi P2 yang ditunda secara sadar.

## Ringkasan Penutupan Batch 01–04

| ID | Batch | Kategori | Akar Masalah | Perbaikan Terverifikasi | Bukti Uji | Status |
|---|---|---|---|---|---|---|
| **N1** | 01 | Security / Containment | Graph MCP dapat melebar ke direktori induk workspace (`indexRoot`) sehingga mengekspos simbol/proyek saudara di luar `projectRoot` eksplisit. | Memisahkan `authorizedScope` (`projectRoots` tetap ketat `[resolve(explicitPath)]`) dari `indexRoot` penyimpanan, dengan proxy graf terbatasi (`createScopedGraphProxy`) di `afyx-graph/engine/src/mcp/session.ts` & `tools.ts`. | `test_batch01_security_containment.mjs` + 51 Graph Vitest (`mcp-initialize`, `security`, `source-reader`) | **CLOSED** |
| **N2** | 01 | Security / Containment | `afyx_document` dan `afyx_browser` pada Host Bridge tidak berbagi resolusi `projectRoot` tepercaya; batas `uploadFile`/`exportTrace`, file sensitif, ukuran baris MCP, konkurensi, dan shutdown belum dibatasi ketat. | Menambahkan `resolveProjectRoot` terpusat & fail-closed `PROJECT_CONTEXT_REQUIRED`, `uploadRoot`/`exportRoot` eksplisit, `DOCUMENT_SENSITIVE_FILE_DENIED`, `MAX_MCP_LINE_BYTES` (2 MiB), `MAX_CONCURRENT_REQUESTS` (4), dan shutdown timeout 5s di `scripts/afyx-host-bridge.mjs`, `afyx-optional-capabilities.mjs`, `afyx-document-intelligence.mjs`. | `test_batch01_security_containment.mjs` | **CLOSED** |
| **N3** | 01 | Privacy / Secret Safety | Pola deteksi & redaksi rahasia tidak konsisten antara Context persistence, Graph source reader/node reads, dan Browser redaction. | Menyelaraskan deteksi & redaksi rahasia (Bearer/Basic, env assignments, AKIA, ghp/github_pat, sk-, xox*, AIza, glpat-, npm_, JWT, URL berkredensial, private key) serta `isSensitiveFilePath` di `afyx-context/src/privacy.js`, `afyx-graph/engine/src/utils.ts`, `source-reader.ts`, `tools.ts`, `scripts/afyx-browser-devtools.mjs`. | `test_batch01_security_containment.mjs` + `test_b3_privacy.mjs` + Graph Vitest | **CLOSED** |
| **N13** | 01 | Correctness / Safety | `requiresInspectionPlan` salah mengklasifikasikan maksud baca-saja alami; pola penolakan perintah destruktif Forge masih sempit dan batasnya belum didokumentasikan eksplisit. | Memperbaiki pembedaan maksud baca-saja vs implementasi di `afyx-forge/src/planning.js`, memperluas penolakan perintah destruktif di `classifier.js`, dan mendokumentasikan secara eksplisit bahwa pemeriksaan regex adalah guardrail advisory, bukan batas keamanan menyeluruh. | `test_batch01_security_containment.mjs` + `afyx-forge/test/*.test.js` | **CLOSED** |
| **H1 (Graph CLI Args)** | 01 | Security | Argumen posisional Graph CLI pada adapter host belum menolak injeksi flag berawalan `-` atau karakter kontrol. | Menambahkan `assertSafeGraphCliArg` (`INVALID_GRAPH_ARGUMENT`) di `scripts/afyx-host-adapters.mjs`. | `test_batch01_security_containment.mjs` | **CLOSED** |
| **N4** | 02 | State / Storage | Re-persist digest di `afyx-context/src/storage.js` memperpanjang TTL secara tak terbatas dan scan sesi terbatas pada 128 sesi. | Menghentikan perpanjangan TTL tanpa syarat untuk digest yang masih hidup dan menaikkan batas scan sesi ke 4096 sambil menjaga seluruh referensi aktif. | `test_batch02_state_reliability.mjs` | **CLOSED** |
| **N5** | 02 | Concurrency / Locking | Reklamasi lock mati di `afyx-context/src/invocation-trace.js` rentan kondisi balapan kepemilikan ganda. | Menyerialisasi reklamasi lock mati melalui klaim `.recovery` eksklusif (`acquireRecoveryClaim`) dengan verifikasi baca-ulang di dalam klaim. | `test_batch02_state_reliability.mjs` + `test_b4_invocation_trace.mjs` | **CLOSED** |
| **N6** | 02 | Locking / Migration | File reguler lama `.afyx-codex-mcp.lock` memblokir migrasi lock direktori meski PID sudah mati. | Menambahkan `tryMigrateLegacyCodexLock` di `scripts/afyx-mcp-integration.mjs`: migrasi aman hanya jika PID terkonfirmasi mati (`ESRCH`), menolak PID hidup (`MCP_LOCK_HELD`) dan file asing (`MCP_LOCK_OWNERSHIP_UNKNOWN`). | `test_batch02_state_reliability.mjs` | **CLOSED** |
| **N7** | 02 | Memory / Integrity | `cli-compactor.js` tidak membatasi ukuran output hasil kompresi dan menandai `losslessRecovery: true` tanpa bukti spill terverifikasi. | Menambahkan batas `maxCompactedBytes` (default 64 KiB) di `compact()` & `compactStream()` dan mensyaratkan `spillFilePath && spillHash && !truncated` untuk `losslessRecovery: true`. | `test_batch02_state_reliability.mjs` | **CLOSED** |
| **N9** | 02 | Locking / Graph | File `.recovery` yatim pada `FileLock.acquire()` di `afyx-graph/engine/src/utils.ts` dapat memblokir akuisisi lock secara permanen setelah crash. | Menyimpan PID pengklaim ke `<lockPath>.recovery` dan mereklamasi secara aman hanya jika PID terkonfirmasi mati (`ESRCH`), sambil tetap memblokir klaim hidup/tidak dikenal. | `test_batch02_state_reliability.mjs` + Graph build | **CLOSED** |
| **H2 (StateCoordinator)** | 02 | Locking / Context | Direktori `.ace-lock` yang ditinggalkan saat penulisan `.owner.<uuid>.tmp` tidak dapat pulih otomatis meski PID mati. | Menambahkan `#recoverIncompleteOwner()` di `afyx-context/src/coordination.js` untuk pemulihan aman hanya atas 1 file `.owner.*.tmp` dari PID terkonfirmasi mati. | `test_batch02_state_reliability.mjs` | **CLOSED** |
| **N8** | 03 | Lifecycle / Uninstall | Uninstall multi-provider gagal keras ketika Codex CLI tidak terpasang meskipun tidak ada entri AFYX pada `config.toml`. | Menambahkan penanganan terukur pada `uninstall.ps1` dan `uninstall.sh`: skip bersih bila CLI Codex absen & tanpa entri AFYX; beri peringatan & lanjutkan provider lain bila ada entri AFYX (gagal hanya bila Codex satu-satunya target). | `test_batch03_lifecycle_integrity.mjs` | **CLOSED** |
| **N10** | 03 | Cache / Release Staging | Staging cache rilis jarak jauh pada `resolve-git-release-artifacts.mjs` tidak menandai status staging vs committed atau memverifikasi ulang checksum pasca-salin. | Menambahkan `validateRemoteReleaseCache` dan marker dua fase `STAGING` -> `COMMITTED` (`.afyx-remote-release-cache.json`) dengan verifikasi SHA-256 pasca-salin. | `test_batch03_lifecycle_integrity.mjs` | **CLOSED** |
| **N11** | 03 | Lifecycle / Rollback | Rollback transaksi skill pada `AfyxSkillLifecycle.psm1` dan `afyx-skill-lifecycle.sh` belum memverifikasi ulang kepemilikan skill hasil pemulihan sebelum menghapus `.afyx-active`. | Melacak state pemindahan eksplisit, memverifikasi kepemilikan skill pasca-rollback, dan mempertahankan backup terproteksi jika rollback tidak lengkap. | `test_batch03_lifecycle_integrity.mjs` | **CLOSED** |
| **N12** | 03 | Provider / Resilience | Berkas historis `.agents/mcp_config.json` yang rusak (JSON invalid) dapat mengganggu inspeksi/siklus hidup Antigravity global. | Membungkus inspeksi historis di `scripts/afyx-provider-integration.mjs` agar mengembalikan `HISTORICAL_MALFORMED` tanpa menjatuhkan siklus hidup global dan menolak migrasi secara *fail-closed* sambil menjaga byte asli utuh. | `test_batch03_lifecycle_integrity.mjs` + `test_antigravity_provider_contract.mjs` | **CLOSED** |
| **H3 (`verify.sh` Parity)** | 03 | Verification | `verify.sh` belum memeriksa status integrasi MCP Claude Code sebagaimana `verify.ps1`. | Menambahkan blok verifikasi `Claude Code MCP` di `verify.sh` melalui `afyx-provider-integration.mjs --providers claude`. | `test_batch03_lifecycle_integrity.mjs` | **CLOSED** |
| **N14** | 04 | Evaluation Integrity | Harness B7 menyatukan kelulusan fungsional dengan utilitas kapabilitas, belum mengecek kesiapan indeks Graph lokal, dan gagal menghitung baca `SKILL.md` untuk alias `efficient-coding`/`odoo-engineering` terhadap frontmatter `afyx-*`. | Memperbaiki pencocokan alias frontmatter di `activation_evidence()`, menambahkan `verify_graph_index_readiness()`, dan memisahkan secara eksplisit 5 dimensi evaluasi (`functional_correctness`, `treatment_availability`, `actual_capability_activation`, `telemetry_integrity`, `attributable_utility`) di `evals/harness/run.py`. | `test_batch04_eval_integrity.py` + `test_b4_benchmark_readiness.py` | **CLOSED** |
| **N15** | 04 | Evaluation Security | Eksekusi `validation_command` atas kode hasil modifikasi model mewarisi seluruh environment host (termasuk token/kredensial) tanpa batas isolasi. | Menambahkan `build_isolated_validation_env()` (allowlist minimal + `HOME`/`TEMP` terisolasi + `PYTHONNOUSERSITE=1`) dan `run_isolated_validation()` (`bwrap --unshare-net` di POSIX dengan fail-closed `VALIDATION_ISOLATION_UNAVAILABLE` saat mode ketat, serta Job Object + env allowlist di Windows). | `test_batch04_eval_integrity.py` | **CLOSED** |
| **H4 (CI Coverage)** | 04 | CI / Regression | Regresi Batch 01–04 dan kontrak Antigravity belum seluruhnya terdaftar pada `.github/workflows/ci.yml`. | Menambahkan `test_batch01_security_containment.mjs`, `test_batch02_state_reliability.mjs`, `test_batch03_lifecycle_integrity.mjs`, `test_antigravity_provider_contract.mjs`, `test_b4_benchmark_readiness.py`, dan `test_batch04_eval_integrity.py` ke `.github/workflows/ci.yml`. | GitHub Actions CI | **CLOSED** |

## Optimasi P2 yang Ditunda Secara Sadar (Deferred)

1. **Incremental AST / Index Delta Caching lintas-sesi Graph** — tidak menghalangi stabilitas atau keamanan V1.3.0; dijadwalkan pasca-V1.3.0.
2. **Kompresi streaming adaptif multi-tahap untuk log >100 MiB pada ACE** — batas 64 KiB + spill terverifikasi (N7) sudah menjamin keamanan memori dan pemulihan lossless; optimasi throughput ditunda ke pasca-V1.3.0.
3. **Standalone Windows EXE Signing (`AfyxSetup.exe`)** — ditunda sesuai keputusan distribusi resmi Owner (`NPM_DISTRIBUTION` + `DEFER_STANDALONE_WINDOWS_EXE`).


## Disposisi tinjauan akhir AFYX-375

Bagian ini memperbarui status tiga residu setelah checkpoint #11523. Tabel Batch 01–04 di atas merekam disposisi saat batch ditutup. Bukti penerimaan dan gerbang rilis terkini ada di [RELEASE_READINESS.md](RELEASE_READINESS.md#matriks-penerimaan-terkini-afyx-375).

| Residu | Status saat ini | Koreksi, bukti, dan batas |
|---|---|---|
| N15 | PASS untuk isolasi validator Linux dan penolakan pada host tanpa isolasi | Harness hanya menjalankan validator di bubblewrap Linux dengan namespace terpisah, runtime distro baca-saja, workspace temporer dan tmpfs privat. Windows, macOS, bubblewrap absen, dan startup isolasi gagal menolak eksekusi. Uji WSL2 memakai marker file, variabel dan listener loopback sintetis. Penerimaan validator pada host yang tidak mendukung konfigurasi ini tetap BLOCKED. |
| N4 | PARTIAL | TTL referensi baru default 30 hari. Persist ulang sebelum kedaluwarsa mempertahankan TTL, sedangkan persist setelah kedaluwarsa memulai periode baru. Referensi lama tanpa TTL masih dapat diakses sesuai kompatibilitas. Pembersihan fisik memerlukan pemanggilan eksplisit API collectExpired() dan mempertahankan blob yang masih dirujuk sesi aktif. Tidak ada pemanggil produk otomatis pada CLI atau Workflow. Pemindaian menolak lebih dari 4096 entri sesi per state, tanpa penghapusan parsial. Satu pemanggilan membatasi 64 penghapusan secara default dan maksimal 256. Metadata sesi tetap disimpan. Batas ini memerlukan penerimaan lingkup dari pemilik jika kontrak rilis mengizinkan pembersihan yang dipicu pemanggil. |
| Kebijakan konfirmasi | PASS | Seleksi konfirmasi mengambil minimum batas rencana, kontrak environment, dan saldo ledger. Seluruh reservasi konfirmasi terdahulu, termasuk gagal atau tertunda, mengurangi kapasitas pada resume. B7 tanpa batas eksplisit tidak mengalokasikan konfirmasi. Regresi memakai ledger sintetis dan tidak membuka ulang B7 historis. |


## Amendemen V1.3.0 AFYX-375

Persetujuan pemilik setelah #11524 menetapkan cakupan prospektif V1.3.0. [Matriks Bounded Release Scope](RELEASE_READINESS.md#v130--amendemen-bounded-release-scope-afyx-375) memuat disposisi empat penundaan dan gerbang yang masih berlaku. Kontrak dan bukti historis di atas tetap berlaku pada subjek asal.


## Amendemen Prospektif V1.3.4 (`AFYX-388` #11535)

Sesuai otorisasi eksplisit Owner pada checkpoint `#11535` (2026-11-30), amendemen prospektif berikut ditambahkan tanpa mengubah catatan historis `CLOSED` sebelumnya:

- **`N4` & `B14` (ACE Retention & Bounded Auto-Collection):** `ContextStore.#persist()` kini menerapkan perpanjangan kesegaran sliding berbasis `contentTtlMs` (`Math.max(expiresAt[digest] ?? 0, now + contentTtlMs)`), dan `persist()` / `snapshotAndPersist()` menjalankan `collectExpired({ maxDeletes: 16 })` pasca-transaksi secara non-blocking dengan guard reentrancy.
- **`IN-01`, `IN-02`, `B10`, `N8`, `N10`–`N12`, `N7`, `B12`, & Host Bridge Framing/Queue:** Ditutup pada subjek rilis `1.3.4` (`standalone_graph_version = 1.2.1`) dengan verifikasi regresi lokal dan CI lintas OS.
