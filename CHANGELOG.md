# Changelog

## [2.0.0] - Belum dipublikasikan

Rilis mayor. Perintah, nama paket, preset, dan nama tool MCP tetap, tetapi beberapa permintaan yang diterima 1.8.0 kini ditolak dan naik versi dari 1.8.0 butuh satu langkah manual. Rincian per tahap ada di entri `1.9.0-dev.*` di bawah; versi itu tidak pernah dipublikasikan.

### Perubahan yang tidak kompatibel
- **Naik versi:** `update` menolak instalasi 1.8.0 atau lebih lama. Jalankan perintah `install` yang disebut pesannya satu kali; sesudahnya `update` bekerja seperti biasa.
- **Indeks Graph:** indeks baru ada di `.afyx-graph-g2/`. Jalankan `afyx-graph sync` sekali per proyek. Indeks lama tidak diubah, dan `AFYX_GRAPH_STATE_DIR` yang berisi indeks generasi lama ditolak.
- **Exit code Graph:** `sync` yang terhalang lock proses lain kini exit 1, bukan 0 dengan "Already up to date". `init` yang gagal exit 1, dan Ctrl-C exit 130.
- **MCP:** `afyx_workflow` tanpa objek `task` ditolak dengan `-32602`.

### Yang baru
- **UI Assurance:** 27 aturan UI, aksesibilitas, dan Odoo, perbandingan wiring sebelum dan sesudah perubahan, serta pemeriksaan halaman yang dirender. Aktif hanya bila host mengizinkan `afyx-security-auditor`; matikan dengan `AFYX_UI_ASSURANCE=0`.
- **Context:** tampilan terbatas yang dapat dipulihkan untuk JSON, tabel, hasil pencarian, dan log. Diagnostik dan bukti keamanan tetap inline.
- **Graph:** progres per tahap yang jujur, keadaan indeks di akhir proses, dan viewer yang dapat dipakai dengan keyboard.
- **Pemanggil bertingkat:** `afyx_graph_callers` kini tampil secara default di MCP. Dengan `depth` (maksimum 5), jawabannya memuat pemanggil dari pemanggil per tingkat, lengkap dengan panggilan yang menghubungkannya. Tanpa `depth`, jawabannya tidak berubah.
- **Envelope ringkas** sebagai pilihan (`detail: "compact"`). Default tetap envelope lengkap.

- **Pemasang baru:** empat langkah, Host, Kit, Review, dan Install. Host yang siap sudah tercentang, tiap pilihan menampilkan rinciannya, dan plan yang terhalang menyebut alasannya serta dapat diperiksa ulang. Persetujuan, fingerprint, dan mode skrip tidak berubah.
- **Satu tampilan** untuk pemasang, viewer Graph, keluaran PowerShell, program setup Windows, bantuan Forge, dan ringkasan pemakaian. Spesifikasinya di `docs/UX/DESIGN_SYSTEM.md`.
- **Baris panggilan:** daftar pemanggil di `afyx_graph_explore` dan `afyx_graph_callers` menyebut baris setiap panggilan, misalnya `calls at 14, 22`.

### Yang berubah
- **Efficient Coding 1.3.0** hanya dimuat bila diminta: `/afyx-efficient-coding` di Claude Code, `$afyx-efficient-coding` di Codex. Teksnya tidak lagi ikut di setiap permintaan. Antigravity belum punya pengaturan ini.
- Teks tetap yang ditambahkan AFYX ke tiap permintaan Claude Code turun dari 4.193 menjadi 3.326 byte: kebijakan global, instruksi server Graph, dan deskripsi skill Context dan Forge dipersingkat.
- Forge punya kategori `UNCLASSIFIED` untuk tugas yang tidak dikenalinya.

