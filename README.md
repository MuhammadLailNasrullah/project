# SiKas Akurat — Aplikasi Pembukuan & Laporan Keuangan

**SiKas Akurat** adalah aplikasi web pembukuan kas keuangan pribadi dan harian berbasis **Node.js** dengan database **SQLite** bawaan (`node:sqlite`), tanpa dependensi eksternal (`zero dependencies`). Aplikasi ini dirancang responsif untuk PC maupun Handphone (PWA) serta dilengkapi proteksi keamanan berlapis.

## Fitur Utama

- **Buku Kas Umum (BKU) & Multi-Akun**
  - Pencatatan kas masuk, kas keluar, dan mutasi/transfer antar akun (Kas Tunai, Rekening Bank, E-Wallet, Tabungan).
  - Perhitungan saldo berjalan otomatis dan terverifikasi.
  - Manajemen kategori pemasukan/pengeluaran serta rekonsiliasi saldo.
- **Laporan Keuangan Terintegrasi & Export PDF**
  - Laporan periode harian, bulanan, tahunan (lengkap dengan rekapitulasi 12 bulan), maupun rentang tanggal kustom.
  - Generator dokumen **PDF A4** murni tanpa library eksternal (`src/pdf.js`), siap unduh langsung dari PC maupun HP.
- **Clear Data & Tutup Buku Otomatis**
  - Hapus transaksi yang salah input (terpilih atau berdasarkan rentang tanggal & akun).
  - Bersihkan transaksi yang sudah melewati 1 bulan dengan opsi *rollover* saldo otomatis agar saldo akhir tetap akurat.
- **Ramah Handphone (PWA) & Akses Jarak Jauh**
  - Navigasi bawah khusus layar HP, tampilan kartu transaksi, *keypad* angka otomatis, dan dukungan *Add to Home Screen*.
  - Akses via Wi-Fi/LAN lokal maupun dari luar rumah (4G/5G) menggunakan **HTTPS Tunnel** bawaan (`src/tunnel.js`) atau **Tailscale VPN**.
- **Keamanan Berlapis**
  - Kunci **PIN Privasi** dengan hash `PBKDF2-HMAC-SHA512` dan token sesi `HMAC-SHA256`.
  - *Anti-Brute-Force* (blokir otomatis 5 menit setelah 5 kali salah PIN).
  - WAF anti-SQL Injection, anti-XSS, anti-WebShell/RCE, isolasi jaringan lokal, serta whitelist file statis ketat.

## Persyaratan

- **Node.js** versi `22.5.0` atau lebih baru (menggunakan modul bawaan `node:sqlite`).
- Tidak perlu `npm install` (tanpa dependensi pihak ketiga).

## Cara Menjalankan

### 1. Lewat Terminal
```bash
npm start
```
Atau langsung dengan Node.js:
```bash
node --no-warnings server.js
```
Buka browser lalu akses: **`http://localhost:3000`**

### 2. Lewat Shortcut Windows (1-Klik)
- **Akses PC & Wi-Fi Lokal:** Klik dua kali `jalankan-server.bat`.
- **Akses dari Luar Rumah (4G/5G via HTTPS Tunnel):** Klik dua kali `jalankan-akses-luar.bat` (aktifkan PIN Privasi di menu **Keamanan** agar akses tetap terlindungi).

## Menjalankan Unit Test

```bash
npm test
```

## Struktur Proyek

```text
├── server.js                  # HTTP server, REST API & keamanan jaringan
├── package.json               # Konfigurasi proyek & script npm
├── jalankan-server.bat        # Launcher server lokal (Windows)
├── jalankan-akses-luar.bat    # Launcher server + HTTPS Tunnel (Windows)
├── src/
│   ├── db.js                  # Database SQLite, BKU, rekap tahunan & tutup buku
│   ├── pdf.js                 # Generator PDF A4 (laporan bulanan/tahunan/kustom)
│   ├── security.js            # WAF, PBKDF2 PIN, HMAC session & anti-brute-force
│   └── tunnel.js              # Modul HTTPS Tunnel otomatis via OpenSSH
├── public/
│   ├── index.html             # Antarmuka utama (PC & Mobile)
│   ├── app.js                 # Logika frontend & integrasi API
│   ├── styles.css             # Styling responsif
│   ├── manifest.json          # Konfigurasi PWA
│   ├── sw.js                  # Service Worker PWA
│   └── icon.svg               # Ikon aplikasi
└── test/
    └── accounting.test.js     # Suite pengujian akuntansi, PDF & keamanan
```

> **Catatan Privasi:** Folder `database/` (tempat file `kas_keuangan.sqlite` disimpan) secara otomatis dibuat saat aplikasi pertama kali dijalankan dan dikecualikan di `.gitignore` agar data keuangan pribadi tidak ikut ter-push ke repository.
