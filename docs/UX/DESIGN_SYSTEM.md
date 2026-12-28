# Sistem desain AFYX

Satu sumber untuk tampilan semua antarmuka AFYX. Nilainya ada di [`design-tokens.json`](design-tokens.json); uji [`test_design_tokens.mjs`](../../scripts/tests/test_design_tokens.mjs) dan `ui-theme.test.ts` di Graph memastikan tiap antarmuka memakai nilai yang sama. Arti status, progres, dan galat ada di [PRESENTATION_CONTRACT.md](PRESENTATION_CONTRACT.md).

Acuannya mockup Owner `AFYX Engineering Kit Installer.html`: terminal gelap yang tenang, satu aksen, dan satu pertanyaan per layar.

## Warna

| Peran | Gelap | Terang | Dipakai untuk |
|---|---|---|---|
| `canvas` | `#0B1020` | `#F7FAFE` | latar |
| `surface` | `#11192B` | `#EEF3F9` | bidang di atas latar |
| `selected` | `#1B2844` | `#E1EAF4` | baris tempat kursor |
| `line` | `#33415E` | `#B4C2D5` | garis dan pemisah |
| `text` | `#E5F2FF` | `#0B1020` | isi utama |
| `muted` | `#93A4BB` | `#4F6079` | keterangan |
| `dim` | `#6F819B` | `#7488A3` | yang belum aktif atau tidak tersedia |
| `primary` | `#22D3EE` | `#0C6E89` | langkah sekarang, kursor, aksi berikutnya |
| `secondary`, `info` | `#8B5CF6`, `#60A5FA` | `#6D28D9`, `#1D4ED8` | pembeda jenis, jarang |
| `success`, `warning`, `error` | `#34D399`, `#FBBF24`, `#FB7185` | `#047857`, `#92500A`, `#BE123C` | hasil yang sudah diketahui |

- `primary` berarti "di sini" atau "lanjut". Warna itu tidak dipakai untuk status.
- Teks memenuhi kontras 4,5:1 di setiap latar yang dipakainya. `dim` minimal 3:1 di latar utama dan tidak pernah menjadi satu-satunya pembawa informasi.
- **Pemasang interaktif** melukis latarnya sendiri dengan warna 24-bit. **Perintah baris** (Graph, Forge, lifecycle) tidak melukis latar, karena latar terminal pengguna bisa terang. Graph memakai 16 warna ANSI dengan peran yang sama.
- Terminal 16 warna: peran dipetakan ke ANSI, dan baris kursor memakai latar cyan dengan teks hitam.

## Huruf, jarak, dan tanda

- Terminal memakai huruf terminal. Viewer memakai huruf lebar tetap untuk nama kode dan judul, huruf sistem untuk kalimat.
- Judul memakai huruf kalimat, bukan kapital semua. Tidak ada kotak atau deretan `====` sebagai hiasan.
- Jarak antarbagian satu baris kosong. Tepi kiri dan kanan 4 kolom, atau 2 pada lebar 80–99.

| Arti | Tanda | ASCII |
|---|---|---|
| langkah atau pilihan sekarang | `◆` | `*` |
| belum, atau belum dipilih | `◇` | `o` |
| selesai atau dipilih | `✓` | `x` |
| gagal | `×` | `X` |
| kursor | `›` | `>` |

## Pola

- **Identitas:** baris pertama setiap perintah AFYX adalah `AFYX Engineering Kit v<versi> — <konteks>`. Komponen yang berdiri sendiri memakai namanya: `Afyx Forge Core`, `Afyx Usage Intelligence`, `Afyx Graph`.
- **Langkah:** `◆ Host ── ◇ Kit ── ◇ Review ── ◇ Install`. Bila tidak muat: `Step 1 of 4: Host`.
- **Layar pilihan:** pertanyaan, satu kalimat akibatnya, daftar di kiri, rincian pilihan yang disorot di kanan, lalu tombol yang berlaku. Aksi Enter disebut di kanan bawah.
- **Yang tidak tersedia** tetap terlihat, redup, dengan alasannya, dan tidak dapat dipilih.
- **Status** selalu berupa kata. Warna dan tanda hanya memperkuat.
- **Kegagalan** menyebut apa yang tidak terjadi, keadaan sekarang, dan langkah berikutnya. Tidak ada layar tanpa jalan keluar.

## Kendali pengguna

| Keadaan | Perilaku |
|---|---|
| `NO_COLOR`, `TERM=dumb`, keluaran dialihkan, CI | teks biasa tanpa escape; fakta yang sama |
| `--ui plain` | pilihan bernomor, ASCII, dapat dibaca pembaca layar |
| `AFYX_REDUCED_MOTION=1` | pembaruan paling sering sekali per detik |
| lebar di bawah 80 atau tinggi di bawah 24 saat berjalan | meminta ukuran terminal diperbesar; pilihan tidak hilang dan Esc tetap membatalkan |
| viewer | keyboard penuh, `prefers-color-scheme`, `prefers-reduced-motion`, terbaca pada lebar 320 px |

## Antarmuka

| Antarmuka | Sumber |
|---|---|
| Pemasang interaktif dan mode teks biasa | `scripts/afyx-midnight-circuit.mjs` |
| Keluaran lifecycle PowerShell dan pemasang cadangan tanpa Node.js | `scripts/lib/AfyxTerminal.psm1` |
| Keluaran lifecycle Bash | `install.sh`, `update.sh`, `verify.sh`, `uninstall.sh` (teks biasa) |
| Program setup Windows | `tools/afyx-windows-setup/SetupBootstrapper.cs` |
| Viewer Graph dan ekspor SVG | `afyx-graph/engine/ui/src/` |
| Perintah Graph | `afyx-graph/engine/src/ui/`, `src/runtime/terminal.ts` |
| Bantuan Forge | `afyx-forge/src/cli.js` |
| Ringkasan pemakaian | `tools/afyx-usage-intelligence/afyx-usage-intelligence.ps1` |

Pemasang cadangan memakai urutan Kit lalu Host, mengikuti urutan pemeriksaannya. Keluaran untuk mesin (`--json`, MCP, SARIF, protokol progres) tidak diatur di sini.
