const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { URL } = require('node:url');
const { createDatabase } = require('./src/db');
const { generateFinancialReportPdf } = require('./src/pdf');
const { startTunnel, stopTunnel, getTunnelStatus } = require('./src/tunnel');
const {
  isPrivateOrLocalIp,
  isTunnelRequest,
  getRealClientIp,
  checkRateLimit,
  checkAuthLockout,
  recordAuthFailure,
  clearAuthFailures,
  inspectRequest,
  createSessionToken,
  verifySessionToken,
  getSecurityHeaders,
  getSecurityEvents
} = require('./src/security');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

const store = createDatabase();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

// Whitelist ketat untuk file statis (mencegah Path Traversal / LFI / WebShell upload execution)
const ALLOWED_STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/app.js', 'app.js'],
  ['/manifest.json', 'manifest.json'],
  ['/sw.js', 'sw.js'],
  ['/icon.svg', 'icon.svg']
]);

function getLocalNetworkUrls(port = PORT) {
  const interfaces = os.networkInterfaces();
  const urls = [];
  for (const [name, list] of Object.entries(interfaces)) {
    if (!Array.isArray(list)) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push({
          interface: name,
          ip: iface.address,
          url: `http://${iface.address}:${port}`
        });
      }
    }
  }
  return urls;
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(
    statusCode,
    getSecurityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...extraHeaders
    })
  );
  res.end(body);
}

function parseJsonBody(req, parsedUrl) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      // Batasi ukuran body maksimal 256 KB untuk mencegah Memory Exhaustion / DoS
      if (raw.length > 256 * 1024) {
        req.destroy();
        reject(new Error('Ukuran payload melebihi batas keamanan (Maks 256 KB).'));
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      // Periksa payload terhadap ancaman php2shell, SQLi, XSS, RCE, Prototype Pollution
      const check = inspectRequest(req, parsedUrl, raw);
      if (check.blocked) {
        return reject(new Error(check.reason));
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          delete parsed.__proto__;
          delete parsed.constructor;
          delete parsed.prototype;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Format JSON tidak valid.'));
      }
    });
    req.on('error', reject);
  });
}

function isRequestAuthorized(req) {
  const pinStatus = store.getPinStatus();
  if (!pinStatus.enabled) return true;

  const pinHash = store.getPinHash();
  const sessionToken = req.headers['x-session-token'] || '';
  if (sessionToken && verifySessionToken(sessionToken, pinHash)) {
    return true;
  }

  const clientPin = req.headers['x-access-pin'] || '';
  if (clientPin && store.verifyAccessPin(clientPin)) {
    return true;
  }

  return false;
}