### Perbaikan
- **Codex:** `$afyx-efficient-coding` dan nama skill AFYX lain kini benar-benar memuat skill. Sebelumnya pemasang menaruh skill di dua folder, dan Codex tidak memuat apa pun bila satu nama ada dua. Skill kini hanya ada di `~/.agents/skills`; salinan lama di `~/.codex/skills` yang tidak diubah dipindahkan ke cadangan saat `install` atau `update`.
- **Codex bersama Antigravity di satu proyek:** keduanya kini memakai satu salinan skill di `~/.agents/skills`, folder yang dibaca kedua host. Sebelumnya folder proyek juga mendapat salinan, sehingga `$nama-skill` di Codex tidak memuat apa pun. Antigravity tanpa Codex tetap memakai `<proyek>/.agents/skills`.
- **Mencopot satu host** tidak lagi menghapus skill yang masih dipakai host lain. Salinan bersama dihapus bersama host terakhir, dan pencopot menyebut siapa yang masih memakainya. Di Linux dan macOS, mencopot Claude Code atau Antigravity dulu juga menghapus skill Codex.
- Di Linux dan macOS, memasang untuk Claude Code saja tidak lagi menaruh salinan kedua di `~/.agents/skills`.
- Di Linux dan macOS, `install --provider claude-desktop` tidak lagi berhenti dengan `unbound variable`.
- `verify` memperingatkan bila Codex menemukan salinan kedua dari sebuah skill.
- Bila satu komponen gagal di tengah pemasangan, pemasang kini menyebut komponen yang sudah terpasang dan cara melanjutkannya: jalankan perintah yang sama lagi.
- Paket lama tidak lagi diam-diam menurunkan versi. Tanpa `--allow-downgrade`, runtime dan salinan skill di folder host yang lebih baru kini juga dipertahankan, dan pemasang menyebutkannya. Untuk kembali penuh ke rilis lama, jalankan `update --allow-downgrade` dari paket rilis itu.
- Berkas versi lama yang sedang dipakai program lain tidak lagi membatalkan pemasangan skill atau Context yang sudah lulus pemeriksaan (Windows).
- `--component <id>=repair` untuk komponen yang sehat kini diterima juga di Linux dan macOS.
- Forge membaca ekstensi berkas utuh. Sebelumnya `.json` dibaca `.js`, dan `.tsx` dibaca `.ts`.
- Forge tidak lagi menyebut setiap tugas yang tidak dikenal sebagai cacat, dan tidak menyarankan perubahan kode pada tugas hanya-baca.
- Peta arsitektur di viewer Graph kembali tampil untuk proyek dengan sedikit modul. Sebelumnya kanvasnya kosong karena gambar diskalakan dua kali.
- Enter yang tertekan saat plan disiapkan tidak lagi dapat menyetujui plan yang belum terlihat.
- Progres komponen Usage Intelligence tampil benar saat pemasangan di Windows. Sebelumnya barisnya tetap "waiting" walau sudah terpasang.
- Pemasang Graph di Windows menghapus folder unduhannya di semua keadaan. Sebelumnya folder `afyx-graph-download-*` tertinggal di folder sementara.
- **Pemasangan lewat folder bertautan:** 28 program AFYX, termasuk inti pemasang, pencopot, dan pemeriksa arsip Graph, berhenti tanpa melakukan apa pun dan melapor berhasil (exit 0) bila dijalankan lewat symlink atau junction, misalnya folder rumah yang ditautkan atau `/var` di macOS. Di Linux, pemasangan lalu melewati pendaftaran MCP dan host bridge, dan arsip Graph terpasang tanpa diperiksa, juga dengan `--require-attestation`. Kini semuanya berjalan seperti biasa.
- Di Windows PowerShell 5.1, `recommended` dan `full` dengan Codex kini ditolak sebelum ada yang diubah, karena pelacak pemakaian di dalamnya butuh PowerShell 7. Sebelumnya pemasangan gagal di langkah terakhir: komponen lain sudah terpasang, tanda terimanya tidak ada, dan `update` menolak.
- `scripts/afyx-doctor.ps1` kini berjalan sampai selesai di Windows PowerShell 5.1 tanpa `-SkillsRoot`, dan sisa transaksi skill di folder bawaan ikut diperiksa. Sebelumnya doctor berhenti di tengah.
- `AFYX_USAGE_OPT_IN=0` kini juga membungkam hook pemakaian di Codex. Sebelumnya sakelar itu hanya menghentikan `afyx-context usage`.
- Di macOS, browser yang dibuka AFYX segera sesudah browser lain ditutup tidak lagi mati saat mulai (`BROWSER_PROCESS_EXITED`). Chrome menyalin aplikasinya sendiri setiap kali mulai dan menghapus salinan itu sesaat sesudah ditutup; browser berikutnya bisa diarahkan ke salinan yang sedang dihapus. AFYX kini mematikan salinan itu untuk browser miliknya sendiri.
- Server Graph bersama tidak lagi bisa menyingkat jawaban yang tidak dapat dipulihkan. Dengan Context terpasang, jawaban panjang yang berulang diganti rujukan, tetapi `afyx_graph_ace_recover` tidak ada di daftar tool server bersama. Kini jawaban hanya disingkat di sesi yang menawarkan tool itu.
- Dokumentasi pengguna diperiksa dengan menjalankan perintahnya, dan petunjuk yang tidak sesuai dibetulkan. Antara lain: syarat PowerShell 7, melepas satu komponen tanpa melepas skill, `update` sesudah aksi satu komponen, dan cara membangun arsip Graph.
- Petunjuk skill Forge, Context, dan Engineering Expert kini dapat dijalankan setelah instalasi biasa. Sebelumnya `afyx-forge` ditulis seolah ada di `PATH`, auditor keamanan ditunjuk ke folder source AFYX, dan bentuk JSON untuk `afyx-context reduce` tidak disebut sehingga percobaan pertama ditolak.
- Contoh di skill Context kini memakai `projection`: daftar JSON datar, tabel CSV, TSV, dan Markdown, hasil pencarian dengan jalur relatif, dan baris log yang diawali waktu atau tingkat tetap menampilkan sebagian isinya. Sebelumnya agen yang mengikuti skill hanya menerima rujukan tanpa isi. Bentuk lain tetap menjadi rujukan saja, dan skill kini menyebutnya.
- Petunjuk PowerShell untuk Context dan Forge kini dapat ditempel apa adanya, dan dokumentasi tidak lagi menyebut installer selalu membiarkan `PATH`: di Windows, launcher Graph ditambahkan.
- Berkas yang ditulis Windows PowerShell 5.1 kini terbaca. `afyx-context reduce` dan `--task-file` di Host Bridge menerima JSON UTF-8 dengan BOM, dan `afyx-forge plan --task-file` juga membaca UTF-16 dari `>`. Sebelumnya dua yang pertama ditolak, dan Forge membuat rencana yang mengabaikan isi tugasnya.
- `afyx-context reduce` menolak masukan yang bukan UTF-8. Sebelumnya byte yang tidak sah diganti diam-diam, sehingga isi yang dipulihkan berbeda dari aslinya.
- `afyx-forge doctor` mengenali skill dengan nama yang dipakai installer, juga di folder Claude Code. Sebelumnya skill yang terpasang dilaporkan `NOT_FOUND`.
- `afyx-graph index` yang dijalankan saat `index` lain sedang membangun ulang proyek yang sama kini selalu menyebut proses itu. Sebelumnya, selama beberapa milidetik ketika berkas database sedang diganti, perintah kedua bisa menyatakan proyek belum disiapkan atau membangun ulang indeks proyek induk.
- Envelope ringkas `afyx_workflow` tidak lagi mengirim balik teks panjang dari `payload` pemanggil; yang tampil hanya panjangnya. Untuk satu log 45 KB lewat Context, jawabannya turun dari 53 KB menjadi 7,4 KB dengan hasil yang sama. Envelope lengkap tidak berubah.
- `afyx_workflow` kini menerima teks untuk Context di `task.payload.taskText`, kolom teks yang ditawarkan skemanya. Sebelumnya permintaan itu selalu gagal dengan `GRAPH_EVIDENCE_NOT_AVAILABLE`. `taskType` boleh ditulis `large-context`, `context`, atau `context-optimization`; dua nama terakhir sebelumnya dijawab `READY` tanpa hasil.
- Graph kini mengikuti nama Python yang diteruskan paket lewat `__init__.py`, untuk `from paket import nama` maupun `paket.nama()`. Sebelumnya panggilan itu tidak tercatat atau tertaut ke fungsi lain yang kebetulan bernama sama. `from x import *` tidak diikuti.
- Graph kini mencatat panggilan TypeScript/JavaScript di dalam template literal dan panggilan TypeScript dengan argumen tipe, misalnya `buat<T>(x)`. `export * as ns` kini dibaca sebagai satu nama `ns`, sehingga `ns.fungsi()` tertaut ke modul yang benar.
- Daftar pemanggil Graph kini menyebut panggilan di tingkat modul, di luar fungsi, sebagai catatan `berkas:baris`. Sebelumnya fungsi yang hanya dipanggil dari sana dilaporkan tidak punya pemanggil.
- Versi ekstraksi Graph naik menjadi 40. Indeks lama tetap terbaca tetapi ditandai usang; jalankan `afyx-graph index` untuk mendapat perbaikan di atas.
- Instruksi server MCP Graph kini diawali kalimat yang menyebut kapan Graph berguna, dan `afyx_workflow` mengirim instruksi satu baris. Codex 0.177.3 hanya menampilkan baris pertama (maksimum 250 karakter) sebelum model mencari tool; sebelumnya yang tampil hanya judul, dan `afyx_workflow` tampil tanpa keterangan.
- Server MCP Graph mengirim lebih sedikit teks tetap. `peerProjectPaths` dan `autoDiscoverPeers` hanya tampil di daftar tool bila host mengatur `AFYX_GRAPH_PEER_ROOTS` atau `AFYX_GRAPH_PEER_DISCOVERY_ROOT`; tanpa itu permintaan peer tetap ditolak seperti sebelumnya. Instruksi untuk folder tanpa indeks tidak lagi mengulang kalimat, dan `projectPath` yang wajib tidak lagi disebut punya nilai bawaan.
- Server MCP Graph kini membuka indeks, watcher, watchdog, dan daemon bersama pada panggilan tool pertama, bukan saat sesi dimulai. Sesi yang tidak memakai Graph turun dari sekitar 210 MiB menjadi 100 MiB (358 menjadi 100 MiB dengan daemon). Panggilan pertama menunggu pemeriksaan kesegaran: pada 1.692 berkas di satu mesin Windows sekitar 0,2 detik tanpa daemon dan 0,35 detik dengan daemon, juga bila ada perubahan yang belum di-commit. Bila sinkronisasi belum selesai dalam 30 detik, jawabannya menyatakan indeks belum siap; sebelumnya setelah 3 detik Graph menjawab dari indeks lama. Bila sinkronisasi gagal, misalnya karena indeks dikunci proses lain, jawabannya memuat peringatan dan panggilan berikutnya mencoba lagi; sebelumnya kegagalan itu tidak terlihat. `AFYX_GRAPH_CATCHUP_GATE_TIMEOUT_MS` tetap berlaku seperti semula. Selama belum ada panggilan, indeks tidak diperbarui di latar belakang.
- `afyx_graph_explore` kini menjawab pertanyaan yang hanya menanyakan pemanggil atau dampak satu simbol, misalnya "who calls X", "X callers depth 3", atau "siapa yang memanggil X", dengan daftar pemanggil yang sama seperti `afyx_graph_callers`. Sebelumnya jawabannya berupa potongan source berperingkat: pada 14 fungsi di 1.656 berkas rata-rata 25 KB dan hanya memuat 53% pemanggil langsung; kini 3 KB dan 100%. Claude Code sering hanya menampilkan `explore` sebelum model mencari tool lain.
  - Pertanyaan yang juga meminta hal lain, misalnya "callers of X that pass null", mendapat daftar lengkap itu lalu source, dalam batas ukuran yang sama.
  - Nama berupa kata biasa, misalnya `open`, dikenali bila tidak ada kata lain yang mungkin menjadi namanya. Bila kata itu bisa juga berarti topiknya ("what depends on logging"), jawabannya memuat daftar dan source.
  - Berkas boleh ditulis sebagai `X in PATH`, `X (PATH)`, `PATH:X`, atau `PATH::X`. Sebelumnya berkas di dalam kurung diabaikan, juga pada pertanyaan `explore` lain.
  - "transitively", "directly or indirectly", dan sejenisnya mengikuti lima tingkat. Bila masih ada pemanggil di tingkat berikutnya, jawabannya menyebutkannya, juga pada `afyx_graph_callers`.
  - Nama simbol saja dan pertanyaan lain tidak berubah.
