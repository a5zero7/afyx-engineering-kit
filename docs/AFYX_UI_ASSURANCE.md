# AFYX UI Assurance (AUA)

Pemeriksaan UI/UX deterministik di jalur Engineering Assurance: aturan sumber, kontrak desain proyek, integritas wiring, dan pemeriksaan runtime di browser milik sesi. Tidak memakai model, tidak mengubah berkas, dan tidak berjalan untuk tugas non-UI.

## Kapan berjalan

Host Bridge memakainya bila tugas memang tugas UI **dan** menyebut berkasnya, serta host mengotorisasi `afyx-security-auditor`.

```json
{"taskType":"ui-review","payload":{"paths":["src/Checkout.tsx","src/checkout.css"],"baselineRef":"HEAD"}}
```

| Keperluan | Masukan |
|---|---|
| Aturan sumber | `paths` (relatif terhadap workspace, maksimum 120) |
| Perbandingan wiring | `baselineRef` (revisi Git) atau `baseline` (`[{path, content}]`) |
| Perubahan yang disetujui | `authorizedChanges`: `[{kind, from, to}]` |
| Yang harus bertahan | `protectedInvariants`: `[{kind, value}]` |
| Versi Odoo | Dibaca dari `__manifest__.py`; `odooVersion` menggantikannya |
| Masukan lain yang memengaruhi hasil | `configPaths` (tema, token); perubahannya membatalkan bukti lama |

Matikan dengan `payload.enabled: false`, `uiAssurance: false` pada tugas, `AFYX_UI_ASSURANCE=0`, atau menonaktifkan komponen.

## Membaca hasil

| `classification` | Arti |
|---|---|
| `STRUCTURAL_FINDING` | Cacat yang terbukti dari struktur sumber |
| `ACCESSIBILITY_CONCERN` | Masalah aksesibilitas yang terbukti dari struktur sumber |
| `HEURISTIC_CANDIDATE` | Dugaan; perlu diperiksa sebelum diperbaiki |
| `AESTHETIC_ADVISORY` | Saran token atau istilah dari kontrak desain |

- Semua temuan berstatus `CANDIDATE` pada kontrak `AfyxAssurance/v1`; aturan statis tidak mengonfirmasi dirinya sendiri.
- `unresolved` memuat nilai dinamis yang tidak dapat diputuskan. Itu bukan cacat dan bukan kelulusan.
- `coverage.status` menjadi `INCOMPLETE` bila ada berkas yang tidak didukung (`.vue`, `.svelte`), terlalu besar, rusak, atau tidak terbaca.
- Bila hasil melebihi anggaran, baris paling ringan dilepas lebih dulu dan dihitung di `omitted`. `mandatoryOmitted: true` berarti ada temuan HIGH, temuan CRITICAL, atau perubahan wiring yang belum terkirim: ulangi dengan `paths` lebih sedikit.

### Wiring

| Klasifikasi | Arti |
|---|---|
| `VERIFIED_REGRESSION` | Fungsi yang dipanggil handler sudah tidak ada, token CSRF hilang dari form POST, method tombol Odoo hilang dari sumber model yang diberikan, atau invariant dilanggar |
| `STRUCTURAL_CANDIDATE` | Handler, argumen, route, field, validasi, API, props, test id, atau binding Odoo berubah tanpa persetujuan |
| `AMBIGUOUS` | Perubahan melibatkan ekspresi dinamis, spread, atau penggantian nama |
| `AUTHORIZED_CHANGE` | Cocok dengan `authorizedChanges` |
| `UNSUPPORTED` | Bahasa berkas tidak didukung |

`NO_STRUCTURAL_DIFFERENCE` bukan klaim bahwa perilakunya setara. Render bersyarat, target impor di luar scope, dan otorisasi server tidak dibuktikan; menyembunyikan tombol tidak menggantikan pemeriksaan hak akses di backend. Persetujuan tidak dapat membatalkan `VERIFIED_REGRESSION`.

## Kontrak desain

Opsional, di `afyx-design.json` pada akar workspace.

```json
{
  "contract": "AfyxDesignContract/v1",
  "tokens": { "color": { "danger": "#b42318" } },
  "components": { "IconButton": { "kind": "control", "nameProps": ["label"] } },
  "accessibility": { "minTargetPx": 44 },
  "terminology": [{ "avoid": "Login", "prefer": "Masuk" }],
  "exceptions": [{ "ruleId": "UI-TOKEN-01", "path": "src/promo.css", "reason": "Warna kampanye",
    "approvedBy": "Owner", "digest": "<sha256 baris tanpa spasi tepi>", "expires": "2027-03-01" }]
}
```

Pengecualian hanya berlaku untuk aturan estetika dan performa. Pengecualian untuk aturan fungsional, keamanan, aksesibilitas, atau kompatibilitas ditolak dan dilaporkan di `design.rejectedExceptions`. Temuan yang dikecualikan tetap terlihat di `waived`. Mengubah barisnya mengakhiri pengecualian.

## Pemeriksaan runtime

Memerlukan Browser DevTools yang sudah diaktifkan host. Laporan sumber hanya menyarankannya; browser tidak dibuka otomatis.

```json
{"action":"inspectUi","options":{"checks":["names","contrast","targets","actionability","overflow","keyboard","responsive"]}}
```

- Tanpa `checks`: `names`, `contrast`, `targets`, `actionability`, `overflow`. `keyboard` menekan Tab sungguhan sehingga handler fokus halaman ikut berjalan; `responsive` mengubah viewport sementara lalu memulihkannya; `performance` melaporkan satu pengukuran lab tanpa vonis.
- Batas: 5.000 elemen, 100 kontrol (maksimum 250), 15 detik (maksimum 60), 25 isu per pemeriksaan dengan jumlah total.
- Hanya frame utama. Frame anak dilaporkan `NOT_TESTED`; shadow root tertutup tidak terlihat.
- Nilai form, teks halaman, dan isi nama aksesibel tidak dikembalikan.
- Kontras di atas gambar, gradien, atau efek transparansi menjadi `UNRESOLVED`.
- Hasilnya pengukuran, bukan klaim kesesuaian WCAG (`wcagConformance: "NOT_CLAIMED"`).

## Batas aturan sumber

- Aturan menilai satu berkas. Handler yang diimpor dan gaya dari berkas lain dilaporkan `unresolved` atau tidak dinilai.
- `<attribute name="attrs">` pada view turunan Odoo dan markup di dalam string JavaScript tidak diperiksa.
- Komponen kustom hanya dinilai bila dipetakan di kontrak desain.

Daftar aturan ada di [`afyx-ui-rules.mjs`](../scripts/afyx-ui-rules.mjs). Mengubah aturan atau versinya membatalkan bukti yang tersimpan.
