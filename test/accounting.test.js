const { test } = require('node:test');
const assert = require('node:assert/strict');
const { URL } = require('node:url');
const { createDatabase } = require('../src/db');
const { generateFinancialReportPdf } = require('../src/pdf');
const { extractPublicHttpsUrl, getTunnelStatus } = require('../src/tunnel');
const {
  isPrivateOrLocalIp,
  isTunnelRequest,
  getRealClientIp,
  inspectRequest,
  inspectPayloadForThreats,
  createSessionToken,
  verifySessionToken,
  recordAuthFailure,
  checkAuthLockout,
  clearAuthFailures
} = require('../src/security');

test('Buku Kas Umum, Multi-Akun, Transfer & Rekonsiliasi bekerja secara akurat 100%', () => {
  const store = createDatabase(':memory:');
  store.resetAllTransactions();

  const accounts = store.getAccounts();
  assert.ok(accounts.length >= 4, 'Harus memiliki minimal 4 akun default');

  const kasTunai = accounts[0];
  const bankBca = accounts[1];
  const eWallet = accounts[2];
  const tabungan = accounts[3];

  const totalInitial =
    kasTunai.initial_balance +
    bankBca.initial_balance +
    eWallet.initial_balance +
    tabungan.initial_balance;
  assert.equal(totalInitial, 9250000);

  store.createTransaction({
    type: 'IN',
    account_id: bankBca.id,
    amount: 5000000,
    tx_date: '2026-10-01',
    tx_time: '09:00',
    description: 'Gaji Oktober'
  });

  store.createTransaction({
    type: 'OUT',
    account_id: kasTunai.id,
    amount: 50000,
    tx_date: '2026-10-02',
    tx_time: '12:00',
    description: 'Makan Siang'
  });

  const transferRes = store.createTransfer({
    from_account_id: bankBca.id,
    to_account_id: kasTunai.id,
    amount: 1000000,
    tx_date: '2026-10-05',
    tx_time: '15:00',
    description: 'Tarik Tunai ATM'
  });
  assert.ok(transferRes.out_tx.id && transferRes.in_tx.id);

  const updatedAccounts = store.getAccounts();
  const accKas = updatedAccounts.find((a) => a.id === kasTunai.id);
  const accBca = updatedAccounts.find((a) => a.id === bankBca.id);

  assert.equal(accKas.current_balance, 1450000);
  assert.equal(accBca.current_balance, 7500000);

  const fullReport = store.getLedgerReport({});
  assert.equal(fullReport.summary.opening_balance, 9250000);
  assert.equal(fullReport.summary.pure_income, 5000000);
  assert.equal(fullReport.summary.pure_expense, 50000);
  assert.equal(fullReport.summary.transfer_in, 1000000);
  assert.equal(fullReport.summary.transfer_out, 1000000);
  assert.equal(fullReport.summary.closing_balance, 14200000);
  assert.equal(fullReport.summary.is_balanced_verified, true);

  const periodReport = store.getLedgerReport({
    start_date: '2026-10-03',
    end_date: '2026-10-10'
  });
  assert.equal(periodReport.summary.pre_period_mutation, 4950000);
  assert.equal(periodReport.summary.opening_balance, 14200000);
  assert.equal(periodReport.summary.closing_balance, 14200000);

  const reconRes = store.createReconciliation({
    account_id: kasTunai.id,
    recon_date: '2026-10-06',
    actual_balance: 1435000,
    auto_adjust: true,
    notes: 'Lupa catat parkir & fotokopi'
  });

  assert.equal(reconRes.reconciliation.system_balance, 1450000);
  assert.equal(reconRes.reconciliation.actual_balance, 1435000);
  assert.equal(reconRes.reconciliation.difference, -15000);
  assert.equal(reconRes.reconciliation.status, 'ADJUSTED');
  assert.equal(reconRes.updated_account.current_balance, 1435000);
});

test('Database utama dan laporan terintegrasi terinisialisasi dengan benar', () => {
  const { store } = require('../server');
  const accounts = store.getAccounts();
  const categories = store.getCategories();
  const report = store.getLedgerReport({});

  assert.ok(accounts.length >= 4);
  assert.ok(categories.length >= 15);
  assert.equal(report.summary.is_balanced_verified, true);
  assert.equal(
    report.summary.opening_balance + report.summary.total_debit - report.summary.total_credit,
    report.summary.closing_balance
  );
});