async function handleApi(req, res, parsedUrl, clientIp) {
  const pathname = parsedUrl.pathname;
  const method = req.method;

  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(method)) {
    return sendJson(res, 405, { ok: false, error: 'Metode HTTP tidak diizinkan.' });
  }

  try {
    // Public Auth Endpoints (before PIN gate)
    if (method === 'GET' && pathname === '/api/auth/status') {
      const pinStatus = store.getPinStatus();
      return sendJson(res, 200, {
        ok: true,
        pin_enabled: pinStatus.enabled,
        authorized: isRequestAuthorized(req)
      });
    }

    if (method === 'POST' && pathname === '/api/auth/verify') {
      const lockout = checkAuthLockout(clientIp);
      if (lockout.locked) {
        return sendJson(res, 429, {
          ok: false,
          error: `Terlalu banyak percobaan PIN salah. Silakan tunggu ${lockout.remainingSeconds} detik.`
        });
      }

      const body = await parseJsonBody(req, parsedUrl);
      const valid = store.verifyAccessPin(body.pin);
      if (!valid) {
        recordAuthFailure(clientIp);
        return sendJson(res, 401, { ok: false, error: 'PIN Keamanan salah. Akses ditolak.' });
      }

      clearAuthFailures(clientIp);
      const sessionToken = createSessionToken(store.getPinHash());
      return sendJson(res, 200, {
        ok: true,
        authorized: true,
        session_token: sessionToken
      });
    }

    // Enforce PIN Gate if PIN is enabled
    if (!isRequestAuthorized(req)) {
      return sendJson(res, 401, {
        ok: false,
        pin_required: true,
        error: 'Aplikasi dikunci dengan PIN Pribadi. Masukkan PIN Anda.'
      });
    }

    if (method === 'POST' && pathname === '/api/auth/pin') {
      const body = await parseJsonBody(req, parsedUrl);
      const result = store.setAccessPin(body);
      const sessionToken = result.enabled ? createSessionToken(store.getPinHash()) : '';
      return sendJson(res, 200, {
        ok: true,
        ...result,
        session_token: sessionToken
      });
    }

    // Security Audit Status Endpoint
    if (method === 'GET' && pathname === '/api/security/status') {
      return sendJson(res, 200, {
        ok: true,
        security: {
          waf_active: true,
          sqli_protection: 'Prepared Statements + Strict Input Validation',
          webshell_protection: 'Blocked PHP/Shell/Exec Extensions + Deep Payload Inspection',
          network_isolation: 'Private LAN & Localhost Only',
          pin_encryption: 'PBKDF2-HMAC-SHA512 (100.000 Iterasi) + HMAC Session Token',
          pin_enabled: store.getPinStatus().enabled,
          blocked_events: getSecurityEvents()
        }
      });
    }

    // GET /api/bootstrap
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const filters = Object.fromEntries(parsedUrl.searchParams.entries());
      const pinStatus = store.getPinStatus();
      const targetYear = filters.start_date
        ? Number(filters.start_date.slice(0, 4))
        : new Date().getFullYear();
      return sendJson(res, 200, {
        ok: true,
        pin_enabled: pinStatus.enabled,
        network: {
          port: PORT,
          host: HOST,
          lan_urls: getLocalNetworkUrls(PORT),
          tunnel: getTunnelStatus()
        },
        security_summary: {
          waf_active: true,
          blocked_count: getSecurityEvents().length
        },
        accounts: store.getAccounts(),
        categories: store.getCategories(),
        report: store.getLedgerReport(filters),
        yearly_recap: store.getYearlyMonthlyRecap(targetYear, filters.account_id),
        reconciliations: store.getReconciliations()
      });
    }

    // GET /api/network
    if (method === 'GET' && pathname === '/api/network') {
      return sendJson(res, 200, {
        ok: true,
        port: PORT,
        host: HOST,
        lan_urls: getLocalNetworkUrls(PORT),
        tunnel: getTunnelStatus()
      });
    }

    // Tunnel Remote Access Endpoints (Akses dari luar Wi-Fi)
    if (method === 'GET' && pathname === '/api/tunnel/status') {
      return sendJson(res, 200, {
        ok: true,
        pin_enabled: store.getPinStatus().enabled,
        tunnel: getTunnelStatus()
      });
    }

    if (method === 'POST' && pathname === '/api/tunnel/start') {
      const body = await parseJsonBody(req, parsedUrl);
      let sessionToken = '';
      if (!store.getPinStatus().enabled && body.new_pin && String(body.new_pin).trim().length >= 4) {
        store.setAccessPin({ new_pin: String(body.new_pin).trim() });
        sessionToken = createSessionToken(store.getPinHash());
      }
      const provider = body.provider === 'pinggy' ? 'pinggy' : 'localhost.run';
      const tunnel = await startTunnel(PORT, provider);
      return sendJson(res, 200, {
        ok: true,
        pin_enabled: store.getPinStatus().enabled,
        session_token: sessionToken || undefined,
        tunnel
      });
    }

    if (method === 'POST' && pathname === '/api/tunnel/stop') {
      const tunnel = stopTunnel();
      return sendJson(res, 200, {
        ok: true,
        tunnel
      });
    }

    // GET /api/report
    if (method === 'GET' && pathname === '/api/report') {
      const filters = Object.fromEntries(parsedUrl.searchParams.entries());
      const targetYear = filters.year
        ? Number(filters.year)
        : filters.start_date
        ? Number(filters.start_date.slice(0, 4))
        : new Date().getFullYear();
      return sendJson(res, 200, {
        ok: true,
        accounts: store.getAccounts(),
        report: store.getLedgerReport(filters),
        yearly_recap: store.getYearlyMonthlyRecap(targetYear, filters.account_id)
      });
    }

    // GET /api/report/pdf (Ekspor PDF Laporan Bulanan, Tahunan & Periode Kustom)
    if (method === 'GET' && pathname === '/api/report/pdf') {
      const q = Object.fromEntries(parsedUrl.searchParams.entries());
      const mode = String(q.mode || 'custom').toUpperCase(); // 'MONTHLY' | 'YEARLY' | 'CUSTOM'
      const accountId = q.account_id ? Number(q.account_id) : null;
      const ownerName = q.owner || 'Pembukuan Keuangan Pribadi & Harian';
      const signerName = q.signer || 'Pengelola Kas';

      let startDate = q.start_date || '';
      let endDate = q.end_date || '';
      let periodLabel = 'Semua Waktu';
      let filename = `Laporan_Kas_${new Date().toISOString().slice(0, 10)}.pdf`;
      let yearlyRecap = null;

      const monthNames = [
        'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
        'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
      ];

      if (mode === 'MONTHLY') {
        const ym = String(q.month || new Date().toISOString().slice(0, 7)).trim();
        const [yyStr, mmStr] = ym.split('-');
        const yy = Number(yyStr);
        const mm = Number(mmStr);
        const lastDay = new Date(yy, mm, 0).getDate();
        startDate = `${yy}-${String(mm).padStart(2, '0')}-01`;
        endDate = `${yy}-${String(mm).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        periodLabel = `Bulan ${monthNames[mm - 1] || mmStr} ${yy}`;
        filename = `Laporan_Kas_Bulanan_${yy}_${String(mm).padStart(2, '0')}.pdf`;
      } else if (mode === 'YEARLY') {
        const yy = Number(q.year || new Date().getFullYear());
        startDate = `${yy}-01-01`;
        endDate = `${yy}-12-31`;
        periodLabel = `Tahun Anggaran ${yy} (Januari - Desember ${yy})`;
        filename = `Laporan_Kas_Tahunan_${yy}.pdf`;
        yearlyRecap = store.getYearlyMonthlyRecap(yy, accountId);
      } else {
        if (startDate || endDate) {
          periodLabel = `${startDate || 'Awal'} s/d ${endDate || 'Sekarang'}`;
        }
        if (startDate && endDate && startDate.slice(0, 4) === endDate.slice(0, 4) && startDate.endsWith('-01-01') && endDate.endsWith('-12-31')) {
          const yy = Number(startDate.slice(0, 4));
          yearlyRecap = store.getYearlyMonthlyRecap(yy, accountId);
        }
      }

      const reportData = store.getLedgerReport({
        account_id: accountId,
        start_date: startDate,
        end_date: endDate,
        type: q.type || '',
        category_id: q.category_id || '',
        search: q.search || ''
      });

      const accObj = accountId ? store.getAccountById(accountId) : null;
      const accountScopeName = accObj
        ? `${accObj.code} - ${accObj.name}`
        : 'Semua Akun Kas, Bank & E-Wallet (Gabungan)';

      const pdfBuffer = generateFinancialReportPdf({
        reportType: mode,
        periodLabel,
        ownerName,
        signerName,
        accountScopeName,
        report: reportData,
        yearlyRecap
      });

      res.writeHead(
        200,
        getSecurityHeaders({
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': String(pdfBuffer.length),
          'Cache-Control': 'no-store'
        })
      );
      return res.end(pdfBuffer);
    }

    // POST /api/transactions/clear (Clear data salah atau data yang sudah > 1 bulan)
    if (method === 'POST' && pathname === '/api/transactions/clear') {
      const body = await parseJsonBody(req, parsedUrl);
      const result = store.clearTransactions(body);
      return sendJson(res, 200, {
        ok: true,
        ...result,
        accounts: store.getAccounts()
      });
    }

    // Accounts endpoints
    if (method === 'GET' && pathname === '/api/accounts') {
      return sendJson(res, 200, { ok: true, accounts: store.getAccounts() });
    }
    if (method === 'POST' && pathname === '/api/accounts') {
      const body = await parseJsonBody(req, parsedUrl);
      const account = store.createAccount(body);
      return sendJson(res, 201, { ok: true, account, accounts: store.getAccounts() });
    }
    if (pathname.startsWith('/api/accounts/')) {
      const id = Number(pathname.split('/').pop());
      if (method === 'PUT') {
        const body = await parseJsonBody(req, parsedUrl);
        const account = store.updateAccount(id, body);
        return sendJson(res, 200, { ok: true, account, accounts: store.getAccounts() });
      }
      if (method === 'DELETE') {
        const result = store.deleteAccount(id);
        return sendJson(res, 200, { ok: true, ...result, accounts: store.getAccounts() });
      }
    }

    // Categories endpoints
    if (method === 'GET' && pathname === '/api/categories') {
      const type = parsedUrl.searchParams.get('type');
      return sendJson(res, 200, { ok: true, categories: store.getCategories(type) });
    }
    if (method === 'POST' && pathname === '/api/categories') {
      const body = await parseJsonBody(req, parsedUrl);
      const category = store.createCategory(body);
      return sendJson(res, 201, { ok: true, category, categories: store.getCategories() });
    }
    if (pathname.startsWith('/api/categories/') && method === 'DELETE') {
      const id = Number(pathname.split('/').pop());
      const result = store.deleteCategory(id);
      return sendJson(res, 200, { ok: true, ...result, categories: store.getCategories() });
    }

    // Transactions endpoints
    if (method === 'POST' && pathname === '/api/transactions') {
      const body = await parseJsonBody(req, parsedUrl);
      const transaction = store.createTransaction(body);
      return sendJson(res, 201, {
        ok: true,
        transaction,
        accounts: store.getAccounts()
      });
    }
    if (pathname.startsWith('/api/transactions/')) {
      const id = Number(pathname.split('/').pop());
      if (method === 'PUT') {
        const body = await parseJsonBody(req, parsedUrl);
        const transaction = store.updateTransaction(id, body);
        return sendJson(res, 200, {
          ok: true,
          transaction,
          accounts: store.getAccounts()
        });
      }
      if (method === 'DELETE') {
        const result = store.deleteTransaction(id);
        return sendJson(res, 200, {
          ok: true,
          ...result,
          accounts: store.getAccounts()
        });
      }
    }

    // Transfers endpoint
    if (method === 'POST' && pathname === '/api/transfers') {
      const body = await parseJsonBody(req, parsedUrl);
      const transfer = store.createTransfer(body);
      return sendJson(res, 201, {
        ok: true,
        transfer,
        accounts: store.getAccounts()
      });
    }

    // Reconciliations endpoints
    if (method === 'GET' && pathname === '/api/reconciliations') {
      const accountId = parsedUrl.searchParams.get('account_id');
      return sendJson(res, 200, {
        ok: true,
        reconciliations: store.getReconciliations(accountId)
      });
    }
    if (method === 'POST' && pathname === '/api/reconciliations') {
      const body = await parseJsonBody(req, parsedUrl);
      const result = store.createReconciliation(body);
      return sendJson(res, 201, {
        ok: true,
        ...result,
        accounts: store.getAccounts(),
        reconciliations: store.getReconciliations()
      });
    }

    // Demo & Reset endpoints
    if (method === 'POST' && pathname === '/api/demo/reset') {
      store.resetAllTransactions();
      return sendJson(res, 200, {
        ok: true,
        accounts: store.getAccounts(),
        reconciliations: store.getReconciliations()
      });
    }
    if (method === 'POST' && pathname === '/api/demo/seed') {
      store.seedDemoTransactions();
      return sendJson(res, 200, {
        ok: true,
        accounts: store.getAccounts(),
        reconciliations: store.getReconciliations()
      });
    }

    return sendJson(res, 404, { ok: false, error: 'Endpoint API tidak ditemukan.' });
  } catch (err) {
    return sendJson(res, 400, {
      ok: false,
      error: err.message || 'Terjadi kesalahan pada server.'
    });
  }
}

const server = http.createServer(async (req, res) => {
  const socketIp = req.socket?.remoteAddress || '127.0.0.1';
  const clientIp = getRealClientIp(req);

  // 1. Isolasi Jaringan: Hanya izinkan Localhost (termasuk Reverse SSH Tunnel), Jaringan Wi-Fi/Hotspot Pribadi, atau VPN Pribadi (Tailscale)
  if (!isPrivateOrLocalIp(socketIp)) {
    res.writeHead(403, getSecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Akses ditolak: Hanya diizinkan dari jaringan lokal pribadi atau tunnel resmi.');
  }

  // 2. Rate Limiter Anti-Flooding / DoS berdasarkan IP Asli pengunjung
  if (!checkRateLimit(clientIp)) {
    return sendJson(res, 429, {
      ok: false,
      error: 'Terlalu banyak permintaan dari perangkat ini. Silakan tunggu sesaat.'
    });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400, getSecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Bad Request');
  }

  // 3. WAF Inspection (Blokir php2shell, .php, SQLi, XSS, Path Traversal pada URL/Query)
  const wafCheck = inspectRequest(req, parsedUrl);
  if (wafCheck.blocked) {
    return sendJson(res, 403, { ok: false, error: wafCheck.reason });
  }

  // 4. Route API
  if (parsedUrl.pathname.startsWith('/api/')) {
    return handleApi(req, res, parsedUrl, clientIp);
  }

  // 5. Whitelist Ketat untuk File Statis (Mencegah Path Traversal & Eksekusi File Asing)
  const mappedFile = ALLOWED_STATIC_FILES.get(parsedUrl.pathname);
  if (!mappedFile) {
    res.writeHead(404, getSecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end('Halaman atau sumber daya tidak ditemukan.');
  }

  const filePath = path.join(PUBLIC_DIR, mappedFile);
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, getSecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
      return res.end('File tidak ditemukan');
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.writeHead(200, getSecurityHeaders({ 'Content-Type': contentType }));
    res.end(content);
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const lanUrls = getLocalNetworkUrls(PORT);
    console.log(`===================================================================`);
    console.log(`  🛡️ SiKas Akurat — Pembukuan Kas Keuangan (Mode Terproteksi)`);
    console.log(`  Proteksi Aktif  : Anti-SQLi, Anti-PHP2Shell/WAF, Isolasi LAN, PBKDF2`);
    console.log(`  Akses di PC     : http://localhost:${PORT}`);
    if (lanUrls.length > 0) {
      for (const item of lanUrls) {
        console.log(`  Akses di HP (Wi-Fi Sama) : ${item.url} (${item.interface})`);
      }
    } else {
      console.log(`  Akses di HP (Wi-Fi Sama) : Pastikan Wi-Fi / Hotspot aktif`);
    }
    console.log(`===================================================================`);

    if (process.env.AUTO_TUNNEL === '1') {
      console.log(`  ⏳ Mengaktifkan HTTPS Tunnel agar bisa diakses dari luar Wi-Fi...`);
      startTunnel(PORT, 'localhost.run');
    }
  });
}

module.exports = { server, store, getLocalNetworkUrls };
