const crypto = require('node:crypto');

// Secret key per server instance for HMAC session tokens
const SERVER_SECRET = crypto.randomBytes(32);

// Rate limiting & Brute-force protection stores
const rateLimitStore = new Map();
const authFailureStore = new Map();
const securityEvents = [];
const MAX_SECURITY_EVENTS = 100;

// Blocked file extensions (Anti-PHP2Shell, WebShell, Backdoor, Config exposure)
const BLOCKED_EXTENSIONS = [
  '.php', '.php3', '.php4', '.php5', '.php7', '.phtml', '.phar',
  '.asp', '.aspx', '.ascx', '.ashx', '.asmx',
  '.jsp', '.jspx', '.do', '.action',
  '.sh', '.bash', '.zsh', '.csh', '.ksh',
  '.bat', '.cmd', '.ps1', '.vbs', '.wsf', '.exe', '.dll', '.msi',
  '.py', '.pyc', '.pl', '.cgi', '.rb',
  '.env', '.git', '.svn', '.hg', '.htaccess', '.htpasswd',
  '.sqlite', '.sqlite3', '.db', '.db-wal', '.db-shm', '.sql', '.bak', '.config'
];

// Signatures for WebShell (php2shell, c99, r57), RCE, SQL Injection, XSS, Prototype Pollution
const THREAT_SIGNATURES = [
  {
    category: 'PHP2SHELL_WEBSHELL',
    regex: /(<\?php|<\?=|php:\/\/|expect:\/\/|phar:\/\/|zip:\/\/|base64_decode\s*\(|eval\s*\(|assert\s*\(|passthru\s*\(|shell_exec\s*\(|system\s*\(|proc_open\s*\(|popen\s*\(|pcntl_exec)/i
  },
  {
    category: 'COMMAND_INJECTION_RCE',
    regex: /(child_process|\/bin\/sh|\/bin\/bash|cmd\.exe|powershell\.exe|Invoke-Expression|IEX\s*\(|wget\s+http|curl\s+http|\|\|\s*(whoami|id|uname))/i
  },
  {
    category: 'SQL_INJECTION',
    regex: /(\bUNION\s+(ALL\s+)?SELECT\b|\bSELECT\b[\s\S]{1,40}\bFROM\b|\bDROP\s+TABLE\b|\bALTER\s+TABLE\b|\bINSERT\s+INTO\b|\bDELETE\s+FROM\b|\bUPDATE\s+\w+\s+SET\b|\bOR\s+['"]?1['"]?\s*=\s*['"]?1|--\s*$|;\s*--|\bsqlite_master\b|\bATTACH\s+DATABASE\b|\bLOAD_EXTENSION\b|\bPRAGMA\s+\w+)/i
  },
  {
    category: 'XSS_SCRIPT_INJECTION',
    regex: /(<\s*script\b|javascript\s*:|vbscript\s*:|on(error|load|click|mouseover|focus|blur|submit|input)\s*=|<\s*(iframe|object|embed|applet|meta|link|base)\b)/i
  },
  {
    category: 'PATH_TRAVERSAL_LFI',
    regex: /(\.\.\/|\.\.\\|%2e%2e%2f|%2e%2e\/|\.\.%2f|%2e%2e%5c|%00|\/etc\/passwd|\/etc\/shadow|c:\\windows\\system32)/i
  },
  {
    category: 'PROTOTYPE_POLLUTION',
    regex: /("__proto__"|'__proto__'|\bconstructor\s*\.\s*prototype\b)/i
  }
];

function recordSecurityEvent(event) {
  const entry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ip: event.ip || 'unknown',
    type: event.type || 'SECURITY_ALERT',
    detail: event.detail || '',
    path: event.path || ''
  };
  securityEvents.unshift(entry);
  if (securityEvents.length > MAX_SECURITY_EVENTS) {
    securityEvents.pop();
  }
  return entry;
}

function getSecurityEvents() {
  return securityEvents;
}

/**
 * Hanya mengizinkan akses dari perangkat ini (Localhost), jaringan Wi-Fi/Hotspot Pribadi (Private LAN IPv4/IPv6),
 * atau jaringan VPN Pribadi seperti Tailscale (100.64.0.0/10).
 */
function isPrivateOrLocalIp(rawIp) {
  if (!rawIp) return false;
  const ip = String(rawIp).replace(/^::ffff:/, '').trim();
  if (ip === '127.0.0.1' || ip === '::1' || ip === 'localhost') return true;

  // Private IPv4 ranges: 10.x.x.x, 192.168.x.x, 172.16.0.0 - 172.31.255.255, 169.254.x.x (link-local)
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(ip)) return true;
  const match172 = ip.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }

  // Tailscale / CGNAT VPN mesh range: 100.64.0.0 - 100.127.255.255
  const match100 = ip.match(/^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (match100) {
    const secondOctet = Number(match100[1]);
    if (secondOctet >= 64 && secondOctet <= 127) return true;
  }

  // IPv6 Unique Local / Link-Local (fc00::/7, fe80::/10)
  if (/^(fc|fd|fe80):/i.test(ip)) return true;

  return false;
}

/**
 * Mendeteksi apakah request berasal dari HTTPS Reverse Tunnel (akses dari luar Wi-Fi)
 */
function isTunnelRequest(req) {
  const headers = req?.headers || {};
  if (headers['x-forwarded-for'] || headers['cf-connecting-ip'] || headers['x-real-ip']) {
    return true;
  }
  const host = String(headers.host || '').toLowerCase();
  if (
    host.endsWith('.lhr.life') ||
    host.endsWith('.localhost.run') ||
    host.endsWith('.trycloudflare.com') ||
    host.endsWith('.pinggy.link') ||
    host.endsWith('.a.pinggy.online') ||
    host.endsWith('.ngrok-free.app')
  ) {
    return true;
  }
  return false;
}

/**
 * Mendapatkan IP asli pengunjung (mendukung X-Forwarded-For saat lewat HTTPS Tunnel lokal)
 */
function getRealClientIp(req) {
  const socketIp = String(req?.socket?.remoteAddress || '127.0.0.1').replace(/^::ffff:/, '').trim();
  const headers = req?.headers || {};
  if (socketIp === '127.0.0.1' || socketIp === '::1') {
    const forwarded = headers['cf-connecting-ip'] || headers['x-forwarded-for'] || headers['x-real-ip'];
    if (forwarded) {
      return String(forwarded).split(',')[0].trim();
    }
  }
  return socketIp;
}

/**
 * Rate limiter per IP untuk mencegah DoS / Flooding
 */
function checkRateLimit(ip, maxRequestsPerMinute = 180) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  let record = rateLimitStore.get(ip);
  if (!record || now - record.windowStart > windowMs) {
    record = { windowStart: now, count: 0 };
    rateLimitStore.set(ip, record);
  }
  record.count += 1;
  return record.count <= maxRequestsPerMinute;
}

/**
 * Brute-force lockout untuk percobaan PIN
 */
function checkAuthLockout(ip) {
  const now = Date.now();
  const record = authFailureStore.get(ip);
  if (!record) return { locked: false, remainingSeconds: 0 };

  if (record.lockedUntil && now < record.lockedUntil) {
    return {
      locked: true,
      remainingSeconds: Math.ceil((record.lockedUntil - now) / 1000)
    };
  }

  // Reset if lock expired
  if (record.lockedUntil && now >= record.lockedUntil) {
    authFailureStore.delete(ip);
  }
  return { locked: false, remainingSeconds: 0 };
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const lockDurationMs = 5 * 60 * 1000; // 5 menit kunci otomatis setelah 5x salah PIN
  const maxAttempts = 5;

  let record = authFailureStore.get(ip);
  if (!record) {
    record = { attempts: 0, lastAttempt: now, lockedUntil: 0 };
  }
  record.attempts += 1;
  record.lastAttempt = now;

  if (record.attempts >= maxAttempts) {
    record.lockedUntil = now + lockDurationMs;
    record.attempts = 0;
    recordSecurityEvent({
      ip,
      type: 'BRUTE_FORCE_LOCKOUT',
      detail: 'Terlalu banyak percobaan PIN salah (Dikunci 5 menit)',
      path: '/api/auth/verify'
    });
  }
  authFailureStore.set(ip, record);
}

function clearAuthFailures(ip) {
  authFailureStore.delete(ip);
}

/**
 * Deep WAF inspection terhadap URL, Query, dan Body untuk memblokir php2shell, SQLi, XSS, dan Path Traversal
 */
function inspectPayloadForThreats(inputStr) {
  if (!inputStr || typeof inputStr !== 'string') return null;

  let decoded = inputStr;
  try {
    decoded = decodeURIComponent(inputStr);
  } catch {
    // Keep raw if malformed URI encoding
  }

  for (const sig of THREAT_SIGNATURES) {
    if (sig.regex.test(inputStr) || sig.regex.test(decoded)) {
      return sig.category;
    }
  }
  return null;
}

function inspectRequest(req, parsedUrl, rawBody = '') {
  const ip = req.socket?.remoteAddress || 'unknown';
  const pathname = parsedUrl.pathname || '/';
  const lowerPath = pathname.toLowerCase();

  // 1. Cek ekstensi berbahaya (mis. .php, .sh, .env, .sqlite)
  for (const ext of BLOCKED_EXTENSIONS) {
    if (lowerPath.endsWith(ext) || lowerPath.includes(ext + '/')) {
      recordSecurityEvent({
        ip,
        type: 'BLOCKED_EXTENSION_OR_SHELL',
        detail: `Percobaan akses file terlarang (${ext}) diblokir`,
        path: pathname
      });
      return { blocked: true, reason: `Akses ke ekstensi ${ext} dilarang keras oleh sistem keamanan.` };
    }
  }

  // 2. Cek URL + Query String
  const urlThreat = inspectPayloadForThreats(req.url || '');
  if (urlThreat) {
    recordSecurityEvent({
      ip,
      type: urlThreat,
      detail: `Ancaman ${urlThreat} terdeteksi pada URL`,
      path: pathname
    });
    return { blocked: true, reason: `Permintaan ditolak oleh Firewall Keamanan (${urlThreat}).` };
  }

  // 3. Cek Raw Body jika ada
  if (rawBody) {
    const bodyThreat = inspectPayloadForThreats(rawBody);
    if (bodyThreat) {
      recordSecurityEvent({
        ip,
        type: bodyThreat,
        detail: `Ancaman ${bodyThreat} terdeteksi pada payload data`,
        path: pathname
      });
      return { blocked: true, reason: `Payload ditolak oleh Firewall Keamanan (${bodyThreat}).` };
    }
  }

  return { blocked: false };
}

/**
 * Sanitasi teks input agar bersih dari tag HTML/Script, karakter kontrol, dan karakter berbahaya
 */
function sanitizeText(value, maxLength = 250) {
  if (value === null || value === undefined) return '';
  let str = String(value)
    // Hapus null bytes & control chars
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    // Hapus tag HTML / script / php
    .replace(/<\?[\s\S]*?\?>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .trim();

  if (str.length > maxLength) {
    str = str.slice(0, maxLength);
  }
  return str;
}

function validateIsoDate(dateStr) {
  const str = String(dateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new Error('Format tanggal tidak valid (harus YYYY-MM-DD).');
  }
  return str;
}

function validateTimeHHMM(timeStr) {
  const str = String(timeStr || '08:00').trim();
  if (!/^\d{2}:\d{2}$/.test(str)) {
    throw new Error('Format waktu tidak valid (harus HH:MM).');
  }
  return str;
}

/**
 * Hashing PIN menggunakan PBKDF2-HMAC-SHA512 (100.000 iterasi + salt unik)
 */
function hashPinPBKDF2(pin, existingSalt = null) {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .pbkdf2Sync(String(pin).trim(), salt, 100000, 64, 'sha512')
    .toString('hex');
  return `${salt}:${derived}`;
}

function verifyPinPBKDF2(pin, storedValue) {
  if (!storedValue || !pin) return false;
  const parts = String(storedValue).split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const candidate = hashPinPBKDF2(pin, salt).split(':')[1];
  const bufA = Buffer.from(originalHex, 'hex');
  const bufB = Buffer.from(candidate, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Pembuatan & Verifikasi Token Sesi (HMAC-SHA256)
 */
function createSessionToken(pinHashFragment = '') {
  const expiresAt = Date.now() + 12 * 60 * 60 * 1000; // 12 jam
  const nonce = crypto.randomBytes(12).toString('hex');
  const payload = `${expiresAt}.${nonce}.${pinHashFragment.slice(0, 16)}`;
  const signature = crypto
    .createHmac('sha256', SERVER_SECRET)
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

function verifySessionToken(token, pinHashFragment = '') {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 4) return false;
  const [expiresAtStr, nonce, pinFrag, sig] = parts;
  if (!/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;
  if (pinFrag !== pinHashFragment.slice(0, 16)) return false;

  const payload = `${expiresAtStr}.${nonce}.${pinFrag}`;
  const expectedSig = crypto
    .createHmac('sha256', SERVER_SECRET)
    .update(payload)
    .digest('hex');

  const bufA = Buffer.from(sig, 'hex');
  const bufB = Buffer.from(expectedSig, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Header Keamanan HTTP Standar Ketat (CSP, Anti-Clickjacking, Anti-MIME-Sniffing)
 */
function getSecurityHeaders(extraHeaders = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-XSS-Protection': '1; mode=block',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self';",
    ...extraHeaders
  };
}

module.exports = {
  isPrivateOrLocalIp,
  isTunnelRequest,
  getRealClientIp,
  checkRateLimit,
  checkAuthLockout,
  recordAuthFailure,
  clearAuthFailures,
  inspectPayloadForThreats,
  inspectRequest,
  sanitizeText,
  validateIsoDate,
  validateTimeHHMM,
  hashPinPBKDF2,
  verifyPinPBKDF2,
  createSessionToken,
  verifySessionToken,
  getSecurityHeaders,
  recordSecurityEvent,
  getSecurityEvents
};