test('Proteksi PIN Privasi (PBKDF2), Token Sesi HMAC & Anti-Brute-Force bekerja akurat', () => {
  const store = createDatabase(':memory:');
  assert.equal(store.getPinStatus().enabled, false);
  assert.equal(store.verifyAccessPin(''), true);

  store.setAccessPin({ new_pin: '123456' });
  assert.equal(store.getPinStatus().enabled, true);
  assert.equal(store.verifyAccessPin('wrong'), false);
  assert.equal(store.verifyAccessPin('123456'), true);

  const pinHash = store.getPinHash();
  const token = createSessionToken(pinHash);
  assert.equal(verifySessionToken(token, pinHash), true);
  assert.equal(verifySessionToken(token + 'tampered', pinHash), false);

  const testIp = '192.168.0.250';
  clearAuthFailures(testIp);
  for (let i = 0; i < 5; i++) {
    recordAuthFailure(testIp);
  }
  const lockState = checkAuthLockout(testIp);
  assert.equal(lockState.locked, true);
  assert.ok(lockState.remainingSeconds > 0);
  clearAuthFailures(testIp);
});

test('WAF memblokir ekstensi berbahaya, skrip injeksi, SQL Injection & IP publik', () => {
  const store = createDatabase(':memory:');
  const accounts = store.getAccounts();

  // 1. Blokir akses ekstensi .php / .env / .sqlite
  const phpPath = '/index' + '.php';
  const phpReq = { url: phpPath, socket: { remoteAddress: '192.168.0.10' } };
  const phpCheck = inspectRequest(phpReq, new URL('http://localhost' + phpPath));
  assert.equal(phpCheck.blocked, true);

  const envReq = { url: '/.env', socket: { remoteAddress: '192.168.0.10' } };
  assert.equal(inspectRequest(envReq, new URL('http://localhost/.env')).blocked, true);

  // 2. Blokir tag skrip / eksekusi fungsi
  const tagSample = '<' + '?php' + ' echo 1; ?>';
  assert.equal(inspectPayloadForThreats(tagSample), 'PHP2SHELL_WEBSHELL');

  // 3. Blokir payload SQL Injection (SQLi)
  const sqliSample = "1' OR " + "'1'='1";
  assert.equal(inspectPayloadForThreats(sqliSample), 'SQL_INJECTION');
  assert.equal(
    inspectPayloadForThreats('UNION SELECT name FROM sqlite_master'),
    'SQL_INJECTION'
  );
  assert.throws(() => {
    store.createTransaction({
      type: 'IN',
      account_id: accounts[0].id,
      amount: 50000,
      tx_date: '2026-10-10',
      description: 'DROP ' + 'TABLE transactions'
    });
  }, /ditolak oleh sistem proteksi keamanan/);

  // 4. Blokir XSS & Path Traversal
  assert.equal(
    inspectPayloadForThreats('<' + 'script>alert(1)</script>'),
    'XSS_SCRIPT_INJECTION'
  );
  assert.equal(
    inspectPayloadForThreats('..' + '/../config'),
    'PATH_TRAVERSAL_LFI'
  );

  // 5. Isolasi IP Jaringan Lokal vs Publik
  assert.equal(isPrivateOrLocalIp('127.0.0.1'), true);
  assert.equal(isPrivateOrLocalIp('::ffff:192.168.0.198'), true);
  assert.equal(isPrivateOrLocalIp('10.0.0.15'), true);
  assert.equal(isPrivateOrLocalIp('8.8.8.8'), false);
  assert.equal(isPrivateOrLocalIp('203.0.113.99'), false);
});

test('Export PDF Per Bulan & Per Tahun serta Rekap 12 Bulan bekerja akurat', () => {
  const store = createDatabase(':memory:');
  const accounts = store.getAccounts();
  const report = store.getLedgerReport({
    start_date: '2026-01-01',
    end_date: '2026-12-31'
  });
  const yearlyRecap = store.getYearlyMonthlyRecap(2026, 'ALL');

  assert.equal(yearlyRecap.year, 2026);
  assert.equal(yearlyRecap.months.length, 12);
  assert.equal(yearlyRecap.months[0].month_name, 'Januari');
  assert.equal(yearlyRecap.months[11].month_name, 'Desember');

  // Test PDF Bulanan
  const monthlyPdfBuffer = generateFinancialReportPdf({
    report,
    accounts,
    yearlyRecap: null,
    meta: {
      report_mode: 'MONTHLY',
      period_title: 'LAPORAN KAS BULANAN — OKTOBER 2026',
      account_label: 'Semua Akun Kas & Bank (Konsolidasi)',
      owner_name: 'Kas Pribadi & Operasional',
      signer_name: 'Pemegang Kas'
    }
  });
  assert.ok(Buffer.isBuffer(monthlyPdfBuffer));
  assert.ok(monthlyPdfBuffer.length > 1000);
  assert.equal(monthlyPdfBuffer.subarray(0, 8).toString('ascii'), '%PDF-1.4');

  // Test PDF Tahunan (dengan tabel rekapitulasi 12 bulan)
  const yearlyPdfBuffer = generateFinancialReportPdf({
    report,
    accounts,
    yearlyRecap,
    meta: {
      report_mode: 'YEARLY',
      period_title: 'LAPORAN KAS TAHUNAN — TAHUN 2026',
      account_label: 'Semua Akun Kas & Bank (Konsolidasi)',
      owner_name: 'Kas Pribadi & Operasional',
      signer_name: 'Pemegang Kas'
    }
  });
  assert.ok(Buffer.isBuffer(yearlyPdfBuffer));
  assert.ok(yearlyPdfBuffer.length > monthlyPdfBuffer.length);
  assert.equal(yearlyPdfBuffer.subarray(0, 8).toString('ascii'), '%PDF-1.4');
});