- Graph tidak lagi melewatkan folder yang namanya sama dengan folder yang diabaikan git. Sebelumnya, bila git mengabaikan `logs/` di akar proyek, `src/logs/` yang tidak diabaikan ikut hilang dari indeks dan dari pemantauan berkas.
- `.gitignore` di folder yang baru dibuat kini langsung berlaku untuk berkas di dalamnya. Sebelumnya berkas yang diabaikan di sana terindeks sampai sinkronisasi penuh berikutnya.
- Kunci tulis Graph dilepas pada setiap jalan keluar `index` dan `sync`. Sebelumnya kegagalan saat menyiapkan atau mengosongkan WAL meninggalkan kunci di proses yang sama.
- Server MCP Graph tetap menjawab ketika git lambat. Sebelumnya server diam selama git dipanggil: dengan git yang butuh 1,5 detik untuk mulai, server tidak menjawab sampai 22 detik dan panggilan pertama selesai setelah 27 detik; kini 0,1 dan 2 detik.
- Runner benchmark historis `evals/harness/run.py` tidak lagi dapat memulai sesi model. `--preflight-only` dan pemeriksaan deterministiknya tetap berjalan.
- Deskripsi `afyx_graph_explore` kini menyebut daftar pemanggil yang memang sudah dijawabnya. Sebelumnya teks itu menyatakan semua jawabannya "not exhaustive", termasuk daftar pemanggil satu simbol.
- Watcher Graph tidak lagi kehilangan perubahan yang terjadi saat sinkronisasi sedang berjalan. Sebelumnya folder yang dihapus, aturan ignore yang berubah, event yang meluap (misalnya saat `git checkout` besar), atau berkas yang berubah pada milidetik yang sama dengan awal sinkronisasi dapat terlewat, dan sinkronisasi penuh yang terhalang lock tidak diulang. Indeks lalu tetap basi tanpa peringatan sampai ada perubahan lain. Pengulangannya dibatasi seperti kegagalan sinkronisasi lain.
- `afyx-graph init` tidak lagi macet bila proses lain membuka indeks yang sama, misalnya `status`, `sync`, hook git, atau server MCP. Sebelumnya `init` memakai mode jurnal SQLite yang berbeda dari proses lain, sehingga CPU penuh terpakai tanpa hasil sampai watchdog menghentikannya setelah sekitar 60 detik. Isi indeks tidak berubah. `AFYX_GRAPH_NO_FAST_INIT` tidak lagi berpengaruh.
- Sinkronisasi Graph kini mencatat waktu ubah baru untuk berkas yang isinya sama. Sebelumnya proyek yang disalin atau di-checkout ulang dibaca dan di-hash seluruhnya pada setiap sinkronisasi, termasuk panggilan pertama tiap sesi, dan `afyx-graph sync` tidak memperbaikinya. Kini itu terjadi satu kali saja.
- Sinkronisasi Graph kini menemukan berkas yang isinya berganti tetapi ukuran dan waktu ubahnya sama, misalnya berkas dari arsip yang semua waktunya disamakan. Sebelumnya `sync` menyatakan indeks sudah terbaru dan jawabannya memakai isi lama sampai `afyx-graph index`. `afyx-graph status` kini juga melaporkan suntingan seperti itu sebagai pending, sehingga `afyx_workflow` tidak memakai indeks yang tertinggal; pada 1.678 berkas ini menambah sekitar 36 ms.
- `afyx_workflow` kini mencari skill Claude Code di `CLAUDE_CONFIG_DIR` bila variabel itu diatur, sama seperti installer. Sebelumnya status skill dibaca dari `~/.claude`.
- Server MCP Graph tanpa daemon kini menjawab `tools/list` sebelum membuka indeks, sama seperti jalur daemon. Pada indeks 1.600 berkas, jawaban untuk klien yang mengirim root turun dari sekitar 2,2 detik menjadi 0,1 detik. Codex hanya menunggu 1 detik; di mesin yang sangat sibuk Graph masih bisa terlambat (lihat `docs/COMPONENTS.md`).
- `afyx_graph_callers` kini menampilkan sampai 100 pemanggil secara default, sebelumnya 20. Judulnya memuat jumlah seluruhnya, dan catatan jumlah yang tampil tetap ada ketika jawaban mencapai batas ukuran.
- Auditor keamanan (`SEC-SQL-01`) kini juga mengenali SQL yang disusun lewat `%`, `.format()`, dan literal multibaris, dan tidak lagi menandai kalimat biasa seperti "Please select an option". SQL yang terpotong nilai sebelum klausanya, misalnya `"SELECT " + kolom + " FROM t"`, tetap terdeteksi.
- Peluncuran browser Browser DevTools yang gagal kini membawa `launchDiagnostics`: klasifikasi (`EXECUTABLE_UNAVAILABLE`, `EXITED_DURING_STARTUP`, `STARTUP_TIMEOUT`, dan lainnya), waktu sampai jawaban CDP pertama, kode keluar, dan potongan stderr Chromium tanpa path lokal atau kredensial. Sesi yang berhasil mencatat linimasa yang sama di `session.launchDiagnostics`. Ambang 25 detik dan pesan error tidak berubah.
- Console dan kegagalan RPC Browser DevTools kini menyamarkan kredensial `Bearer`/`Basic` tanpa angka, termasuk bentuk `Authorization: Bearer <nilai>`. Sebelumnya nilai itu lolos karena kebijakan bersama menulis ulang skemanya lebih dulu.
- `uninstall.sh` memakai Node yang sama (`node` atau `node.exe`) untuk seluruh pelepasan provider dan workflow, termasuk ringkasan provider yang terhalang dan pelepasan host bridge.
- Locator teks dan label Browser DevTools tidak lagi menyalin seluruh daftar elemen saudara dari Chromium ke Node untuk setiap kecocokan. Di halaman uji dengan 25.000 baris, data per locate turun dari sekitar 3,8 MB menjadi di bawah 7 KB, dan dua locate turun dari sekitar 545 ms menjadi 104 ms (median lokal Windows).
- Installer dan uninstaller POSIX memakai scope `afyx_workflow` yang sama dengan Windows. Claude Code mendukung workspace dan global. Codex, Antigravity dan Claude Desktop didaftarkan atau dilepas pada scope global.
- Graph tidak lagi menautkan panggilan JavaScript/TypeScript ke method proyek hanya karena namanya mirip: global runtime (`Date.now()`), impor paket (`fs.existsSync()`), dan koleksi bawaan yang dideklarasikan di tingkat modul atau fungsi luar (`const tableCache = new WeakMap()`). Tipe proyek yang dideklarasikan di sana kini justru tertaut. Terhadap pemeriksa tipe TypeScript pada kode engine Graph, presisi edge method naik dari 71,7% ke 94,8% dan recall dari 73,0% ke 73,7%. Receiver tanpa tipe tetap memakai heuristik nama.
- Perubahan ekstraksi Graph sebelum versi 40: versi `35` menambah panggilan di ekspresi f-string Python. Versi `38` menautkan `self.m()` ke method kelas itu sendiri, bukan ke method bernama sama di kelas bersarang. Pada sympy, 66 relasi ke kelas yang salah di parser ANTLR menjadi 0, dan hasil di networkx, huggingface_hub, dan litellm tidak berubah. Versi `39` menghapus edge JavaScript/TypeScript palsu di atas.
- Kebijakan rahasia bersama Context dan Graph kini menyamarkan kredensial `Bearer`/`Basic` tanpa angka di header atau penetapan `Authorization` dan `Proxy-Authorization`. Nilai `Basic` di luar header disamarkan bila isinya base64 dari `user:password`. Prosa seperti "Basic implementation" atau "Bearer token scheme" tetap utuh.
- Graph tidak lagi menyebut indeks FRESH bila repositori melacak gitlink submodule, atau bila `info/exclude` atau `config` embedded repository berubah saat tidak ada watcher. Status menjadi UNKNOWN dan sync memindai ulang seluruh proyek. `afyx-doctor` mengikuti aturan yang sama. Indeks yang dibuat sebelum perubahan ini dilaporkan UNKNOWN sampai `afyx-graph sync` berikutnya.
- `afyx-graph status` kini membaca semua jawaban git sekali dan bersamaan, lalu memakainya untuk kesegaran dan perubahan tertunda. Pada 1.692 berkas di satu mesin Windows, waktunya turun dari 802 ms menjadi 268 ms, dan dari 1.321 ms menjadi 299 ms bila ada perubahan (AFYX-425, target 600 ms). Verdict freshness tidak berubah.
- `freshness.json` kini mencatat generasi penulisnya (`writer_generation`). Catatan tanpa field itu, yang ditulis build Graph 2.0.0 sebelum perubahan ini, dilaporkan UNKNOWN oleh Graph dan kedua doctor sampai `afyx-graph sync` berikutnya; nilai yang bukan string dilaporkan INVALID. Field ini menandai generasi kompatibilitas (`g2`), bukan versi runtime: runtime lama tetap dapat menulis ulang catatan, tetapi hasilnya tidak lagi dianggap FRESH.
- `afyx-graph index` menarik catatan freshness sebelum menulis ulang database. Index yang terhenti di tengah, misalnya dimatikan, kini UNKNOWN, bukan FRESH dari catatan index sebelumnya.
- `afyx-graph sync` dan watcher kini juga menarik catatan freshness sebelum mengubah isi indeks. Sebelumnya, bila sinkronisasi berhenti di tengah atau program lain sedang membuka `freshness.json`, catatan lama tetap ada dan indeks dapat disebut FRESH padahal isinya bukan kode saat ini.
- Versi Node terendah untuk Graph naik dari 22.5.0 menjadi 22.13.0 (23.4.0 untuk seri 23). Di versi yang lebih lama `node:sqlite` masih di balik flag, sehingga Graph terpasang tetapi tidak dapat membuka indeks. Installer kini menolak versi itu sebelum mengubah apa pun, dan `verify` melaporkannya sebagai kegagalan. Context, Forge, dan CLI npm tetap berjalan di 22.5.0.
- Di Node 22.13, 22.14, dan 23.4 sampai 23.10, Graph kini menutup databasenya. Sebelumnya koneksi tetap terbuka sampai proses selesai.
- `install.sh` dan `uninstall.sh` tidak lagi macet tanpa akhir bila Git Bash dijalankan dari program Windows. Jalur resmi di Windows tetap PowerShell.
- Di Windows, pemasangan Graph ke konfigurasi agen kini menunggu sampai 1,3 detik bila program lain sedang membuka berkas itu. Sebelumnya pemasangan langsung gagal dengan `EPERM`.
- Di Windows, pemasangan host bridge dan skill tidak lagi sesekali gagal dengan `EPERM`. Windows menolak memindahkan folder selama program lain, misalnya pemindai virus, masih membuka salah satu berkas barunya; di satu mesin yang sibuk ini menggagalkan 13 dari 960 pemasangan host bridge. Kini pemasangan menunggu sampai 1,3 detik, dan bila tetap gagal, host bridge sebelumnya selalu dikembalikan.
- Di Windows, pembaruan Graph yang ditolak dengan `GRAPH_RESTART_REQUIRED` kini selalu menyebut sebabnya: proses Graph lama masih berjalan, atau daftar proses tidak terbaca. Sebelumnya, dengan PowerShell 7, yang tampil hanya kodenya.
- `afyx-graph sync --quiet` yang ditolak karena proses lain sedang menulis kini exit 1, sama seperti tanpa `--quiet`. Sebelumnya mode ini exit 0 tanpa melakukan sync.
- `afyx-doctor.sh` membaca `freshness.json` sebagai JSON lewat Node, sehingga indentasi, urutan key, dan JSON satu baris tidak lagi memengaruhi verdict. Tanpa Node, doctor melaporkan UNKNOWN; JSON yang rusak dilaporkan INVALID.
- Unduhan Browser DevTools yang ditolak karena ukuran atau dibatalkan kini selalu melaporkan sebabnya (`BROWSER_DOWNLOAD_SIZE_DENIED` dan lainnya). Sebelumnya, di Linux, pembersihan berkas parsial yang masih ditulis Chromium dapat gagal dengan `ENOTEMPTY` dan menggantikan pesan itu.
- Verifikasi integritas runtime Context, Forge, dan komponen di Bash kini hanya menolak segmen `..` yang utuh. Nama direktori yang berakhiran `..` tidak lagi membuat runtime dianggap rusak, dan path yang berakhir dengan segmen `..` kini ditolak.
- Stderr peluncuran browser kini juga menyamarkan path lokal dengan huruf besar atau kecil yang berbeda dan garis miring campuran di Windows, serta path dalam bentuk yang di-resolve sistem berkas (nama pendek 8.3 Windows, `/private/var` di macOS).
- Installer Graph, Context, dan Forge di WSL kini hanya membaca ref `refs/...` dari `HEAD`. Ref yang memuat `..` diabaikan.
- Graph tidak lagi menautkan panggilan Python ke fungsi bernama sama yang bukan targetnya: method pada literal atau subscript (`"\n".join()`, `data["k"].get()`), panggilan modul eksternal (`random.seed()`), nama yang dibayangi parameter atau variabel lokal, dan method pada objek yang kelasnya tidak dikenal. Perubahan ini masuk di extraction version `37`; indeks lama menyimpan edge salah itu sampai dibangun ulang, dan `sync` saja tidak memperbaikinya.
- **Graph pada kode Python kini lengkap.** Fungsi `async def`, fungsi dengan parameter beberapa baris, dan semua fungsi sesudah docstring yang memuat URL atau tanda kutip sebelumnya hilang atau tercatat di bawah simbol lain. Impor berkurung beberapa baris dapat tersambung ke fungsi bernama sama di modul lain, dan `paket.modul.fungsi()` tidak tersambung. Terhadap pembanding independen berbasis `ast`, edge panggilan yang ditemukan naik dari 13,5% ke 97,7% (litellm), 28,6% ke 98,7% (huggingface_hub), dan 84,6% ke 96,4% (networkx). Indeks yang dibuat versi pengembangan sebelumnya perlu dibangun ulang dengan `afyx-graph index --force`; `status` akan menyarankannya.
- Panggilan `self.method()` pada Python kini menuju method di kelasnya sendiri. Sebelumnya, bila kelas lain atau fungsi yang diimpor memakai nama yang sama, relasinya dapat menuju simbol yang salah. Panggilan tanpa `self.` juga hampir tidak pernah lagi ditautkan ke method di berkas lain; sisanya berasal dari aturan khusus framework.
- `callers` dan `impact` dengan kedalaman lebih dari satu tidak lagi kehilangan simbol yang lebih dulu dicapai lewat jalur yang lebih panjang. Ini berlaku untuk semua bahasa; hasil untuk simbol yang banyak dipakai dapat lebih panjang dari sebelumnya.
- `AFYX_GRAPH_OPT_IN=0` kini juga mematikan server MCP Graph: tanpa tool, tanpa instruksi, tanpa membuka indeks, dan tanpa daemon. Sebelumnya saklar ini hanya berlaku lewat `afyx_workflow`, sehingga server tetap menawarkan tool-nya.
- `uninstall --remove-provider-configuration` tanpa `--component` kini ikut menghapus skill `afyx-context` dan `afyx-forge` dari host itu. Sebelumnya keduanya tertinggal dan tetap dimuat di setiap sesi. Runtime tidak dihapus.
- Panduan memakai AFYX hanya di proyek yang membutuhkannya, serta cara kembali ke instalasi global, ada di `docs/INSTALLATION.md`.
- Saran Forge pada permintaan dampak lintas repositori tidak lagi hilang tanpa pesan.
- Hasil `callers` dan `impact` dari Graph dikirim tanpa indentasi lewat `afyx_workflow`: 69 KB menjadi 45 KB untuk simbol dengan 41 pemanggil, dengan isi yang sama. Sebelumnya Claude Code memindahkan hasil sebesar itu ke berkas, sehingga model hanya melihat cuplikannya.
- Graph kini dapat dipakai lewat `afyx_workflow` saat ada perubahan yang belum di-commit, selama isinya sudah terindeks. Sebelumnya pohon kerja yang kotor selalu menolak Graph. Bila indeks tertinggal, hasilnya menyebut perintah `afyx-graph sync`. `affected --explain` memakai aturan yang sama.
- Mode `compact` memberi hasil `callers` dan `impact` per berkas tanpa pengulangan dan ID, serta sampai 200 pemanggil, bukan 20. Untuk simbol dengan 40 pemanggil: `impact` 44,9 KB menjadi 12,2 KB, `callers` 14,8 KB menjadi 8,7 KB. Relasi tetap memuat asal, keraguan, dan metadata lain; bukti hasil menyebut apa yang dihilangkan dan bahwa JSON lengkapnya tidak disimpan. Mode `full` tidak berubah.
- Instruksi dan deskripsi tool MCP menyebut kapan tool berguna dan kapan tidak, dan 18% lebih pendek bersama deskripsi skill. Forge hanya ditawarkan bila host mengizinkannya.
- Instalasi global untuk Claude Code yang belum pernah dijalankan kini berhasil. Sebelumnya catatan awal yang ditulis Claude Code sendiri dianggap perubahan asing, sehingga instalasi dibatalkan. Nilai yang sudah ada dan server MCP lain tetap wajib tidak berubah.
- Profil sementara browser kini benar-benar terhapus setelah browser berhenti mendadak di Linux (AFYX-428). Sebelumnya folder itu kadang tertinggal meski dilaporkan sudah dihapus. Sebabnya: bila proses lain sedang menghapus berkas yang sama, penghapusan folder oleh Node berhenti tanpa pesan. Profil yang ditulis ulang proses pembantu Chromium juga ikut terhapus.
- Catatan workflow `trace` benar-benar ditulis, dan `uninstall --all` menghapus receipt instalasi.
- Payload `AfyxSetup.exe` menyertakan metadata versinya.
- Paket npm yang dibuat di Windows kini menyimpan izin eksekusi skrip yang sama dengan paket dari Linux. Sebelumnya 12 skrip kehilangan izin itu.

