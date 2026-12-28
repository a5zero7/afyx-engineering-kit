# Kontrak presentasi bersama

Aturan tampilan untuk semua permukaan yang dibaca manusia: CLI Graph, viewer Graph, installer, updater, verifier, doctor, dan uninstall. Kontrak ini menyatukan arti dan istilah; warna, tanda, dan pola layar ada di [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md). Keluaran untuk mesin (`--json`, MCP, SARIF, `AfyxInstallerProgress/v1`) tidak diatur di sini dan tidak boleh berubah karena alasan tampilan.

## Identitas

- Nama produk: **AFYX Engineering Kit**. Nama komponen: **Afyx Graph**, **Afyx Context Engine**, dan seterusnya sesuai `display_name` di `scripts/components.json`.
- Motto produk: **Quality First. Efficiency by Design.** Semboyan merek di dokumen desain v1 adalah rekaman historis dan tidak dipakai sebagai motto produk.
- Nama perintah, paket, tool MCP, skema, dan nilai marker adalah identitas teknis. Nama tampilan tidak mengubahnya.

## Arti status

| Arti | CLI Graph | Viewer | Lifecycle | Nada |
|---|---|---|---|---|
| Siap dan terverifikasi | `Index is ready`, `Index is current` | Index ready | `HEALTHY`, `READY`, `OK` | sukses |
| Sedang berjalan | nama tahap | Reading index… | event `running` | netral |
| Direncanakan | – | – | `PLANNED` | perhatian |
| Basi | `STALE` | Index is stale | `DRIFTED`, `UPDATE AVAILABLE` | perhatian |
| Parsial | `Index is partial` | Index is partial, Links incomplete | `PARTIAL`, `INCOMPLETE` | perhatian |
| Terhalang | pesan penyebab, exit 1 | Index unavailable | `BLOCKED` | galat |
| Dibatalkan | `cancelled`, exit 130 | – | `cancelled` | perhatian |
| Gagal | `failed`, exit bukan nol | Last index run failed | `FAILED`, `FAIL` | galat |
| Tidak dipilih atau tidak berlaku | – | – | `NOT_SELECTED`, `SKIPPED`, `NOT_APPLICABLE` | redup |
| Tidak diketahui | `UNKNOWN` | Index state unknown | `UNKNOWN`, `NOT PROBED` | perhatian |

1. Kata menyampaikan arti; warna dan glyph hanya memperkuat.
2. Kata selesai hanya dipakai setelah hasilnya diketahui. Tahap terakhir dari proses yang gagal tidak ditandai selesai.
3. Pratinjau memakai kata pengandaian (`would`) dan menutup dengan pernyataan bahwa tidak ada yang berubah.
4. "Terpasang", "tersedia", "diizinkan", "dipilih", dan "dijalankan" adalah lima keadaan berbeda.

## Progres

- Sebut tahap yang benar-benar berjalan. Tahap panjang tanpa hitungan tetap ditampilkan sebagai tahap tersendiri.
- Persentase hanya dari unit nyata dengan total diketahui, dan dibulatkan ke bawah. Tanpa total: jumlah sejauh ini dan waktu berjalan. Tidak ada ETA.
- Satu baris progres muat di lebar terminal. Yang dilepas lebih dulu: waktu, jumlah, lalu bilah. Tahap dan persentase bertahan.
- Maksimal 12,5 pembaruan per detik, dan hanya bila isinya berubah. Dengan gerak dikurangi: statis, maksimal sekali per detik.
- Bukan terminal, atau `TERM=dumb`: satu baris per tahap, tanpa escape.

## Galat

Sebut apa yang tidak terjadi, sebabnya, keadaan sekarang, dan satu langkah berikutnya. Kode stabil seperti `AFYX_RECEIPT_UNVERIFIED` tetap ada di awal pesan. Jangan menampilkan jejak PowerShell atau JavaScript untuk penolakan yang memang diharapkan, dan jangan menyarankan menghapus lock.

## Token

Semua permukaan memakai peran warna yang sama dari [`design-tokens.json`](design-tokens.json), dengan varian gelap dan terang. Di viewer, nama variabel CSS lama (`--ink`, `--paper`, `--accent`) tetap ada dan berisi token itu.

- Teks memenuhi kontras 4,5:1 pada setiap latar yang dipakainya. `--ink-4` hanya untuk garis dan hiasan.
- Viewer: setiap kontrol dapat dicapai dan dijalankan dengan keyboard, fokus tidak hilang saat data diperbarui, dan isi dapat dibaca pada lebar 320 px.

## Kendali pengguna

| Keperluan | Installer dan lifecycle | Graph |
|---|---|---|
| Tanpa warna | `NO_COLOR` | `NO_COLOR`, `--no-color` |
| Tanpa Unicode | `--ui plain` | `AFYX_GRAPH_ASCII=1` |
| Gerak dikurangi | `AFYX_REDUCED_MOTION=1` | `AFYX_GRAPH_REDUCED_MOTION=1`; viewer mengikuti `prefers-reduced-motion` |

Engine Graph hanya membaca variabel `AFYX_GRAPH_*`, sehingga nama variabelnya berbeda.
