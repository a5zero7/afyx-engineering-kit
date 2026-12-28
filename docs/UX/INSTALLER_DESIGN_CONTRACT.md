# AFYX Engineering Kit — tampilan pemasang

Warna, tanda, dan pola umum ada di [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md). Dokumen ini hanya memuat aturan khusus pemasang. Acuan visualnya mockup Owner `AFYX Engineering Kit Installer.html`; daftar host dan versi di mockup adalah contoh, bukan fakta produk. Dokumen desain v1 dan gambar `AFYX Engineering Kit Installer UI.png` adalah rekaman historis.

Satu renderer Node.js melayani `npx afyx-engineering-kit install` di semua shell. PowerShell dan Bash hanya menjalankan plan, pemasangan, dan verifikasi. Entrypoint native tanpa opsi meneruskan ke renderer yang sama bila Node tersedia.

- Kepala layar: `AFYX Engineering Kit <versi>` di kiri; OS, arsitektur, shell, dan versi Node di kanan. Bila sempit, fakta di kanan dilepas dari belakang. Rinciannya mengikuti [kontrak environment](INSTALLER_ENVIRONMENT_CONTRACT.md).
- Lebar 80 ke atas: daftar di kiri, garis pemisah, rincian di kanan. Rincian yang tidak muat dapat digulir dengan Tab lalu panah. Daftar panjang mengikuti kursor dan menyebut posisinya.
- Host diurutkan menurut abjad. Produk dalam satu host tampil di satu baris beserta versinya. Terdeteksi tidak berarti sudah diatur atau sehat.
- Panah atau `j`/`k` memindah kursor, Home dan End ke ujung, Space mencentang, Enter lanjut, Esc kembali, Ctrl+C berhenti. Mengubah ukuran jendela tidak menghapus pilihan.
- Data dari luar dibersihkan dari kode kendali terminal. Hanya baris yang berubah yang digambar ulang. Galat lengkap ada di log, bukan di layar.

Tangkapan layar bukan bukti pemasangan. Penerimaan memakai `scripts/tests/run_installer_acceptance.py` di terminal nyata.