### Versi komponen
Graph `2.1.0` (Technical Alpha), Context Engine `2.1.0`, Forge Core `1.0.0`, UI Architect `1.1.0`, Engineering Expert `1.0.0`, Odoo Engineering `1.3.0`, Efficient Coding `1.2.2`, Usage Intelligence `1.0.0`.

### Batasan yang diketahui
- Akurasi UI Assurance pada kode React nyata belum diukur: label independen belum tersedia.
- Envelope `full` dan envelope dengan temuan UI melampaui target ukuran 2.500 dan 5.500 byte. Owner menerima pengecualian ini.
- `afyx_workflow` tidak memperbarui indeks Graph yang tertinggal secara otomatis. Jalankan `afyx-graph sync`; server MCP Graph yang aktif biasanya memperbaruinya sendiri.
- Pada perbandingan langsung dengan delapan tugas kecil, agen tanpa AFYX sama tepatnya dan 8% lebih murah daripada kandidat saat itu. Pada penyaringan kecil sesudahnya di empat proyek nyata, hasil kedua sisi sama dan agen tidak pernah memakai tool AFYX. Manfaat dengan model belum terbukti. Rincian: `docs/PRODUCT_EVIDENCE.md`.
- macOS diuji di CI, belum oleh pengguna eksternal.
- Panggilan Graph pertama per sesi menunggu pemeriksaan kesegaran: sekitar 0,2 sampai 0,35 detik pada 1.692 berkas di satu mesin Windows. Prosesor yang sedang diperlambat membuatnya lebih lama.
- Codex hanya menunggu 1 detik untuk server MCP. Pada mesin uji (12 prosesor logis, Codex 0.177.3), semua sesi mendapat kedua server AFYX bila paling banyak delapan sesi dimulai bersamaan, atau enam bila separuh prosesor sibuk. Di atas itu sebagian sesi berjalan tanpa tool AFYX, kecuali `mcp_optional_startup_grace_ms` di `config.toml` Codex dinaikkan (lihat `docs/COMPONENTS.md`).
- Payload `impact` lewat `afyx_workflow` pada pengukuran AEO-04 (AFYX-426) adalah 46.975 byte, melampaui target 45.000 byte. Owner menerima pengecualian ini. Pemanggil MCP yang butuh hasil lebih kecil sebaiknya meminta `detail: "compact"`.
- Isi submodule tidak diindeks. Repositori dengan gitlink submodule selalu berstatus UNKNOWN. Dukungan submodule direncanakan untuk v2.1.0.
- Pada sympy, 40 dari 4.759 panggilan `self.method()` ke method kelasnya sendiri belum tertaut. 35 di antaranya memanggil method bernama `new` atau `switch`, yang dilewati ekstraktor sebagai kata kunci bahasa lain; percobaan memperbaikinya menambah edge palsu `.delete()` lintas berkas di litellm, sehingga ditunda ke v2.1.0. Empat memanggil nilai sebuah `@property`, dan satu bernama `list` seperti builtin Python.
- Di dalam ekspresi f-string, panggilan pada konstruktor lokal dengan argumen (`f"{Order(v).save()}"`) belum ditautkan; bentuk tanpa argumen dan bentuk di luar f-string sudah tertaut. Direncanakan untuk v2.1.0.

## [1.9.0-dev.7] - Belum dipublikasikan

- Graph naik dari `2.0.0` ke `2.1.0` (MINOR; API, skema, dan tool MCP tetap):
  - Progres CLI menyebut tahap yang sebenarnya, termasuk penyelesaian akhir. Persentase hanya muncul bila totalnya diketahui dan dibulatkan ke bawah. Tahap yang belum selesai ditandai gagal atau dibatalkan, dan baris progres muat di terminal sempit.
  - Baris penutup menyatakan keadaan indeks. Durasi mencakup seluruh proses, bukan hanya ekstraksi.
  - **Perubahan exit code:** `sync` yang tidak berjalan karena proses lain memegang lock kini gagal dengan exit 1. Sebelumnya ia melaporkan "Already up to date". `init` yang hasilnya gagal juga exit 1, dan Ctrl-C exit 130.
  - Viewer membedakan siap, basi, parsial, gagal, belum selesai, dan tidak terbaca; kegagalan baca dapat dicoba ulang. Fokus tidak hilang saat data diperbarui, graf dapat digerakkan dengan keyboard, hasil pencarian menutup saat fokus berpindah, kontras teks memenuhi 4,5:1, dan tata letak muat di layar sempit.
  - Panduan untuk agen kini mengenali `.afyx-graph-g2/`. Sebelumnya agen diminta melewati Graph bila `.afyx-graph/` tidak ada, padahal Graph 2 menulis ke lokasi baru.
