# BBM Armada — Versi Web Online (Vercel)

Aplikasi web pencatatan pengisian BBM armada yang siap di-deploy ke **Vercel** (statis, tanpa server lokal, tanpa dependensi build), mendukung:
- Input Driver (Nopol, tanggal pengisian otomatis, KM pengisian, BBM, biaya, foto).
- Penyimpanan foto ke **Google Drive** & sinkronisasi data ke **Google Sheets** melalui Google Apps Script (`public/Code.gs`), serta **Mode Browser Lokal (IndexedDB)** untuk uji coba langsung.
- Rekap pemakaian BBM per armada, grafik harian, dan download laporan **Excel (`.xlsx`)** langsung di browser (`public/xlsx.js`).

## Cara Deploy ke Vercel

1. **Via Antigravity Vercel Plugin**: Login ke akun Vercel Anda di Plugins Manager, lalu minta deploy folder `/Users/puji1515/.gemini/antigravity/scratch/bbm-armada-web`.
2. **Atau via Vercel Dashboard (Drag & Drop / Git)**:
   - Hubungkan repo atau upload folder `bbm-armada-web` di `vercel.com/new` (otomatis membaca `vercel.json` dengan `outputDirectory: "public"`).
3. **Hubungkan Google Drive & Google Sheets (untuk dipakai bersama tim driver)**:
   - Buka URL Vercel Anda -> masuk tab **Armada & Cloud Drive** -> ikuti panduan 3 menit untuk deploy `Code.gs` di `script.google.com`.
   - Setelah terhubung, klik **Salin Link Khusus Driver** untuk dibagikan ke WhatsApp driver.
