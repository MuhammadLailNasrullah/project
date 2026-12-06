@echo off
title SiKas Akurat - Server + Akses Luar Wi-Fi (HTTPS Tunnel)
echo ===================================================================
echo   Menjalankan Server SiKas Akurat + Link HTTPS Akses Luar Wi-Fi
echo   (Bisa diakses dari HP menggunakan Kuota 4G/5G di Luar Rumah)
echo ===================================================================
set AUTO_TUNNEL=1
node --no-warnings server.js
pause