- `uninstall --dry-run` tidak lagi melaporkan Usage Tracking sebagai terhapus, dan menyebut berapa skill yang akan dihapus.
- `update` tanpa instalasi menjelaskan sebab dan langkah berikutnya, tanpa jejak PowerShell. `doctor` yang gagal menyebut langkah berikutnya. `clean` menyebut alasan. `trace` tercantum di `--help` dan menampilkan isi catatannya.
- Catatan workflow dengan `AFYX_TRACE_ENABLED=1` kini benar-benar ditulis. Sebelumnya sebuah impor yang hilang membuatnya gagal tanpa pesan, sehingga `trace` hanya memuat catatan Context.
- Pemeriksaan proses sebelum Graph diganti menunggu hingga 30 detik dan menyebut alasan penolakan. Semua keraguan tetap menolak penggantian.
- Pemeriksaan proses turunan pada eksekusi native di Windows tidak lagi memuat modul PowerShell, sehingga selesai lebih cepat. Aturan kepemilikan dan batas 3 detik tetap.
- Permintaan dampak lintas repositori yang meminta saran Forge kini benar-benar menjadwalkan Forge bila terpasang dan diizinkan. Sebelumnya Context yang hanya menunggu hasil Graph menghabiskan slot, sehingga Forge hilang tanpa pesan. Bila slot habis karena alasan lain, hasilnya memuat diagnostik `SUPPORTING_LIMIT_REACHED`.
- `update` pada instalasi 1.8.0 atau lebih lama kini menyebut sebab penolakan dan memberi satu perintah `install` yang siap dijalankan. Sebelumnya pesannya menyalahkan root dan workspace.
- `uninstall --all` kini menghapus receipt instalasi, sehingga `update` sesudahnya tidak memasang ulang dari pilihan lama. `--purge-backups` kini juga menghapus cadangan terverifikasi dari skill pendamping Context dan Forge, dan sarannya tidak lagi muncul setelah purge dijalankan.
- `inspectUi` tidak lagi menandai kontrol yang ter-scroll keluar dari kontainernya sebagai tertutup.
- Nama produk "AFYX Engineering Kit" dan motto "Quality First. Efficiency by Design." dipakai di CLI, installer, dan dokumentasi. Perintah, nama paket, dan nama tool tidak berubah.
- README, panduan komponen, dan panduan instalasi diselaraskan dengan metadata, dengan panduan pemakaian pertama (`docs/GETTING_STARTED.md`) dan matriks bukti (`docs/PRODUCT_EVIDENCE.md`) yang baru. Sebuah tes menjaga versi dan preset di dokumen tetap sama dengan metadata.

## [1.9.0-dev.6] - Belum dipublikasikan

- UI Assurance (AUA): tugas `ui-review` yang menyebut berkasnya kini memeriksa 27 aturan UI, aksesibilitas, dan Odoo secara deterministik lewat `afyx-security-auditor`, dengan bukti yang dipakai ulang untuk berkas yang tidak berubah. Nilai dinamis dilaporkan `unresolved`, bukan temuan.
- `payload.baselineRef` atau `payload.baseline` membandingkan wiring sebelum dan sesudah perubahan: handler, route, field, validasi, API, props, test id, binding Odoo, dan CSRF.
- Kontrak desain proyek opsional `afyx-design.json` (`AfyxDesignContract/v1`). Pengecualian hanya berlaku untuk aturan estetika dan performa.
- Aksi browser `inspectUi` mengukur nama aksesibel, kontras, ukuran target, kontrol tertutup, overflow, dan bila diminta keyboard, responsif, serta performa. Kontrak `AfyxBrowser/v1` bertambah secara kompatibel.
- UI Architect naik dari `1.0.0` ke `1.1.0` (MINOR): langkah verifikasi memakai kemampuan di atas.
- `afyx-security-auditor` dan reviu inkremental kini dapat dimuat dari Host Bridge terpasang. Sebelumnya keduanya gagal dengan `ERR_MODULE_NOT_FOUND` karena mencari Context di luar bundel.
- Matikan dengan `AFYX_UI_ASSURANCE=0`. Tugas non-UI dan jalur cepat tidak berubah. Lihat `docs/AFYX_UI_ASSURANCE.md`.

## [1.9.0-dev.5] - Belum dipublikasikan

- Context Engine naik dari `2.0.1` ke `2.1.0` (MINOR, kontrak `ace.result/v1` dan `ace.session/v1` tetap): opsi `projection` memberi tampilan terbatas yang dapat dipulihkan untuk JSON, tabel, hasil pencarian, dan log; opsi `deferInitialization`; `compressContextItems` inkremental; reduksi memakai satu transaksi lock. Request `null` kini `INVALID_INPUT` (exit 2), bukan error internal.
- Lock Context di Windows mengulang penolakan sementara saat direktori lock sedang dihapus, dalam batas timeout yang sama, dan melaporkan `LOCK_TIMEOUT` yang sesuai keadaan akhir.
- Reduksi Context oleh host adapter kini berjalan in-process; `AFYX_CONTEXT_EXECUTION=subprocess` mengembalikan eksekusi CLI per panggilan. Kegagalan engine tidak diulang lewat rute lain.
- Envelope `afyx_workflow` ringkas sebagai pilihan: `detail: "compact"`, `--detail compact`, atau `AFYX_WORKFLOW_DETAIL=compact` hanya memuat komponen yang terlibat dengan jumlah yang dihilangkan. Default tetap envelope lengkap sesuai kontrak v1.
- Payload Graph yang sudah diwakili proyeksi Context diganti penunjuk pemulihan, sehingga tidak dikirim dua kali.
- Payload `AfyxSetup.exe` kini menyertakan `package.json`. Tanpa berkas itu, skrip root gagal membaca versi kit saat dijalankan dari EXE.

## [1.9.0-dev.4] - Belum dipublikasikan

- Context Engine naik dari `2.0.0` ke `2.0.1` (PATCH): klasifikasi proteksi kini menjaga diagnostik (kelas Error/Exception, `npm ERR!`, panic/fatal, segfault, TAP `not ok`, tes gagal, stack frame, exit status non-nol) dan bukti keamanan (kebijakan rahasia bersama, kegagalan otorisasi, HTTP 401/403/407, CVE) tetap inline, tidak menjadi referensi buram. Kontrak `ace.result/v1` dan `ace.session/v1` tetap.
- Komponen lain, maturitas, dan versi protokol tetap.

## [1.9.0-dev.3] - Belum dipublikasikan

- Menandai routing adaptif AQSA-06 sebagai penambahan kompatibel dalam target bundel `1.9.0`. CLI dan lifecycle membaca versi dari metadata paket.
- Memulihkan fingerprint historis Campaign A dan memisahkan fixture readiness sumber. Komponen independen, maturitas, dan versi protokol tetap.

## [1.9.0-dev.2] - Belum dipublikasikan

- AQSA-04 menambahkan reviu scope inkremental, invalidasi transitif dan ringkasan verifikasi di WorkLedger.
- Context Engine naik dari `1.0.0` ke `2.0.0`. Transisi status terproteksi kini mewajibkan observasi dari host tepercaya yang berlaku untuk setiap lokasi.
- Graph naik dari `1.2.1` ke `2.0.0`. Isolasi generasi M02 mengubah state default ke `.afyx-graph-g2` dan menolak state eksternal generasi lama. Graph tetap Technical Alpha.
- Rilis bundel publik tetap `1.8.0`. Versi kontrak data dan protokol tetap berlaku.

## [1.9.0-dev.1] - Unreleased (dev)

Versi pengembangan bundel (belum dipublikasikan; rilis publik dan npm `latest` tetap `1.8.0`).

### Penambahan & Peningkatan (AWA & AQSA)
- **AWA-02..04 (`afyx-context`, `afyx-native-execution`, `afyx-capability-orchestrator`):** composite source search (`compositeSearchSources`), stateless outline (`outlineSources`), unified symbol+range coalescing (`retrieveLineRanges`), workspace orientation snapshot (`captureWorkspaceSnapshot`), alokasi water-fill UTF-8 (`allocateWaterFillBudgets`), bounded composite check runner (`executeComposite`), dan selective error-site hydration (`hydrateDiagnosticLocations`).
- **AQSA-02..03 (`AfyxAssurance/v1`, `afyx-security-auditor`, `work-ledger`):** finding lifecycle (`CANDIDATE..REGRESSED`), fail-closed verification gate, deduplikasi root-cause, coverage intelligence, evidence applicability 5 dimensi, deteksi semantik/struktural (`auditSemanticAndQuality`), serta Odoo domain assurance (`auditOdooDomain`).

### Rekonsiliasi Versi & Promosi Maturitas Stabil
- **AFYX Context Engine (`0.1.0` -> `1.0.0`):** promosi stabil berdasarkan 122/122 uji lulus, CI `Afyx Context Build` hijau, serta integrasi AIEO/AWA/AQSA.
- **AFYX Forge Core (`0.1.0` -> `1.0.0`):** promosi stabil (`distribution_channel: stable`) berdasarkan 69/69 uji Forge dan CI lintas OS hijau.
- **AFYX Engineering Expert (`0.1.1` -> `1.0.0`):** promosi stabil dan penghapusan label `(Preview)` pada `scripts/components.json`.
- **AFYX UI Architect (`0.1.0` -> `1.0.0`):** promosi stabil berdasarkan penerimaan `Installer UX v2` dan `CI` lintas OS.
- **AFYX Odoo Engineering (`1.2.0` -> `1.3.0`):** minor bump untuk pemeriksaan domain Odoo AQSA-03.
- **Komponen tetap:** `AFYX Efficient Coding` (`1.2.2`), `AFYX Graph` (`1.2.1`), `AFYX Usage Intelligence` (`1.0.0`).

## [1.8.0] - 2026-12-10

Rilis minor: kontrak baru bersifat aditif (`renderedContextRef`, `embedded_git_heads`, state freshness `UNKNOWN`/`INVALID` untuk embedded repository). Versi komponen Afyx Graph tetap `1.2.1`; identitas runtime-nya dibedakan oleh `source_revision`.

