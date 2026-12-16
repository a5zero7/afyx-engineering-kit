# M02 — Pembaruan AFYX dan kontrak MCP

## Preferensi instalasi

Instalasi baru memakai default installer. Update tanpa opsi membaca
`install-receipt.json` dari root instalasi. Kontrak `AfyxInstallReceipt/v1`
menyimpan provider, preset, komponen kustom dan komponen efektif. Kolom
tambahan menyimpan scope, pilihan untuk melewati konfigurasi provider, MCP
Graph dan PATH, mode portabel, serta sidik jari root instalasi dan workspace
untuk scope workspace. Jalankan update dari workspace yang sama atau
tentukan `--workspace-root` yang sesuai. Gunakan kembali root runtime dan
direktori host khusus secara eksplisit. Sidik jari jalur tidak membuktikan
keaslian kriptografis isi receipt.

Pilihan provider dan preset eksplisit mendahului nilai tersimpan. Untuk
mengganti pilihan kustom, sertakan `--preset custom` dan daftar lengkap
`--custom-component`. Pengaturan yang menonaktifkan konfigurasi tetap
berlaku saat update. Aksi komponen tanpa preset tidak mengganti receipt
preferensi. Komponen yang berlaku tetap mengikuti batas platform dan host.

Jika receipt hilang, rusak, tidak kompatibel, tidak sesuai katalog atau
belum menyimpan scope dan pembatas konfigurasi, update berhenti dengan
`AFYX_RECEIPT_UNVERIFIED`. Ini termasuk receipt v1.8.0 sebelum M02; untuk
receipt itu pesannya memuat satu perintah `install` yang siap dijalankan.
Periksa konfigurasi dan cadangan. Pulihkan receipt yang valid dari root
yang sama atau jalankan `install` dengan provider, scope, preset, root,
komponen kustom dan pembatas yang memang dikehendaki. Periksa dahulu
dengan `--dry-run`. Verifikasi hasil sebelum mengulang update. Jangan
menebak provider dari host yang kebetulan terdeteksi.

## Penggantian Graph

Tutup sesi host, daemon dan CLI Graph yang memakai indeks terkait sebelum
update. Hentikan secara normal melalui pemilik sesi. Hindari peluncuran
ulang otomatis selama transaksi. Gunakan satu instalasi penulis per indeks.

Installer memakai direktori kunci saudara `.afyx-updating` sebelum pemulihan.
Saat mengganti runtime, installer memindahkan runtime lama ke `.afyx-old`,
memeriksa proses entry Graph sebelum publikasi, dan mengembalikan runtime
lama jika pemeriksaan gagal. Pada `GRAPH_RESTART_REQUIRED`, pastikan
proses lama sudah keluar dan inventaris proses dapat dibaca. Ulangi operasi.
Jika kunci tertinggal, periksa terlebih dahulu bahwa tidak ada transaksi
aktif dan bahwa jalurnya benar, dimiliki installer, kosong dan bukan
tautan. Hanya setelah itu pemilik boleh menghapus direktori kosong itu.
Jika hanya cadangan ada, ulangi operasi untuk pemulihan terverifikasi.
Jika kedua root ada, simpan keduanya dan periksa identitas sebelum memilih
pemulihan. Jangan menghapus indeks atau memaksa status FRESH.

Pemeriksaan proses mencakup entry resmi `afyx-graph.js` yang terlihat
pada host saat pemeriksaan. Ia tidak mengunci basis data terhadap runtime
dari instalasi lain, proses tersembunyi atau pemuat JS khusus. Bila
eksklusivitas tidak dapat dipastikan, tunda aktivasi. Untuk rollback,
tutup penulis dahulu, pulihkan paket terverifikasi dan konfigurasi yang
cocok dari cadangan, lalu periksa identitas dan status indeks.

## MCP

`tools/call` untuk `afyx_workflow` memerlukan objek `arguments.task`.
Contoh argumen yang sesuai adalah
`{"task":{"taskType":"impact","payload":{"symbol":"createProject"}}}`.
Wrapper hilang atau tipe yang melanggar kontrak menghasilkan kesalahan
JSON-RPC `-32602` sebelum orkestrasi. Skema tidak mewajibkan
`taskType` untuk seluruh permintaan. Field ekstensi tetap diteruskan.
Antarmuka langsung yang menerima JSON melalui string tetap tersedia.

## Isolasi Generasi Kompatibilitas Graph (M02-R2)

Penulis Graph generasi lama (`d769075`) menulis secara tetap ke berkas di
akar `.afyx-graph/` (`afyx-graph.db`, `freshness.json`, `afyx-graph.lock`,
`daemon.pid`, `daemon.sock`, `writer.pid`) dan tidak dapat dibatasi secara
retroaktif oleh biner baru apabila dijalankan dari root instalasi lain atau
dimulai setelah aktivasi.

Untuk menegakkan batas isolasi fisik tanpa bergantung pada pemindaian proses
semata:

- **Direktori generasi aktif terpisah fisik**: State mutable Graph generasi
  saat ini (`g2`) diisolasi di direktori terpisah `<base-dir>-g2/` (default
  `.afyx-graph-g2/`), di luar batas penghapusan rekursif `.afyx-graph/` oleh
  `uninit` legacy (`d769075`). Mode `AFYX_GRAPH_STATE_DIR` tetap memakai
  direktori eksternal terikatnya dengan penanda generasi di `project.json`.
- **Konstanta produk tetap**: `STATE_DIR_NAME` (`.afyx-graph`) dan
  `DATABASE_FILE_NAME` (`afyx-graph.db`) tetap dipertahankan; `.gitignore`
  otomatis ditulis di dalam `.afyx-graph-g2/`.
- **Migrasi aman dan atomik**: Saat `init` / `sync` mendeteksi DB legacy di
  `.afyx-graph/afyx-graph.db` tanpa `.afyx-graph-g2/afyx-graph.db`, migrasi
  atau pembangunan ulang dilakukan ke direktori staging `.afyx-graph-g2.staging.<pid>.*`,
  divalidasi, lalu dipromosikan secara atomik ke `.afyx-graph-g2/` tanpa
  mengubah atau menghapus state legacy. State tidak lengkap tidak pernah
  diekspos sebagai `initialized`.
- **Ketahanan terhadap symlink/reparse/alias**: `.afyx-graph-g2` menolak
  tautan simbolik, junction, atau reparse point.
- **Konsumen diagnostik dan runtime**: `afyx-doctor.{ps1,sh}` membaca
  `.afyx-graph-g2/` bila tersedia (dan hanya jatuh ke `.afyx-graph/` untuk
  fixture legacy tanpa `g2`), sementara `afyx-universal-runtime.mjs`
  memeriksa `writer.pid` di `.afyx-graph-g2/writer.pid`. `uninit` generasi
  baru hanya menghapus `.afyx-graph-g2/` tanpa menyentuh state legacy.
