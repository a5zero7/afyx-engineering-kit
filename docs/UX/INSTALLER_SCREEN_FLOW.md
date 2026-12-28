# Alur layar pemasang

`Host → Kit → Review → Install`

1. **Host:** pemeriksaan hanya baca, lalu "Which hosts should use AFYX?". Host yang siap sudah tercentang. Melepas semua centang berarti pengaturan host dilewati, dan tetap dilewati saat verifikasi. Bila yang dipilih hanya Claude Code, pemasang menanyakan cakupan: semua proyek atau workspace ini saja.
2. **Kit:** Recommended, Minimal, Full, atau Custom, dengan daftar komponen yang benar-benar akan dipasang menurut `scripts/components.json`. Custom meminta minimal satu komponen.
3. **Review:** plan backend tanpa perubahan apa pun: tindakan, tujuan, pemilik, versi, dan prasyarat tiap komponen. "Approve and install" mengikat fingerprint plan. Enter pada baris komponen tidak menyetujui apa pun.
   - Plan yang terhalang tidak dapat disetujui; layar menyebut alasannya dan menawarkan "Check again".
   - Bila keadaan berubah sesudah ditinjau, plan baru harus ditinjau lagi (`PLAN CHANGED`).
4. **Install:** progres per komponen dari event nyata, lalu verifikasi. `Finish — PASS` membutuhkan exit pemasang 0, verifikasi 0, dan komponen terpilih sehat. Pemeriksaan yang gagal tampil paling atas beserta langkahnya, dan lokasi log selalu disebut.

Bila plan gagal dibuat, layar menandai `FAILED`, menyimpan diagnosis, dan tidak memasang apa pun. Bila pemasangan gagal atau diputus, indikator berhenti dan layar tidak mengklaim rollback yang tidak dilakukan backend.

Mode teks biasa memakai pertanyaan, plan, dan persetujuan yang sama dengan pilihan bernomor; nomor komponen di Review menampilkan rinciannya. Mode skrip dengan opsi tetap noninteraktif.