### Perbaikan
- **Native execution — containment process tree (AFYX-422 / ARBP-01):** settlement terminasi process tree kini jujur. Eksekusi yang belum settle memblokir eksekusi berikutnya (`UNSETTLED_PRIOR_EXECUTION`), dan probe tree Windows dipin ke modul PowerShell bawaan. Batasan: terminasi yang tidak dapat dikonfirmasi dilaporkan sebagai tidak terselesaikan, bukan sebagai sukses.
- **Telemetri usage provider (AFYX-423 / ARBP-02/03):** file usage yang hard-link ditolak, dan discovery dibatasi terpisah dari pembacaan.
- **Kontrak update launcher npm (AFYX-424 / ARBP-05):** dokumentasi dan pesan installer kini menyatakan perilaku update launcher global dengan akurat.
- **Afyx Graph — loop watcher (AFYX-425 / AEO-02):** metadata git embedded repository (`.git` tertanam, worktree, excludesFile) tidak lagi memicu sync berulang.
- **Afyx Graph — freshness embedded repository (AFYX-427):** commit, checkout, reset, atau ganti branch di embedded repository saat daemon tidak aktif kini terdeteksi. Setiap index dan full sync mencatat HEAD tiap embedded repository sebelum file dibaca. Metadata lama atau korup tidak pernah dianggap fresh: indeks kembali ke scan penuh, dan `freshness.json` tanpa `embedded_git_heads` dilaporkan `UNKNOWN` sampai satu kali `afyx-graph sync`. Batasan: submodule (gitlink) belum tercakup, dan perubahan exclude di embedded repository saat daemon mati baru terlihat setelah full sync.
- **Browser:** Edge 158 tidak lagi diluncurkan ulang lewat lapisan kompatibilitasnya.

### Optimasi
- **Payload workflow (AFYX-426 / AEO-04):** teks `afyx_workflow` dikirim tanpa indentasi. Hasil Context yang tidak mereduksi apa pun kini merujuk hasil Graph di envelope yang sama lewat SHA-256 (`renderedContextRef: { componentId, capability, sha256, prefix }`); `renderedContext` = `prefix` + `output` hasil tersebut. Fixture referensi: teks MCP 72.946 → 46.975 byte (−35,6%; −43,3% dari 82.806 byte asli). Target historis 45.000 byte tidak tercapai dan diterima Owner. Deduplikasi transport (`structuredContent` + teks) ditunda. Ini pengukuran byte transport, bukan penghematan token atau biaya yang terukur.

### Residual yang diketahui
- Cleanup profil browser setelah crash di Linux (AFYX-428) dan cleanup direktori download di macOS Intel (`ENOTEMPTY`) intermiten di CI.
- Test `C1 PowerShell resolver` intermiten di Windows PowerShell 5.1.

## [1.7.2] - 2026-12-09

> **Status v1.7.1:** tag `v1.7.1` dibuat, tetapi gerbang penerimaan paket Windows (`accept-windows`) pada pipeline rilis gagal sehingga v1.7.1 **tidak pernah dipublikasikan** ke npm maupun GitHub Release. Tag tersebut dipertahankan apa adanya sebagai riwayat. v1.7.2 menggantikan v1.7.1 dan memuat seluruh perbaikan v1.7.1 di bawah.

### Perbaikan
- **Identitas Path Kanonik Backup (Windows 8.3 / junction):** `getProviderBackupRoot` (`scripts/afyx-provider-backup.mjs`) dan `Get-AfyxBackupRoot` (`scripts/lib/AfyxSkillLifecycle.psm1`) kini membandingkan identitas filesystem (nama pendek 8.3 seperti `RUNNER~1`, junction, dan symlink diekspansi) alih-alih ejaan path. Root yang tidak dapat diresolusi gagal tertutup, root drive/filesystem tidak pernah diterima sebagai batas direktori sementara, dan HOME yang dieja di dalam TEMP tetapi teralias ke luar TEMP ditolak.
- **Diagnostik Transaksi Provider:** `install.ps1` menampilkan satu baris `Provider diagnostic:` tersanitasi per provider yang gagal (stage, provider, status, kode alasan, perubahan, status pemulihan, detail) untuk Graph MCP dan Workflow MCP, serta menangani keluaran adapter yang tidak terbaca. Kegagalan seperti `Graph MCP (BLOCKED)` kini dapat didiagnosis langsung dari keluaran installer.
- **Paritas Penerimaan Windows Pra-Tag:** workflow Installer UX menjalankan smoke paket Windows di PowerShell native, setara dengan job `accept-windows` rilis, sehingga ejaan TEMP 8.3 runner diuji sebelum tag dibuat.
- **Isolasi Receipt Tes:** `test_downgrade_lifecycle.mjs` mengisolasi `AFYX_INSTALL_ROOT`; sebelumnya tes ini menimpa `~/.afyx/install-receipt.json` milik profil nyata pada setiap eksekusi Windows.

## [1.7.1] - 2026-12-08 (ditag, tidak dipublikasikan — digantikan oleh 1.7.2)

### Perbaikan
- **D9 (Normalisasi Provider Multi-Host CLI):** Menambahkan `normalizeProviderList` pada `scripts/afyx-npm-installer.mjs` untuk menangani pemisah koma maupun spasi dari shim PowerShell npm, huruf besar/kecil, duplikat, serta penolakan token tidak valid secara deterministik sebelum menjalankan skrip lifecycle.
- **D11 (Resolusi Indeks Induk Afyx Graph):** Memperbaiki `inspectGraphIndex` pada `scripts/afyx-universal-runtime.mjs` agar memanggil `status --json` dengan `cwd` proyek serta membandingkan path secara case-insensitive di Windows, sehingga indeks workspace induk yang valid digunakan kembali tanpa memicu indeks bersarang.
- **D12 (Paritas Receipt Instalasi PowerShell & Bash):** Menyelaraskan kontrak `AfyxInstallReceipt/v1` antara `install.ps1` dan `install.sh` (mencakup `effectiveComponents`, `customComponents`, `providers`, status komponen terstandar, penolakan path direktori, penulisan atomik, dan peringatan non-fatal saat gagal menulis).
- **D14 (Isolasi Tes & Keamanan Retensi Backup):** Menambahkan guard `BACKUP_TEST_ISOLATION_REQUIRED` pada `getProviderBackupRoot` di `scripts/afyx-provider-backup.mjs` agar test runner gagal aman bila mengarah ke store produksi, serta menjaga agar ceiling per-provider pada `enforceBackupRetention` tidak menghapus titik pemulihan final secara diam-diam dan melaporkan `RETENTION_PRESSURE` secara eksplisit.

## [1.7.0] - 2026-12-08

- **AFYX-414 (`AFYX-415`–`AFYX-421`) — AIRPA Integrity, Reliability, Precision Assurance & Universal Preset Redesign:**
  - **Redesain Preset Universal (`1 / 5 / 8`, R08):** `minimal` memilih `afyx-efficient-coding` (1); `recommended` memilih 5 komponen universal (`afyx-efficient-coding`, `afyx-graph`, `afyx-context`, `afyx-forge`, `afyx-usage-intelligence` khusus Windows) tanpa mewajibkan `afyx-odoo-engineering` untuk pengguna non-Odoo; `full` memilih seluruh 8 komponen terdaftar (menambah `afyx-engineering-expert`, `afyx-ui-architect`, `afyx-odoo-engineering`); dan upgrade dari `recommended` v1.6.0 tetap mempertahankan `afyx-odoo-engineering` yang sudah terpasang sebagai `EXTRA` kecuali dihapus eksplisit.
  - **Trust & Knowledge Integrity (`F01`–`F05`, R02):** Pengikatan `workspaceRoot`, `affectedFilesDigest`, dan `requirementsDigest` pada `WorkLedger.createReceipt`/`inspectReceipt`; penyatuan gerbang `_verifyPromotionProof`, SHA-256 penuh peka huruf (`exactContentHash`), proteksi `trusted`/`invariant`/`VERIFIED`, serta `_readContainedSourceFile` (anti-symlink/hardlink) di `AfyxEngineeringMemory`.
  - **Measurement & Resource/Cancellation Safety (`F06`–`F15`, `D4`, R03–R04):** Pemisahan `verificationLevel`, `BATCH_MEMORY_ONLY`, `metricCoverage`, `OBSERVED_TOKENS` vs `REPORTED_TOKENS`, serta deteksi `USAGE_TASK_CONFLICT` pada `usage.js`; pelaporan `omittedRequests` & `RANGE_OUT_OF_BOUNDS` di `MassiveContextNavigator`; pembagian anggaran batch konkuren + pemblokiran `UNSETTLED_PRIOR_EXECUTION` di `afyx-capability-orchestrator.mjs`; pelestarian diagnostik `pytest`/`TAP` di `CliCompactor`; dan retry `EPERM`/`EBUSY` Windows di `invocation-trace.js` (`R01`).
  - **Instalasi Lintas Host, Receipt Tahan Lama & Dokumentasi (`D1`–`D3`, `D6`–`D7`, `F18`, A1, R07):** Penanganan `WORKSPACE_TRUST_REQUIRED` pada `afyx-claude-integration.mjs`, deteksi drift payload skill tanpa downgrade versi lebih tinggi, discovery `claude`/`afyx-usage-intelligence` berbasis `components.json`, persistensi `install-receipt.json` atomik di `install.ps1`/`install.sh`, pemisahan `NOT_SELECTED`/`NO_CHANGE`, klarifikasi `afyx --help`, timeout probe shell `8000 ms`, serta restrukturisasi `README.md` dan `docs/COMPONENTS.md`.
- Versi Graph standalone tetap `1.2.1` dan versi komponen `Afyx Usage Intelligence` tetap `1.0.0`.

## [1.6.0] - 2026-12-08