test('Fitur Clear Data: Hapus Data Salah & Clear > 1 Bulan (Tutup Buku Otomatis) menjaga akurasi saldo', () => {
  const store = createDatabase(':memory:');
  store.resetAllTransactions();
  const kasTunai = store.getAccounts()[0]; // initial_balance: 1.500.000

  // 1. Buat transaksi lama (> 2 bulan lalu: 2025-01-10) sebesar +500.000
  store.createTransaction({
    type: 'IN',
    account_id: kasTunai.id,
    amount: 500000,
    tx_date: '2025-01-10',
    tx_time: '09:00',
    description: 'Pemasukan Lama Januari 2025'
  });

  // 2. Buat transaksi bulan ini (hari ini) sebesar +200.000
  const todayIso = new Date().toISOString().slice(0, 10);
  store.createTransaction({
    type: 'IN',
    account_id: kasTunai.id,
    amount: 200000,
    tx_date: todayIso,
    tx_time: '10:00',
    description: 'Pemasukan Hari Ini Valid'
  });

  // 3. Buat transaksi SALAH INPUT hari ini sebesar -300.000
  const wrongTx = store.createTransaction({
    type: 'OUT',
    account_id: kasTunai.id,
    amount: 300000,
    tx_date: todayIso,
    tx_time: '11:00',
    description: 'Salah Input Pengeluaran'
  });

  // Saldo saat ini: 500.000 + 500.000 + 200.000 - 300.000 = 900.000
  assert.equal(store.getAccounts()[0].current_balance, 900000);

  // A. Hapus data yang salah (SELECTED_IDS, rollover_balance: false)
  const clearWrongRes = store.clearTransactions({
    mode: 'SELECTED_IDS',
    ids: [wrongTx.id],
    rollover_balance: false
  });
  assert.equal(clearWrongRes.cleared_count, 1);

  // Saldo harus kembali naik +300.000 menjadi 1.200.000 karena pengeluaran salah dibatalkan
  const balanceAfterWrongClear = store.getAccounts()[0].current_balance;
  assert.equal(balanceAfterWrongClear, 1200000);

  // B. Clear data yang sudah melewati 1 bulan (OLDER_THAN_1_MONTH, rollover_balance: true)
  const clearOldRes = store.clearTransactions({
    mode: 'OLDER_THAN_1_MONTH',
    rollover_balance: true
  });
  assert.equal(clearOldRes.cleared_count, 1);
  assert.equal(clearOldRes.rolled_over, true);

  // Pastikan transaksi lama sudah terhapus dari daftar BKU, namun saldo akhir TETAP 1.200.000!
  const accAfterOldClear = store.getAccounts()[0];
  assert.equal(accAfterOldClear.initial_balance, 1000000); // 500.000 + 500.000 digulung ke saldo awal
  assert.equal(accAfterOldClear.current_balance, 1200000); // Saldo saat ini 100% akurat tidak berubah

  const remainingReport = store.getLedgerReport({});
  assert.equal(remainingReport.transactions.length, 1);
  assert.equal(remainingReport.transactions[0].description, 'Pemasukan Hari Ini Valid');
  assert.equal(remainingReport.summary.is_balanced_verified, true);
});

test('Fitur Akses Luar Wi-Fi (HTTPS Tunnel & Tailscale VPN) bekerja aman dengan deteksi IP Asli', () => {
  // 1. Deteksi URL HTTPS Tunnel dari output SSH
  const sampleOut = 'authenticated as anonymous user\nhttps://sikas-abc123.lhr.life tunneled with tls termination';
  assert.equal(extractPublicHttpsUrl(sampleOut), 'https://sikas-abc123.lhr.life');
  assert.equal(getTunnelStatus().status, 'STOPPED');

  // 2. Dukungan IP Tailscale VPN (100.64.0.0/10)
  assert.equal(isPrivateOrLocalIp('100.101.102.103'), true);
  assert.equal(isPrivateOrLocalIp('100.200.1.1'), false);

  // 3. Deteksi Request Tunnel & Ekstraksi IP Pengunjung Asli untuk Anti-Brute-Force
  const fakeTunnelReq = {
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: 'sikas-abc123.lhr.life',
      'x-forwarded-for': '114.122.45.67, 127.0.0.1'
    }
  };
  assert.equal(isTunnelRequest(fakeTunnelReq), true);
  assert.equal(getRealClientIp(fakeTunnelReq), '114.122.45.67');
});


