# Afyx Usage Intelligence

**Afyx Usage Intelligence** (`afyx-usage-intelligence`, versi `1.0.0`) adalah komponen observabilitas penggunaan dan atribusi performa lintas-provider untuk AFYX Engineering Kit yang bersifat *local-first*, *metadata-only*, pasif (non-blocking), serta jujur membedakan metrik teramati dari metrik yang tidak tersedia (`NOT_AVAILABLE` / `NOT_MEASURED`).

## Prinsip Desain & Arsitektur

1. **Penemuan Provider & Ketersediaan** — Mendeteksi provider (`codex`, `antigravity`, `claude`) tanpa menganggap riwayat file lokal sebagai verifikasi autentikasi aktif.
2. **Koleksi Metadata Terotorisasi** — Tidak mengumpulkan prompt penuh, transkrip obrolan mentah, kredensial, atau isi repositori lain.
3. **Normalisasi & Deduplikasi (`afyx-usage/v1`)** — Memisahkan penghitung kumulatif vs event delta, mencegah *double-counting* cache token maupun migrasi state ganda, serta menolak penurunan penghitung (`COUNTER_DECREASE`).
4. **Atribusi Tugas & Sesi (`recordTaskOutcome` / `summarizeTasks`)** — Mengukur `completionRate`, `firstAttemptSuccessRate`, `retryCount`, `reworkCount`, `wallClockMs`, `toolCalls`, `bytesPerCompletedTask`, serta `tokensPerCompletedTask` (`null` bila token tidak diamati).
5. **Harga & Biaya Estimasi (`afyx-usage-pricing.json`)** — Biaya API-ekuivalen menggunakan tabel tarif lokal eksplisit dan **tidak pernah** disajikan sebagai tagihan langganan aktual (`ActualBilledCostUsd` tetap `$null`).
6. **Kompatibilitas Mundur & Naming Netral** — Mengonsolidasikan titik masuk netral (`install-afyx-usage-intelligence.ps1`, `afyx-usage-doctor.ps1`, `afyx-usage-pricing.json`, `afyx-usage-latest.json`, `AFYX_USAGE_DEBUG`) sembari mempertahankan alias legacy Codex (`install-codex-usage-tracker.ps1`, `codex-usage-doctor.ps1`, `codex-usage-pricing.json`, `codex-usage-latest.json`, `AFYX_CODEX_USAGE_DEBUG`).

## Cakupan Provider Saat Ini

| Provider | Sumber Data Lokal Terverifikasi | Status Telemetri |
|---|---|---|
| `codex` | Rollout/snapshot lokal Codex (`afyx-usage-latest.json` -> fallback `codex-usage-latest.json`) + Stop hook | `OK` / `NO_SESSIONS` / `PARTIAL` (Presentasi Terminal `VERIFIED`, ChatPanel `NOT_VERIFIED`) |
| `claude` | Integrasi opt-in `afyx-context usage --provider claude` (`claude-jsonl/v1`) bila path proyek lokal diotorisasi | `NOT_AVAILABLE` secara default (`PROVIDER_TELEMETRY_UNCONFIGURED` tanpa kolektor eksplisit) |
| `antigravity` | Sesi Gemini CLI chat terotorisasi (`gemini-cli-chat/v1`) dibedakan tegas dari telemetri native IDE Antigravity | Telemetri native Antigravity tetap `NOT_AVAILABLE` bila tidak tersedia |

## Perintah Umum (Windows PowerShell 7+)

- Reporter universal JSON:
  ```powershell
  pwsh -NoProfile -File tools/afyx-usage-intelligence/afyx-usage-intelligence.ps1 -Providers codex,antigravity,claude -Json
  ```
- Pemeriksaan kesehatan netral lintas provider:
  ```powershell
  pwsh -NoProfile -File "$env:USERPROFILE\.codex\tools\afyx-usage-doctor.ps1" -Providers codex,antigravity,claude
  ```
- Instalasi/migrasi aman komponen Usage Intelligence:
  ```powershell
  pwsh -NoProfile -File scripts/install-afyx-usage-intelligence.ps1
  ```