- **AFYX-408 (`AFYX-409`–`AFYX-413`) — Adaptive Intelligence & Universal Usage Intelligence:**
  - **AIEO Execution & Retrieval (`AFYX-410`):** Menambahkan eksekusi batch hop-0 terbatas pada kapabilitas baca yang aman (`NON_BATCHABLE_CAPABILITIES` & mutasi tetap berurutan dengan isolasi kegagalan parsial), penggabungan rentang baris `MassiveContextNavigator` (1x open/read, batas byte ketat), serta pemadatan diagnostik `CliCompactor` bebas ANSI/CR/noise JSON dengan perlindungan head+tail dan `ROOT_CAUSE`.
  - **Memory Trust Boundary & Policy (`AFYX-411`):** Memperketat `AfyxEngineeringMemory.promoteLearning()` agar memverifikasi pengikatan konten kandidat (`candidateContentHash`/`candidateKey`), `WorkLedger` proyek kanonik (menutup celah tumpang-tindih `ledgerId`/`affectedFiles`/`key` saja serta memeriksa root lintas proyek pada `workspace.root`), penegakan `hostTrust` khusus opsi host tepercaya di `afyx-capability-orchestrator.mjs`, dan aktivasi `forge-advice` advisori berbasis fase (A8 tetap diblokir).
  - **Universal Afyx Usage Intelligence (`AFYX-412`, `AFYX-413`):** Mengonsolidasikan `afyx-usage-intelligence` dengan artefak netral (`install-afyx-usage-intelligence.ps1`, `afyx-usage-doctor.ps1`, `afyx-usage-pricing.json`, `AFYX_USAGE_DEBUG`, `docs/AFYX_USAGE_INTELLIGENCE.md`), dukungan lintas provider (`codex`, `claude`, `antigravity` dengan pelaporan `NOT_AVAILABLE` jujur), atribusi outcome tugas melalui `afyx-context/src/usage.js`, dan kompatibilitas mundur `codex-usage-tracking` tanpa double-counting.
- Versi Graph standalone tetap `1.2.1` dan versi komponen `Afyx Usage Intelligence` tetap `1.0.0`.

## [1.5.0] - 2026-12-07

- **AFYX-401 (`AFYX-402`–`AFYX-407`):** Meluncurkan AFYX Adaptive Engineering System (AES) secara terkonsolidasi sebagai kapabilitas baru yang tetap kompatibel mundur:
  - **Runtime Integrity & Envelope (`R01`, `R03`, `AFYX-403`):** Memastikan mutasi material pada `WorkLedger` membatalkan status `VERIFIED_ACCEPTANCE` sebelumnya kecuali disertai bukti verifikator tepercaya (`options.trustedVerifier` / `options.verificationProof`), menegakkan batas `maxContextBytes` pada amplop JSON hasil orchestrator sambil mempertahankan metrik sebenarnya (`metrics.contextBytes`), dan mencatat pembatalan timeout secara jujur.
  - **Adaptive Routing & Continuity (`R02`, `AFYX-404`, `AFYX-405`):** Menyempurnakan perutean adaptif lintas domain (maksimal 1 domain utama + 2 pendukung), integrasi penuh `afyx-work-ledger` dan `afyx-engineering-memory` melalui Host Bridge MCP (`afyx_workflow`) terpasang dengan pengikatan `workspaceIdentity` ke root proyek terverifikasi serta isolasi lintas workspace dan fail-closed tanpa konteks proyek.
  - **Security, Boundedness & Benchmarks (`R04`, `R05`, `AFYX-406`, `AFYX-407`):** Menghapus duplikasi frasa di `README.md`, mengonfirmasi peningkatan performa deterministik kandidat `1.5.0` vs `1.4.2` pada benchmark ekuivalen, serta memperbarui seluruh gerbang kepemilikan dan provenance.
- Versi Graph standalone tetap `1.2.1`.

## [1.4.2] - 2026-12-05

- **AFYX-398:** Menjalankan masking elemen editable `_hideEditableEverywhere`/`_restoreEditableEverywhere` dengan `internal: true` dan `Promise.allSettled` (`<= 10` perintah agen untuk 600 input, fail-closed `BROWSER_MASK_FAILED` saat restore gagal), menjadikan `prefilterElements` tahap-1 sebagai superset sejati `innerText` tahap-2 (hapus whitespace, lowercase, hapus anchor `^`/`$`), memisahkan batas scan 100k ke `BROWSER_LOCATOR_SCAN_LIMIT`, serta melaporkan `>=2 matches` saat terpotong pada `stopAfter = 2`.
- **AFYX-399:** Menormalkan opsi `authorize` (array menjadi string comma-separated) di `afyx-lifecycle-probe.mjs` dan `afyx-provider-integration.mjs`, menambahkan root bawaan otomatis dari `AFYX_INSTALL_ROOT`/`~/.afyx` serta exit code `2` untuk flag tidak dikenal pada `parseArgs`, dan menyelaraskan verifikasi `afyx_workflow` di `verify.sh`.
- **AFYX-400:** Memulihkan UTF-8 BOM pada `uninstall.ps1`, mengeraskan deteksi proses Claude Desktop Linux melalui `/proc/<pid>/exe` dan `/proc/<pid>/cmdline`, memeriksa ulang `budgetChars` ACE setelah ekspansi `skippedExpiredDigests`, menyertakan detail provider terblokir pada output `PARTIAL` di `uninstall.sh`, menghapus ekspor tidak terpakai dari `scripts/browser/evidence.mjs`, dan mendokumentasikan kode error baru.
- Versi Graph standalone tetap `1.2.1`.

## [1.4.1] - 2026-12-04

- **AFYX-395:** Memperkuat masking capture berbasis CDP `DOM.getDocument({ depth: -1, pierce: true })` untuk menjangkau closed shadow root dan node editable pada halaman 60.000+ node secara kebal terhadap override `Element.prototype.matches`, serta menambahkan prefilter locator dua tahap untuk halaman 50.000 node dengan pemetaan `BROWSER_LOCATOR_TIMEOUT`.
- **AFYX-396:** Memperbaiki urutan prerelease dan build metadata SemVer pada `compareVersions`, melanjutkan pembersihan runtime inti dan provider tak terblokir saat uninstall `-All`/`--all` berstatus `PARTIAL`, menambahkan deteksi proses Claude Desktop Linux melalui `/proc/[0-9]*/comm` dengan peringatan `running state unverified; quit Claude Desktop first`, mengembalikan `skippedExpiredDigests` secara atomik pada ACE, serta menegakkan batas backpressure pipe `64 MiB` dan anggaran perintah internal `200.000`.
- **AFYX-397:** Mengoptimalkan round-trip CDP `locate()`, mengonsolidasikan probe lifecycle dan drift lintas skrip melalui `scripts/afyx-lifecycle-probe.mjs --json`, serta memadatkan instruksi dan katalog skema MCP Graph menjadi `<= 10.240 bytes` dan detail `afyx_browser` ke `afyx_capabilities`.
- Versi Graph standalone tetap `1.2.1`.

## [1.4.0] - 2026-12-02

- **AFYX-387:** Menambahkan pengujian browser native berbasis CDP dengan locator semantik, pemeriksaan actionability, skenario deklaratif, diagnostik, trace sintetis, ekspor bukti, dan korelasi ke kode.
- **AFYX-392:** Menggunakan pipe CDP privat, menegakkan kebijakan origin pada worker dan iframe lintas proses, serta melaporkan tindakan konfigurasi atau persetujuan yang masih diperlukan oleh Claude workspace.
- **AFYX-393:** Menegakkan retensi referensi ACE, memperkuat lifecycle Claude Desktop dan Host Bridge, serta memeriksa drift payload runtime. Uninstall penuh mencakup konfigurasi provider yang dimiliki AFYX.
- **AFYX-394:** Memperkuat locator halaman besar, masking screenshot, pembersihan profil dan proses browser, deteksi host, serta gerbang Chromium CI.
- Versi Graph standalone tetap `1.2.1`.

## [1.3.5] - 2026-12-01

- **AFYX-389:** Memverifikasi output teks Claude MCP dan menggunakan CLI bawaan ekstensi yang terverifikasi ketika CLI standalone absen. Pemeriksaan drift memakai revisi komponen dan digest payload Graph. Graph standalone tetap `1.2.1`.
- **AFYX-390:** Membatasi umur absolut penyimpanan ACE serta menampilkan status pengumpulan sampah, menuntaskan request aktif saat Host Bridge berhenti, dan memperbaiki pelaporan lifecycle PowerShell/Bash.
- **AFYX-391:** Menambahkan konfigurasi Claude Desktop dengan backup dan arsip skill ZIP, penemuan ekstensi lintas IDE, konfigurasi workspace yang portabel, dan lifecycle blok `CLAUDE.md`.
- Gerbang paket memeriksa inventaris terhadap aturan manifest dan exclusion serta memverifikasi artefak yang sama sebelum publikasi.

## [1.3.4] - 2026-11-30

Tanggal ini adalah target identitas rilis; ketersediaan publik hanya diklaim setelah diverifikasi pada receipt rilis.

