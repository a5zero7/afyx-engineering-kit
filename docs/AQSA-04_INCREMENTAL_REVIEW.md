# AQSA-04 — Reviu dan verifikasi inkremental

Host yang sudah memiliki otorisasi assurance dapat menggunakan
`createIncrementalAssurance` dari `scripts/afyx-security-auditor.mjs`.
Satu instans terikat ke workspace kanonis. `enabled: false` menghentikan
reviu dan verifikasi sebelum akses filesystem. Jalur reviu sederhana yang
sudah ada tetap tersedia.

`review({ paths, configPaths, ledgerId, full })` menerima inventaris
terarah dari host. Sertakan file dependency dan konfigurasi yang
mempengaruhi scope, termasuk lockfile yang berlaku. Reviu membaca maksimal
128 entri, 256 KiB per file, dan 4 MiB total. File yang gagal diverifikasi
atau unit yang melebihi batas temuan membuat cakupan tidak lengkap.
Hash isi dihitung ulang tiap putaran. Satu snapshot melayani analisis
seluruh unit dalam putaran itu. Hasil analisis yang tetap berlaku dapat
digunakan kembali dalam instans yang sama.

Adaptor Graph opsional milik host dapat menyertakan relasi antar unit
setelah memverifikasi workspace, state `FRESH`, digest sumber, dan
kelengkapan relasi untuk scope. Setiap unit punya daftar dependensi,
termasuk daftar kosong. Dependensi transitif, topologi, konfigurasi,
scope, identitas kebijakan dan lingkungan turut mengikat bukti. Jika
relasi tidak dapat dibuktikan, perubahan pada scope lokal memicu reviu
ulang konservatif. Cakupan yang dilaporkan hanya mencakup daftar unit
yang diajukan. Perpindahan dengan isi identik dilaporkan sebagai rename
jika pasangan unik. Rename yang sekaligus mengubah isi terwakili oleh
penghapusan dan penambahan. Label `NEWLY_DETECTED` menyatakan temuan baru
teramati. Penyebab dan waktu introduksi tetap memerlukan bukti.

`verify(id, state)` memakai katalog read-only, otorisasi, dan pemeriksa
hasil yang semuanya dipasang oleh host. Input tugas tidak dapat memasok
executable, rencana, fungsi pemeriksa, atau bukti promosi. Rencana
menggunakan AWA composite dan Native Execution dengan satu langkah aktif.
Pemeriksa hasil harus menunjukkan hasil fungsional atau inspeksi bukti
untuk setiap lokasi. Exit sukses, stdout yang terpotong, atau flag
`verified: true` saja tidak memenuhi kontrak. Rencana snapshot yang
berubah, penolakan izin, dan eksekusi `UNSETTLED` menahan promosi.
`markRemediated(id)` mencatat tindakan setelah konfirmasi. Status itu
tetap membutuhkan pemeriksaan negatif sebelum `VERIFIED_FIXED`.
Kemunculan kembali kandidat setelah perbaikan terverifikasi baru menjadi
`REGRESSED` setelah observasi positif yang baru.

Gunakan `ledger` dan `ledgerId` untuk menautkan ringkasan, cakupan dan
referensi observasi ke WorkLedger yang sama. Transisi terproteksi
menggunakan observasi yang diterbitkan dalam proses aktif. Serialisasi
atau hash sendiri tidak memberi hak promosi. Bukti lama tanpa binding
workspace yang tercakup oleh hash perlu divalidasi ulang. Riwayat
persisten berguna untuk jejak audit. Reviu lintas proses memulai ulang
cache dan tidak mengimpor otoritas transisi.