- Memperbaiki deteksi drift runtime berbasis `source_revision` dan digest SHA-256 (`IN-01`) sehingga pembaruan semver yang sama (`Graph 1.2.1`, `Context 0.1.0`, `Forge 0.1.0`, `Host Bridge`) tidak lagi dilewati sebagai `IN_SYNC`, serta menolak cache rilis lokal usang (`afyx-graph/engine/release/`) pada jalur source checkout.
- Menghapus argumen `--project-root` permanen pada pendaftaran MCP `afyx_workflow` berscope `global`/`user` di semua provider termasuk Claude (`IN-02`), serta membersihkan `--project-root` basi secara otomatis saat `update`/`repair`.
- Menyelaraskan penemuan host Claude (`B10` via `--claude-host`) di `install`/`verify`/`doctor`/`uninstall`, pelaporan `PARTIAL` untuk `uninstall --all` saat Codex CLI tidak tersedia (`N8`), rotasi rollback skill 3-langkah di Node (`N11`), dan syarat kepemilikan terverifikasi pada uninstall Antigravity (`N12`).
- Menambahkan perpanjangan kesegaran sliding berbasis `contentTtlMs` (`B14`), pengumpulan sampah terikat `collectExpired({ maxDeletes: 16 })` pasca-persistensi (`N4`), batas memori UTF-8 pada `failureLines` compactor (`N7`), staging atomik sibling pada resolver artefak (`N10`/`B12`), serta framing stdin inkremental dan antrean request terbatas pada Host Bridge.
- Menetapkan versi Kit `1.3.4` dan mempertahankan standalone Graph `1.2.1`. Status historis V1.3.3 dicatat sebagai bump pengembangan perantara yang tidak diterbitkan (tidak ada tag/rilis/paket npm `v1.3.3`).
- Mempertahankan batas penerimaan Phase 10 yang ditunda, isolasi N15, status Engineering Expert Preview, serta hasil B7 historis.

## [1.3.3] - 2026-11-30

- Mempertahankan perbaikan AFYX-388 untuk pemasangan, verifikasi, pemulihan, dan penghapusan selektif UI Architect. UI Architect tetap opt-in.
- Memisahkan smoke test standalone dan integrasi provider. Keduanya diuji pada Windows dan Ubuntu WSL2 dengan tarball beku 1.3.2. Kegagalan historis TAG_CI 1.3.2 tetap tercatat dan versi itu tidak didistribusikan.
- Menambahkan smoke test atas artefak persis Windows dan Linux serta skenario TUI UI Architect ke gerbang Installer UX pra-tag. Publikasi 1.3.3 tetap mensyaratkan acceptance TAG_CI terhadap artefak yang diterbitkan.
- Menetapkan versi Kit 1.3.3 dan mempertahankan Graph standalone 1.2.1. Ketersediaan publik ditentukan melalui receipt rilis.

## [1.3.2] - 2026-11-29

- Memperbaiki regresi AFYX-388: seleksi eksplisit `afyx-ui-architect` kini diteruskan melalui installer PowerShell dan Bash, dipasang pada root skill kanonis serta proyeksi provider, dan diverifikasi dengan ownership yang benar.
- Menjaga UI Architect tetap opt-in: `minimal` tidak memasangnya; verify dan doctor melaporkan absennya sebagai informasi, sementara komponen yang dipilih tetapi hilang tetap gagal diverifikasi.
- Menyelaraskan repair/update, uninstall terarah, dan pelaporan doctor/verify. Menambahkan regression lifecycle dan acceptance TUI pada gate paket rilis persis.
- Menambahkan `--skip-graph-path-update` pada CLI npm agar acceptance instalasi penuh di Windows dapat memakai installer Graph tanpa mengubah User PATH.
- Versi Kit menjadi 1.3.2; versi Graph standalone tetap 1.2.1. Status distribusi publik hanya ditetapkan oleh receipt rilis.

## [1.3.1] - 2026-11-29

Tanggal ini adalah target identitas rilis; ketersediaan publik hanya diklaim setelah diverifikasi pada receipt rilis.

- Memperbaiki interpretasi path tarball lokal dalam workflow npm provenance dan memverifikasi file, containment, SHA-256/SHA-512, serta source revision.
- Menambahkan acceptance exact-artifact sebelum publish; workflow hanya dapat menerbitkan tarball yang sama dengan yang diterima.
- Menetapkan versi Kit 1.3.1; Graph standalone tetap 1.2.1. Tag `v1.3.0` tetap immutable.
- Mengikuti amendemen bounded scope Owner AFYX-375 #11530. Kewajiban human/external Phase 10 yang belum terpenuhi berstatus `DEFERRED_BY_OWNER_SCOPE`; full Private Beta acceptance tidak diklaim.
- Mempertahankan batas N4/N15, status Engineering Expert Preview, hasil B7 yang inconclusive untuk utilitas, serta kebijakan `NPM_DISTRIBUTION` dan `DEFER_STANDALONE_WINDOWS_EXE`. Tidak ada klaim efisiensi atau performa universal.

## [1.3.0]

- Adds a bounded release scope for Graph, optional Context, advisory-only Forge, Efficient Coding, Odoo Engineering, authorized runtime interoperability, and platform-specific optional Usage Tracking.
- Offers Engineering Expert as an explicitly selected preview with independent and comparative acceptance deferred.
- Tightens evaluation isolation, provider configuration boundaries, content handling, and lifecycle recovery. Model-generated validation requires verified Linux isolation and fails closed elsewhere.
- Context remains optional and off by default. Physical garbage collection requires an explicit API call and is bounded to 4,096 session entries. Legacy metadata is retained.
- Distribution covers npm and GitHub Release. The standalone Windows executable is deferred. No universal efficiency or performance claim is made.

## [1.2.1] - 2026-11-26

### Perbaikan

- Mengalihkan diagnostik prepack ke stderr agar keluaran JSON npm pack tetap valid.
- Menambahkan regresi packaging JSON untuk Kit dan Afyx Graph.
- Menyelaraskan metadata rilis dan versi lifecycle ke 1.2.1. Kandidat patch
  menggantikan publikasi 1.2.0 yang belum selesai. Tag historis v1.2.0 tetap dipertahankan.

## [1.2.0] - 2026-11-26

### Graph dan engineering intelligence

- Memperluas resolusi GraphQL dan gRPC untuk Rust, C#/.NET, PHP, dan Ruby
  melalui pipeline native. Refleksi dan dispatch memakai bukti statis yang
  terbatas. Target dinamis atau ambigu tetap tidak terselesaikan.
- Menemukan peer dari deklarasi workspace statis dan sibling yang diizinkan.
  Indeks peer yang sudah ada harus segar dan memiliki binding kontrak sah.

### Usage Intelligence

- Koleksi baca-saja metadata lokal Claude Code dan rekaman Gemini CLI yang
  kompatibel melalui persetujuan eksplisit. Pelaporan memisahkan counter cache
  dan menahan total saat cakupan parsial. Biaya dan format Antigravity IDE yang
  belum diverifikasi tetap tidak tersedia. Penerimaan provider memakai fixture.

### Inspeksi database

- PostgreSQL dan MySQL menyediakan inspeksi opt-in dengan klien native, host
  dan role yang disetujui, TLS, transaksi baca-saja, kebijakan query terbatas,
  dan redaksi kredensial. SQLite, CSV, dan JSON tetap lokal. Pengujian koneksi
  memakai mock.

### CLI dan distribusi

- Installer memakai `node:util.parseArgs`. `afyx clean` menyediakan preview dan
  memeriksa receipt spill yang selesai dengan retensi minimum enam jam.
- Instalasi Graph dapat mewajibkan verifikasi attestation dengan identitas
  repo, workflow, SHA sumber, dan digest artefak yang sesuai.
- Paket menyertakan kebijakan keamanan dan tata tertib kontribusi.

## [1.1.0] - 2026-11-25

- **Batch 1 — Documentation hygiene, historical archives, and governance:**
  Archived completed engineering reports and added contributor verification
  and release-branch guidance.
- **Batch 2 — Cross-language GraphQL/gRPC resolver linking:** Linked GraphQL SDL
  fields to explicit resolver bindings in TypeScript, JavaScript, Python, and Go,
  and linked Protobuf RPC declarations to gRPC handlers in Go, TypeScript,
  JavaScript, Python, and Java with incremental dispatch-edge reconciliation.
- **Batch 3 — Cross-repository contract impact and massive-context Forge
  integration:** Added [cross-repository contract impact](docs/tool-guides/AFYX_CROSS_REPO_CONTRACT_IMPACT.md)
  for explicitly configured, fresh sibling indexes, with bounded Context
  evidence, producer-first Forge advisory plans, and canonical macOS path
  resolution.
- **Batch 4 — Unified Node.js installer core consolidation:** Added
  `scripts/afyx-installer-core.mjs` (pure Node.js standard library, zero external
  runtime dependencies) consolidating path normalization/containment, component
  contract & version checks, skill manifest validation, ownership/backup
  digests, receipt validation, atomic receipt persistence, and backup retention
  planning across PowerShell, Bash, and npm installers while preserving existing
  TUI, CLI flags, exit codes, security boundaries, and shell-only bootstrap
  fallbacks.
- **Compatibility, Platforms & Signing:** Targets Windows x64, Linux x64, macOS
  ARM64 (`macos-15`), and macOS Intel x64 (`macos-15-intel`) with Node.js >=
  22.5.0. Windows installer remains unsigned under `OWNER_SIGNING_WAIVER_V1`
  (`NotSigned`). Upgrade from `v1.0.x` via `npx afyx-engineering-kit@1.1.0 update`.

## [1.0.2] — 2026-11-24

- Completed the release's AFYX-native Graph and UI rewrites. The distribution
  uses Afyx copyright, ships zero third-party notice files, and has zero external
  runtime dependencies.
- Expanded security auditor coverage for embedded credentials, unsafe YAML
  loading, interpolated SQL, and configuration secrets. Graph extraction now
  reports duplicate and out-of-root symlinks in index accounting.
- Changed `--purge-backups` to remove all completed, verified AFYX backups in
  scope. Added `--prune-backups` to retain the five newest per selected skill.
  Both preserve active rollback and foreign backups.
- Published from `bcfeae9`. Follow-up baseline `977b7af` completed six
  successful `dev` workflows, including CI on Windows, Linux, and macOS.

## [1.0.1] — 2026-11-24

- Published a Stable npm patch for the Kit.
- Fixed macOS terminal installer selection for extension-only providers and
  Bash 3.2 empty-array handling. Aligned version reporting and uninstall options.

## [1.0.0] — 2026-11-24

- Published the initial Stable npm release for the AFYX Engineering Kit,
  with the shared installer, updater, verifier, and uninstaller.
