const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const {
  sanitizeText,
  validateIsoDate,
  validateTimeHHMM,
  hashPinPBKDF2,
  verifyPinPBKDF2,
  inspectPayloadForThreats
} = require('./security');

function assertSafeInput(...values) {
  for (const val of values) {
    if (val === null || val === undefined) continue;
    const threat = inspectPayloadForThreats(String(val));
    if (threat) {
      throw new Error(`Input ditolak oleh sistem proteksi keamanan (${threat}).`);
    }
  }
}

function createDatabase(dbFilePath) {
  const resolvedPath = dbFilePath || path.join(__dirname, '..', 'database', 'kas_keuangan.sqlite');
  if (resolvedPath !== ':memory:') {
    const dir = path.dirname(resolvedPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(resolvedPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA trusted_schema = OFF;');
  db.exec('PRAGMA cell_size_check = ON;');

  initSchema(db);
  seedDefaults(db);

  return {
    db,
    getPinStatus: () => getPinStatus(db),
    getPinHash: () => getPinHash(db),
    setAccessPin: (data) => setAccessPin(db, data),
    verifyAccessPin: (pin) => verifyAccessPin(db, pin),
    getAccounts: () => getAccountsWithBalances(db),
    getAccountById: (id) => getAccountById(db, id),
    createAccount: (data) => createAccount(db, data),
    updateAccount: (id, data) => updateAccount(db, id, data),
    deleteAccount: (id) => deleteAccount(db, id),
    getCategories: (type) => getCategories(db, type),
    createCategory: (data) => createCategory(db, data),
    deleteCategory: (id) => deleteCategory(db, id),
    createTransaction: (data) => createTransaction(db, data),
    updateTransaction: (id, data) => updateTransaction(db, id, data),
    deleteTransaction: (id) => deleteTransaction(db, id),
    createTransfer: (data) => createTransfer(db, data),
    getLedgerReport: (filters) => getLedgerReport(db, filters),
    getYearlyMonthlyRecap: (year, accountId) => getYearlyMonthlyRecap(db, year, accountId),
    clearTransactions: (options) => clearTransactions(db, options),
    getReconciliations: (accountId) => getReconciliations(db, accountId),
    createReconciliation: (data) => createReconciliation(db, data),
    seedDemoTransactions: () => seedDemoTransactions(db),
    resetAllTransactions: () => resetAllTransactions(db)
  };
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('TUNAI', 'BANK', 'EWALLET', 'TABUNGAN')),
      account_number TEXT DEFAULT '',
      initial_balance INTEGER NOT NULL DEFAULT 0,
      color TEXT DEFAULT '#2563eb',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK (type IN ('IN', 'OUT', 'SYSTEM')),
      icon TEXT DEFAULT '📋',
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ref_code TEXT NOT NULL UNIQUE,
      tx_date TEXT NOT NULL,
      tx_time TEXT NOT NULL DEFAULT '08:00',
      type TEXT NOT NULL CHECK (type IN ('IN', 'OUT', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT')),
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      description TEXT NOT NULL,
      notes TEXT DEFAULT '',
      related_tx_id INTEGER,
      related_account_id INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
      reconciliation_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(tx_date, tx_time, id);
    CREATE INDEX IF NOT EXISTS idx_transactions_account ON transactions(account_id, tx_date, tx_time, id);

    CREATE TABLE IF NOT EXISTS reconciliations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      recon_date TEXT NOT NULL,
      system_balance INTEGER NOT NULL,
      actual_balance INTEGER NOT NULL,
      difference INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('MATCHED', 'ADJUSTED', 'UNRESOLVED')),
      adjustment_tx_id INTEGER,
      notes TEXT DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

function getPinHash(db) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'access_pin_hash'").get();
  return row && row.value ? row.value : '';
}

function getPinStatus(db) {
  const hash = getPinHash(db);
  return { enabled: Boolean(hash) };
}

function verifyAccessPin(db, pin) {
  const stored = getPinHash(db);
  if (!stored) return true;
  if (!pin) return false;
  return verifyPinPBKDF2(pin, stored);
}

function setAccessPin(db, data = {}) {
  const stored = getPinHash(db);
  if (stored) {
    if (!verifyAccessPin(db, data.old_pin)) {
      throw new Error('PIN saat ini tidak sesuai.');
    }
  }
  const newPin = String(data.new_pin || '').trim();
  if (!newPin) {
    db.prepare("DELETE FROM app_settings WHERE key = 'access_pin_hash'").run();
    return { enabled: false };
  }
  if (newPin.length < 4 || newPin.length > 32) {
    throw new Error('PIN keamanan minimal harus 4 hingga 32 karakter/angka.');
  }
  const hashed = hashPinPBKDF2(newPin);
  db.prepare(
    "INSERT INTO app_settings (key, value) VALUES ('access_pin_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(hashed);
  return { enabled: true };
}

function seedDefaults(db) {
  const catCount = db.prepare('SELECT COUNT(*) AS cnt FROM categories').get().cnt;
  if (catCount === 0) {
    const insertCat = db.prepare(
      'INSERT INTO categories (name, type, icon, is_system) VALUES (?, ?, ?, ?)'
    );
    const defaultCategories = [
      // Pemasukan (IN)
      ['Gaji & Upah', 'IN', '💼', 0],
      ['Bonus & Tunjangan', 'IN', '🎁', 0],
      ['Hasil Usaha / Freelance', 'IN', '🚀', 0],
      ['Hasil Investasi / Bunga', 'IN', '📈', 0],
      ['Pemasukan Lainnya', 'IN', '💰', 0],
      // Pengeluaran (OUT)
      ['Makan & Minum Harian', 'OUT', '🍽️', 0],
      ['Belanja Kebutuhan Rumah', 'OUT', '🛒', 0],
      ['Transportasi & BBM', 'OUT', '⛽', 0],
      ['Tagihan Listrik, Air & Internet', 'OUT', '⚡', 0],
      ['Pulsa & Paket Data', 'OUT', '📱', 0],
      ['Kesehatan & Obat', 'OUT', '💊', 0],
      ['Pendidikan & Buku', 'OUT', '📚', 0],
      ['Hiburan & Rekreasi', 'OUT', '🎬', 0],
      ['Amal, Donasi & Sosial', 'OUT', '🤝', 0],
      ['Biaya Admin Bank', 'OUT', '🏦', 0],
      ['Pengeluaran Lainnya', 'OUT', '🧾', 0],
      // Sistem (Transfer & Rekonsiliasi)
      ['Mutasi / Transfer Antar Akun', 'SYSTEM', '🔄', 1],
      ['Penyesuaian Rekonsiliasi Kas', 'SYSTEM', '⚖️', 1]
    ];
    for (const [name, type, icon, isSys] of defaultCategories) {
      insertCat.run(name, type, icon, isSys);
    }
  }

  const accCount = db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get().cnt;
  if (accCount === 0) {
    const insertAcc = db.prepare(
      'INSERT INTO accounts (code, name, type, account_number, initial_balance, color) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const defaultAccounts = [
      ['KAS-01', 'Kas Tunai (Dompet)', 'TUNAI', 'Dompet Harian', 500000, '#16a34a'],
      ['BNK-01', 'Rekening Bank Utama (BCA)', 'BANK', 'BCA - Pribadi', 3500000, '#2563eb'],
      ['EWL-01', 'E-Wallet (GoPay / Dana / OVO)', 'EWALLET', '0812-xxxx-xxxx', 250000, '#7c3aed'],
      ['TAB-01', 'Tabungan & Dana Darurat', 'TABUNGAN', 'Rekening Tabungan', 5000000, '#d97706']
    ];
    for (const [code, name, type, accNum, initBal, color] of defaultAccounts) {
      insertAcc.run(code, name, type, accNum, initBal, color);
    }

    // Seed sample realistic transactions for current date so user can immediately see integrated reports
    seedDemoTransactions(db);
  }
}

function generateRefCode(db, prefix = 'TRX', txDate = null) {
  const datePart = (txDate || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
  const pattern = `${prefix}-${datePart}-%`;
  const row = db
    .prepare('SELECT ref_code FROM transactions WHERE ref_code LIKE ? ORDER BY id DESC LIMIT 1')
    .get(pattern);

  let nextNum = 1;
  if (row && row.ref_code) {
    const parts = row.ref_code.split('-');
    const lastSeq = parseInt(parts[parts.length - 1], 10);
    if (!Number.isNaN(lastSeq)) {
      nextNum = lastSeq + 1;
    }
  }
  while (true) {
    const candidate = `${prefix}-${datePart}-${String(nextNum).padStart(4, '0')}`;
    const exists = db.prepare('SELECT 1 FROM transactions WHERE ref_code = ?').get(candidate);
    if (!exists) return candidate;
    nextNum++;
  }
}

function getAccountsWithBalances(db, upToDate = null) {
  const dateFilter = upToDate ? 'AND t.tx_date <= ?' : '';
  const params = upToDate ? [upToDate] : [];

  const sql = `
    SELECT
      a.id,
      a.code,
      a.name,
      a.type,
      a.account_number,
      a.initial_balance,
      a.color,
      a.is_active,
      a.created_at,
      COALESCE(SUM(CASE WHEN t.type IN ('IN', 'ADJUSTMENT_IN') THEN t.amount ELSE 0 END), 0) AS total_in,
      COALESCE(SUM(CASE WHEN t.type IN ('OUT', 'ADJUSTMENT_OUT') THEN t.amount ELSE 0 END), 0) AS total_out,
      COALESCE(SUM(CASE WHEN t.type = 'TRANSFER_IN' THEN t.amount ELSE 0 END), 0) AS transfer_in,
      COALESCE(SUM(CASE WHEN t.type = 'TRANSFER_OUT' THEN t.amount ELSE 0 END), 0) AS transfer_out,
      COALESCE(SUM(CASE WHEN t.type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN t.amount ELSE 0 END), 0) AS total_debit,
      COALESCE(SUM(CASE WHEN t.type IN ('OUT', 'TRANSFER_OUT', 'ADJUSTMENT_OUT') THEN t.amount ELSE 0 END), 0) AS total_credit,
      COUNT(t.id) AS tx_count
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id ${dateFilter}
    WHERE a.is_active = 1
    GROUP BY a.id
    ORDER BY a.id ASC
  `;

  const rows = db.prepare(sql).all(...params);
  return rows.map((r) => {
    const current_balance = r.initial_balance + r.total_debit - r.total_credit;
    const lastRecon = db
      .prepare('SELECT * FROM reconciliations WHERE account_id = ? ORDER BY id DESC LIMIT 1')
      .get(r.id);

    return {
      ...r,
      current_balance,
      net_mutation: r.total_debit - r.total_credit,
      last_reconciliation: lastRecon || null
    };
  });
}

function getAccountById(db, id) {
  const accounts = getAccountsWithBalances(db);
  return accounts.find((a) => a.id === Number(id)) || null;
}

function createAccount(db, data) {
  assertSafeInput(data.name, data.account_number, data.code, data.color);
  const name = sanitizeText(data.name, 100);
  const type = String(data.type || 'TUNAI').toUpperCase();
  if (!name) throw new Error('Nama akun wajib diisi.');
  if (!['TUNAI', 'BANK', 'EWALLET', 'TABUNGAN'].includes(type)) {
    throw new Error('Jenis akun tidak valid.');
  }

  const initial_balance = Math.round(Number(data.initial_balance || 0));
  if (Number.isNaN(initial_balance) || initial_balance < 0) {
    throw new Error('Saldo awal harus berupa angka positif atau nol.');
  }

  const prefixMap = { TUNAI: 'KAS', BANK: 'BNK', EWALLET: 'EWL', TABUNGAN: 'TAB' };
  const prefix = prefixMap[type] || 'AKN';
  let seq = db.prepare('SELECT COUNT(*) AS cnt FROM accounts').get().cnt + 1;
  let code = sanitizeText(data.code, 20);
  if (!code) {
    while (true) {
      const candidate = `${prefix}-${String(seq).padStart(2, '0')}`;
      const exists = db.prepare('SELECT 1 FROM accounts WHERE code = ?').get(candidate);
      if (!exists) {
        code = candidate;
        break;
      }
      seq++;
    }
  }

  const account_number = sanitizeText(data.account_number, 60);
  const rawColor = sanitizeText(data.color || '#2563eb', 20);
  const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : '#2563eb';

  const res = db
    .prepare(
      'INSERT INTO accounts (code, name, type, account_number, initial_balance, color) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(code, name, type, account_number, initial_balance, color);

  return getAccountById(db, res.lastInsertRowid);
}

function updateAccount(db, id, data) {
  const existing = db.prepare('SELECT * FROM accounts WHERE id = ?').get(Number(id));
  if (!existing) throw new Error('Akun tidak ditemukan.');

  assertSafeInput(data.name, data.account_number, data.color);
  const name = data.name !== undefined ? sanitizeText(data.name, 100) : existing.name;
  const type = data.type !== undefined ? String(data.type).toUpperCase() : existing.type;
  const account_number =
    data.account_number !== undefined ? sanitizeText(data.account_number, 60) : existing.account_number;
  const initial_balance =
    data.initial_balance !== undefined ? Math.round(Number(data.initial_balance)) : existing.initial_balance;
  const rawColor = data.color !== undefined ? sanitizeText(data.color, 20) : existing.color;
  const color = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : existing.color;

  if (!name) throw new Error('Nama akun wajib diisi.');
  if (Number.isNaN(initial_balance) || initial_balance < 0) {
    throw new Error('Saldo awal tidak valid.');
  }

  db.prepare(
    'UPDATE accounts SET name = ?, type = ?, account_number = ?, initial_balance = ?, color = ? WHERE id = ?'
  ).run(name, type, account_number, initial_balance, color, Number(id));

  return getAccountById(db, id);
}

function deleteAccount(db, id) {
  const txCount = db
    .prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE account_id = ? OR related_account_id = ?')
    .get(Number(id), Number(id)).cnt;
  if (txCount > 0) {
    throw new Error(
      `Akun tidak dapat dihapus karena memiliki ${txCount} transaksi terkait. Hapus transaksi terlebih dahulu atau sesuaikan saldo.`
    );
  }
  db.prepare('DELETE FROM accounts WHERE id = ?').run(Number(id));
  return { deleted: true };
}

function getCategories(db, type = null) {
  if (type) {
    return db
      .prepare('SELECT * FROM categories WHERE type = ? ORDER BY is_system ASC, name ASC')
      .all(type);
  }
  return db.prepare('SELECT * FROM categories ORDER BY type ASC, is_system ASC, name ASC').all();
}

function createCategory(db, data) {
  assertSafeInput(data.name, data.icon);
  const name = sanitizeText(data.name, 80);
  const type = String(data.type || 'OUT').toUpperCase();
  const icon = sanitizeText(data.icon || '🏷️', 8) || '🏷️';
  if (!name) throw new Error('Nama kategori wajib diisi.');
  if (!['IN', 'OUT'].includes(type)) throw new Error('Tipe kategori harus IN atau OUT.');

  const res = db
    .prepare('INSERT INTO categories (name, type, icon, is_system) VALUES (?, ?, ?, 0)')
    .run(name, type, icon);
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(res.lastInsertRowid);
}

function deleteCategory(db, id) {
  const cat = db.prepare('SELECT * FROM categories WHERE id = ?').get(Number(id));
  if (!cat) throw new Error('Kategori tidak ditemukan.');
  if (cat.is_system) throw new Error('Kategori sistem tidak dapat dihapus.');
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(id));
  return { deleted: true };
}

function createTransaction(db, data) {
  assertSafeInput(data.description, data.notes, data.tx_date, data.tx_time);
  const type = String(data.type || '').toUpperCase();
  if (!['IN', 'OUT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT'].includes(type)) {
    throw new Error('Jenis transaksi harus IN (Kas Masuk) atau OUT (Kas Keluar).');
  }
  const account_id = Number(data.account_id);
  const account = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_active = 1').get(account_id);
  if (!account) throw new Error('Akun kas tidak ditemukan.');

  const amount = Math.round(Number(data.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Nominal transaksi harus lebih dari Rp 0.');
  }

  const tx_date = validateIsoDate(data.tx_date || new Date().toISOString().slice(0, 10));
  const tx_time = validateTimeHHMM(data.tx_time || new Date().toTimeString().slice(0, 5));
  const description = sanitizeText(data.description, 200);
  if (!description) throw new Error('Uraian / keterangan transaksi wajib diisi.');

  const notes = sanitizeText(data.notes, 250);
  const category_id = data.category_id ? Number(data.category_id) : null;
  const prefix = type.startsWith('IN') || type === 'ADJUSTMENT_IN' ? 'KM' : 'KK';
  const ref_code = generateRefCode(db, prefix, tx_date);

  const res = db
    .prepare(
      `INSERT INTO transactions
        (ref_code, tx_date, tx_time, type, account_id, category_id, amount, description, notes, reconciliation_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ref_code,
      tx_date,
      tx_time,
      type,
      account_id,
      category_id,
      amount,
      description,
      notes,
      data.reconciliation_id || null
    );

  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(res.lastInsertRowid);
}

function updateTransaction(db, id, data) {
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(id));
  if (!existing) throw new Error('Transaksi tidak ditemukan.');
  if (existing.type === 'TRANSFER_IN' || existing.type === 'TRANSFER_OUT') {
    throw new Error('Untuk mutasi transfer antar akun, silakan hapus dan buat ulang mutasi agar kedua akun tetap sinkron.');
  }

  assertSafeInput(data.description, data.notes, data.tx_date, data.tx_time);
  const type = data.type ? String(data.type).toUpperCase() : existing.type;
  if (!['IN', 'OUT', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT'].includes(type)) {
    throw new Error('Jenis transaksi tidak valid.');
  }

  const account_id = data.account_id ? Number(data.account_id) : existing.account_id;
  const category_id = data.category_id !== undefined ? (data.category_id ? Number(data.category_id) : null) : existing.category_id;
  const amount = data.amount !== undefined ? Math.round(Number(data.amount)) : existing.amount;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Nominal transaksi harus lebih dari Rp 0.');
  }

  const tx_date = data.tx_date ? validateIsoDate(data.tx_date) : existing.tx_date;
  const tx_time = data.tx_time ? validateTimeHHMM(data.tx_time) : existing.tx_time;
  const description = data.description !== undefined ? sanitizeText(data.description, 200) : existing.description;
  const notes = data.notes !== undefined ? sanitizeText(data.notes, 250) : existing.notes;
  if (!description) throw new Error('Uraian transaksi wajib diisi.');

  db.prepare(
    `UPDATE transactions
     SET tx_date = ?, tx_time = ?, type = ?, account_id = ?, category_id = ?, amount = ?, description = ?, notes = ?
     WHERE id = ?`
  ).run(tx_date, tx_time, type, account_id, category_id, amount, description, notes, Number(id));

  return db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(id));
}

function deleteTransaction(db, id) {
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(id));
  if (!existing) throw new Error('Transaksi tidak ditemukan.');

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (existing.related_tx_id) {
      db.prepare('DELETE FROM transactions WHERE id = ?').run(existing.related_tx_id);
    }
    db.prepare('DELETE FROM transactions WHERE id = ?').run(Number(id));
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
  return { deleted: true, id: Number(id), related_tx_id: existing.related_tx_id || null };
}

function createTransfer(db, data) {
  assertSafeInput(data.description, data.notes, data.tx_date, data.tx_time);
  const from_account_id = Number(data.from_account_id);
  const to_account_id = Number(data.to_account_id);
  if (!from_account_id || !to_account_id) {
    throw new Error('Akun asal dan akun tujuan wajib dipilih.');
  }
  if (from_account_id === to_account_id) {
    throw new Error('Akun asal dan akun tujuan tidak boleh sama.');
  }

  const fromAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_active = 1').get(from_account_id);
  const toAcc = db.prepare('SELECT * FROM accounts WHERE id = ? AND is_active = 1').get(to_account_id);
  if (!fromAcc || !toAcc) throw new Error('Akun asal atau tujuan tidak ditemukan.');

  const amount = Math.round(Number(data.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Nominal transfer harus lebih dari Rp 0.');
  }

  const tx_date = validateIsoDate(data.tx_date || new Date().toISOString().slice(0, 10));
  const tx_time = validateTimeHHMM(data.tx_time || new Date().toTimeString().slice(0, 5));
  const userDesc = sanitizeText(data.description, 160);
  const descriptionOut = userDesc
    ? `${userDesc} (Transfer ke ${toAcc.name})`
    : `Mutasi Keluar ke ${toAcc.name}`;
  const descriptionIn = userDesc
    ? `${userDesc} (Transfer dari ${fromAcc.name})`
    : `Mutasi Masuk dari ${fromAcc.name}`;
  const notes = sanitizeText(data.notes, 250);

  const transferCat = db
    .prepare("SELECT id FROM categories WHERE type = 'SYSTEM' AND name LIKE 'Mutasi%' LIMIT 1")
    .get();
  const category_id = transferCat ? transferCat.id : null;

  db.exec('BEGIN IMMEDIATE;');
  try {
    const refOut = generateRefCode(db, 'MTS', tx_date);
    const resOut = db
      .prepare(
        `INSERT INTO transactions
          (ref_code, tx_date, tx_time, type, account_id, category_id, amount, description, notes, related_account_id)
         VALUES (?, ?, ?, 'TRANSFER_OUT', ?, ?, ?, ?, ?, ?)`
      )
      .run(refOut, tx_date, tx_time, from_account_id, category_id, amount, descriptionOut, notes, to_account_id);

    const refIn = generateRefCode(db, 'MTS', tx_date);
    const resIn = db
      .prepare(
        `INSERT INTO transactions
          (ref_code, tx_date, tx_time, type, account_id, category_id, amount, description, notes, related_tx_id, related_account_id)
         VALUES (?, ?, ?, 'TRANSFER_IN', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        refIn,
        tx_date,
        tx_time,
        to_account_id,
        category_id,
        amount,
        descriptionIn,
        notes,
        resOut.lastInsertRowid,
        from_account_id
      );

    db.prepare('UPDATE transactions SET related_tx_id = ? WHERE id = ?').run(
      resIn.lastInsertRowid,
      resOut.lastInsertRowid
    );

    db.exec('COMMIT;');
    return {
      out_tx: db.prepare('SELECT * FROM transactions WHERE id = ?').get(resOut.lastInsertRowid),
      in_tx: db.prepare('SELECT * FROM transactions WHERE id = ?').get(resIn.lastInsertRowid)
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Menghasilkan Laporan Buku Kas Umum (BKU), Rekapitulasi Akun, Rekapitulasi Kategori,
 * dan Ringkasan Arus Kas Harian secara terintegrasi dan akurat 100%.
 */
function getLedgerReport(db, filters = {}) {
  const accountId = filters.account_id ? Number(filters.account_id) : null;
  const startDate = filters.start_date ? String(filters.start_date).trim() : null;
  const endDate = filters.end_date ? String(filters.end_date).trim() : null;
  const txType = filters.type ? String(filters.type).toUpperCase().trim() : null;
  const categoryId = filters.category_id ? Number(filters.category_id) : null;
  const search = filters.search ? String(filters.search).trim().toLowerCase() : null;

  // 1. Hitung Saldo Awal Dasar (Initial Balance dari Akun)
  let baseInitialBalance = 0;
  if (accountId) {
    const acc = db.prepare('SELECT initial_balance FROM accounts WHERE id = ?').get(accountId);
    baseInitialBalance = acc ? acc.initial_balance : 0;
  } else {
    const row = db.prepare('SELECT COALESCE(SUM(initial_balance), 0) AS total_init FROM accounts WHERE is_active = 1').get();
    baseInitialBalance = row ? row.total_init : 0;
  }

  // Per-account initial balances map for accurate per-account running balance
  const allAccounts = db.prepare('SELECT * FROM accounts WHERE is_active = 1 ORDER BY id ASC').all();
  const accountRunningMap = new Map();
  for (const acc of allAccounts) {
    accountRunningMap.set(acc.id, acc.initial_balance);
  }

  // 2. Ambil seluruh transaksi terurut secara kronologis untuk menghitung Saldo Berjalan (Running Balance) secara eksak
  const allTxSql = `
    SELECT
      t.*,
      a.name AS account_name,
      a.code AS account_code,
      a.type AS account_type,
      a.color AS account_color,
      ra.name AS related_account_name,
      c.name AS category_name,
      c.icon AS category_icon
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    LEFT JOIN accounts ra ON ra.id = t.related_account_id
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE a.is_active = 1
    ORDER BY t.tx_date ASC, t.tx_time ASC, t.id ASC
  `;
  const allTransactions = db.prepare(allTxSql).all();

  let prePeriodMutation = 0;
  let globalRunningBalance = baseInitialBalance;

  const periodRows = [];
  const dailyTrendMap = new Map();
  const categorySummaryMap = new Map();

  // Summary metrics within the selected period & account
  let totalDebit = 0;
  let totalCredit = 0;
  let pureIncome = 0;
  let pureExpense = 0;
  let transferIn = 0;
  let transferOut = 0;
  let adjustmentIn = 0;
  let adjustmentOut = 0;

  for (const tx of allTransactions) {
    const isDebit = ['IN', 'TRANSFER_IN', 'ADJUSTMENT_IN'].includes(tx.type);
    const debit = isDebit ? tx.amount : 0;
    const credit = isDebit ? 0 : tx.amount;
    const signedAmount = debit - credit;

    // Update running balance for this specific account
    const prevAccBal = accountRunningMap.get(tx.account_id) || 0;
    const nextAccBal = prevAccBal + signedAmount;
    accountRunningMap.set(tx.account_id, nextAccBal);

    // If filtering by specific account, skip other accounts for the main BKU running balance
    if (accountId && tx.account_id !== accountId) {
      continue;
    }

    // Check if transaction is before start_date
    if (startDate && tx.tx_date < startDate) {
      prePeriodMutation += signedAmount;
      globalRunningBalance += signedAmount;
      continue;
    }

    // Check if transaction is after end_date
    if (endDate && tx.tx_date > endDate) {
      continue;
    }

    // Transaction is within [startDate, endDate] for the target account(s)
    const balanceBefore = globalRunningBalance;
    globalRunningBalance += signedAmount;
    const balanceAfter = globalRunningBalance;

    // Check secondary filters (type, categoryId, search)
    let matchesSecondary = true;
    if (txType) {
      if (txType === 'IN' && !['IN', 'ADJUSTMENT_IN'].includes(tx.type)) matchesSecondary = false;
      else if (txType === 'OUT' && !['OUT', 'ADJUSTMENT_OUT'].includes(tx.type)) matchesSecondary = false;
      else if (txType === 'TRANSFER' && !['TRANSFER_IN', 'TRANSFER_OUT'].includes(tx.type)) matchesSecondary = false;
      else if (!['IN', 'OUT', 'TRANSFER'].includes(txType) && tx.type !== txType) matchesSecondary = false;
    }
    if (categoryId && tx.category_id !== categoryId) {
      matchesSecondary = false;
    }
    if (search) {
      const haystack = `${tx.ref_code} ${tx.description} ${tx.notes || ''} ${tx.category_name || ''} ${tx.account_name}`.toLowerCase();
      if (!haystack.includes(search)) {
        matchesSecondary = false;
      }
    }

    if (!matchesSecondary) {
      continue;
    }

    totalDebit += debit;
    totalCredit += credit;

    if (tx.type === 'IN') pureIncome += tx.amount;
    else if (tx.type === 'OUT') pureExpense += tx.amount;
    else if (tx.type === 'TRANSFER_IN') transferIn += tx.amount;
    else if (tx.type === 'TRANSFER_OUT') transferOut += tx.amount;
    else if (tx.type === 'ADJUSTMENT_IN') {
      adjustmentIn += tx.amount;
      pureIncome += tx.amount;
    } else if (tx.type === 'ADJUSTMENT_OUT') {
      adjustmentOut += tx.amount;
      pureExpense += tx.amount;
    }

    // Aggregate Daily Trend
    if (!dailyTrendMap.has(tx.tx_date)) {
      dailyTrendMap.set(tx.tx_date, {
        date: tx.tx_date,
        income: 0,
        expense: 0,
        debit: 0,
        credit: 0,
        closing_balance: balanceAfter
      });
    }
    const dayEntry = dailyTrendMap.get(tx.tx_date);
    dayEntry.debit += debit;
    dayEntry.credit += credit;
    if (['IN', 'ADJUSTMENT_IN'].includes(tx.type)) dayEntry.income += tx.amount;
    if (['OUT', 'ADJUSTMENT_OUT'].includes(tx.type)) dayEntry.expense += tx.amount;
    dayEntry.closing_balance = balanceAfter;

    // Aggregate Category Summary (excluding internal transfers so spending/income percentages are pure)
    if (!['TRANSFER_IN', 'TRANSFER_OUT'].includes(tx.type)) {
      const catKey = `${tx.category_id || 0}-${ isDebit ? 'IN' : 'OUT' }`;
      if (!categorySummaryMap.has(catKey)) {
        categorySummaryMap.set(catKey, {
          category_id: tx.category_id,
          category_name: tx.category_name || 'Tanpa Kategori',
          category_icon: tx.category_icon || '📋',
          direction: isDebit ? 'IN' : 'OUT',
          total_amount: 0,
          tx_count: 0
        });
      }
      const catEntry = categorySummaryMap.get(catKey);
      catEntry.total_amount += tx.amount;
      catEntry.tx_count += 1;
    }

    periodRows.push({
      ...tx,
      debit,
      credit,
      signed_amount: signedAmount,
      balance_before: balanceBefore,
      running_balance: balanceAfter,
      account_running_balance: nextAccBal
    });
  }

  const hasSecondaryFilter = Boolean(txType || categoryId || search);
  const openingBalance = baseInitialBalance + prePeriodMutation;
  const closingBalance = hasSecondaryFilter
    ? openingBalance + totalDebit - totalCredit
    : globalRunningBalance;
  const bkuClosingBalance = globalRunningBalance;

  // Compute Category Percentages
  const categoryBreakdown = Array.from(categorySummaryMap.values())
    .map((item) => {
      const baseTotal = item.direction === 'IN' ? pureIncome : pureExpense;
      const percentage = baseTotal > 0 ? Number(((item.total_amount / baseTotal) * 100).toFixed(1)) : 0;
      return { ...item, percentage };
    })
    .sort((a, b) => b.total_amount - a.total_amount);

  // Per-account breakdown for the selected period (for Integrated Account Report)
  const accountPeriodBreakdown = allAccounts.map((acc) => {
    const preRow = startDate
      ? db
          .prepare(
            `SELECT
              COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE -amount END), 0) AS net_pre
             FROM transactions
             WHERE account_id = ? AND tx_date < ?`
          )
          .get(acc.id, startDate)
      : { net_pre: 0 };

    const periodWhere = ['account_id = ?'];
    const periodParams = [acc.id];
    if (startDate) {
      periodWhere.push('tx_date >= ?');
      periodParams.push(startDate);
    }
    if (endDate) {
      periodWhere.push('tx_date <= ?');
      periodParams.push(endDate);
    }

    const pRow = db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN type IN ('IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS income,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS expense,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_IN' THEN amount ELSE 0 END), 0) AS transfer_in,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_OUT' THEN amount ELSE 0 END), 0) AS transfer_out,
          COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS total_debit,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'TRANSFER_OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS total_credit,
          COUNT(id) AS tx_count
         FROM transactions
         WHERE ${periodWhere.join(' AND ')}`
      )
      .get(...periodParams);

    const accOpening = acc.initial_balance + (preRow ? preRow.net_pre : 0);
    const accClosing = accOpening + pRow.total_debit - pRow.total_credit;
    const lastRecon = db
      .prepare('SELECT * FROM reconciliations WHERE account_id = ? ORDER BY id DESC LIMIT 1')
      .get(acc.id);

    return {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      type: acc.type,
      account_number: acc.account_number,
      color: acc.color,
      initial_balance: acc.initial_balance,
      opening_balance: accOpening,
      income: pRow.income,
      expense: pRow.expense,
      transfer_in: pRow.transfer_in,
      transfer_out: pRow.transfer_out,
      total_debit: pRow.total_debit,
      total_credit: pRow.total_credit,
      closing_balance: accClosing,
      tx_count: pRow.tx_count,
      last_reconciliation: lastRecon || null
    };
  });

  return {
    filters: {
      account_id: accountId,
      start_date: startDate,
      end_date: endDate,
      type: txType,
      category_id: categoryId,
      search
    },
    summary: {
      base_initial_balance: baseInitialBalance,
      pre_period_mutation: prePeriodMutation,
      opening_balance: openingBalance,
      total_debit: totalDebit,
      total_credit: totalCredit,
      net_mutation: totalDebit - totalCredit,
      closing_balance: closingBalance,
      bku_closing_balance: bkuClosingBalance,
      has_secondary_filter: hasSecondaryFilter,
      pure_income: pureIncome,
      pure_expense: pureExpense,
      net_cashflow: pureIncome - pureExpense,
      transfer_in: transferIn,
      transfer_out: transferOut,
      adjustment_in: adjustmentIn,
      adjustment_out: adjustmentOut,
      transaction_count: periodRows.length,
      is_balanced_verified: openingBalance + totalDebit - totalCredit === closingBalance
    },
    transactions: periodRows,
    account_breakdown: accountPeriodBreakdown,
    category_breakdown: categoryBreakdown,
    daily_trend: Array.from(dailyTrendMap.values())
  };
}

function getReconciliations(db, accountId = null) {
  if (accountId) {
    return db
      .prepare(
        `SELECT r.*, a.name AS account_name, a.code AS account_code, a.type AS account_type
         FROM reconciliations r
         JOIN accounts a ON a.id = r.account_id
         WHERE r.account_id = ?
         ORDER BY r.id DESC`
      )
      .all(Number(accountId));
  }
  return db
    .prepare(
      `SELECT r.*, a.name AS account_name, a.code AS account_code, a.type AS account_type
       FROM reconciliations r
       JOIN accounts a ON a.id = r.account_id
       ORDER BY r.id DESC
       LIMIT 50`
    )
    .all();
}

function createReconciliation(db, data) {
  assertSafeInput(data.notes, data.recon_date);
  const account_id = Number(data.account_id);
  const acc = getAccountById(db, account_id);
  if (!acc) throw new Error('Akun kas tidak ditemukan.');

  const actual_balance = Math.round(Number(data.actual_balance));
  if (!Number.isFinite(actual_balance) || actual_balance < 0) {
    throw new Error('Saldo fisik / aktual harus berupa angka positif atau nol.');
  }

  const recon_date = validateIsoDate(data.recon_date || new Date().toISOString().slice(0, 10));
  const auto_adjust = Boolean(data.auto_adjust);
  const notes = sanitizeText(data.notes, 200);

  const system_balance = acc.current_balance;
  const difference = actual_balance - system_balance;

  let status = 'MATCHED';
  if (difference !== 0) {
    status = auto_adjust ? 'ADJUSTED' : 'UNRESOLVED';
  }

  db.exec('BEGIN IMMEDIATE;');
  try {
    const res = db
      .prepare(
        `INSERT INTO reconciliations
          (account_id, recon_date, system_balance, actual_balance, difference, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(account_id, recon_date, system_balance, actual_balance, difference, status, notes);

    const reconId = res.lastInsertRowid;
    let adjustmentTx = null;

    if (difference !== 0 && auto_adjust) {
      const reconCat = db
        .prepare("SELECT id FROM categories WHERE type = 'SYSTEM' AND name LIKE 'Penyesuaian%' LIMIT 1")
        .get();
      const adjType = difference > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT';
      const absDiff = Math.abs(difference);
      const desc =
        difference > 0
          ? `Penyesuaian Rekonsiliasi Kas (+) pada ${acc.name}`
          : `Penyesuaian Rekonsiliasi Kas (-) pada ${acc.name}`;

      adjustmentTx = createTransaction(db, {
        type: adjType,
        account_id,
        category_id: reconCat ? reconCat.id : null,
        amount: absDiff,
        tx_date: recon_date,
        tx_time: new Date().toTimeString().slice(0, 5),
        description: notes ? `${desc} - ${notes}` : desc,
        notes: `Saldo Sistem: Rp ${system_balance.toLocaleString('id-ID')} | Saldo Fisik: Rp ${actual_balance.toLocaleString('id-ID')}`,
        reconciliation_id: reconId
      });

      db.prepare('UPDATE reconciliations SET adjustment_tx_id = ? WHERE id = ?').run(
        adjustmentTx.id,
        reconId
      );
    }

    db.exec('COMMIT;');
    return {
      reconciliation: db.prepare('SELECT * FROM reconciliations WHERE id = ?').get(reconId),
      adjustment_transaction: adjustmentTx,
      updated_account: getAccountById(db, account_id)
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function seedDemoTransactions(db) {
  const txCount = db.prepare('SELECT COUNT(*) AS cnt FROM transactions').get().cnt;
  if (txCount > 0) return { seeded: false };

  const accounts = db.prepare('SELECT * FROM accounts ORDER BY id ASC').all();
  if (accounts.length < 3) return { seeded: false };

  const kasTunai = accounts[0];
  const bankBca = accounts[1];
  const eWallet = accounts[2];
  const tabungan = accounts[3] || accounts[1];

  const getCatId = (nameLike) => {
    const row = db.prepare('SELECT id FROM categories WHERE name LIKE ? LIMIT 1').get(`%${nameLike}%`);
    return row ? row.id : null;
  };

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const d = (dayNum) => `${yyyy}-${mm}-${String(Math.min(dayNum, 28)).padStart(2, '0')}`;

  // 1. Gaji Masuk ke Bank BCA
  createTransaction(db, {
    type: 'IN',
    account_id: bankBca.id,
    category_id: getCatId('Gaji'),
    amount: 7500000,
    tx_date: d(1),
    tx_time: '09:00',
    description: 'Penerimaan Gaji Bulanan',
    notes: 'Transfer gaji pokok & tunjangan operasional'
  });

  // 2. Sisihkan ke Tabungan Darurat (Transfer Antar Akun)
  createTransfer(db, {
    from_account_id: bankBca.id,
    to_account_id: tabungan.id,
    amount: 1500000,
    tx_date: d(2),
    tx_time: '10:15',
    description: 'Alokasi Tabungan Rutin Bulanan',
    notes: 'Auto-save 20% pendapatan'
  });

  // 3. Tarik Tunai dari Bank BCA ke Dompet Kas Tunai
  createTransfer(db, {
    from_account_id: bankBca.id,
    to_account_id: kasTunai.id,
    amount: 1000000,
    tx_date: d(3),
    tx_time: '14:30',
    description: 'Tarik Tunai ATM untuk Pegangan Harian',
    notes: 'ATM BCA terdekat'
  });

  // 4. Top-up E-Wallet dari Bank BCA
  createTransfer(db, {
    from_account_id: bankBca.id,
    to_account_id: eWallet.id,
    amount: 500000,
    tx_date: d(4),
    tx_time: '16:00',
    description: 'Top-up Saldo E-Wallet Harian',
    notes: 'Untuk transportasi & pesan makan'
  });

  // 5. Belanja Kebutuhan Rumah (Bank BCA)
  createTransaction(db, {
    type: 'OUT',
    account_id: bankBca.id,
    category_id: getCatId('Belanja'),
    amount: 850000,
    tx_date: d(5),
    tx_time: '19:20',
    description: 'Belanja Bulanan Kebutuhan Pokok Rumah',
    notes: 'Beras, minyak, sabun, dan kebutuhan dapur'
  });

  // 6. Bayar Tagihan Listrik & Internet (Bank BCA)
  createTransaction(db, {
    type: 'OUT',
    account_id: bankBca.id,
    category_id: getCatId('Tagihan'),
    amount: 620000,
    tx_date: d(7),
    tx_time: '11:10',
    description: 'Pembayaran Tagihan Listrik PLN & WiFi Rumah',
    notes: 'Token listrik Rp 300.000 + Internet Rp 320.000'
  });

  // 7. Makan & Minum Harian (Kas Tunai)
  createTransaction(db, {
    type: 'OUT',
    account_id: kasTunai.id,
    category_id: getCatId('Makan'),
    amount: 175000,
    tx_date: d(9),
    tx_time: '12:45',
    description: 'Makan Siang & Konsumsi Harian (3 Hari)',
    notes: 'Pembayaran tunai warung makan'
  });

  // 8. Transportasi & BBM (E-Wallet)
  createTransaction(db, {
    type: 'OUT',
    account_id: eWallet.id,
    category_id: getCatId('Transportasi'),
    amount: 145000,
    tx_date: d(12),
    tx_time: '08:15',
    description: 'Isi BBM Pertamax & Parkir Mingguan',
    notes: 'Pembayaran via QRIS E-Wallet'
  });

  // 9. Pemasukan Tambahan Freelance (Bank BCA)
  createTransaction(db, {
    type: 'IN',
    account_id: bankBca.id,
    category_id: getCatId('Hasil Usaha'),
    amount: 1250000,
    tx_date: d(15),
    tx_time: '17:00',
    description: 'Honor Proyek Sampingan / Freelance',
    notes: 'Pelunasan proyek desain & administrasi'
  });

  // 10. Amal & Donasi (Kas Tunai)
  createTransaction(db, {
    type: 'OUT',
    account_id: kasTunai.id,
    category_id: getCatId('Amal'),
    amount: 100000,
    tx_date: d(18),
    tx_time: '12:15',
    description: 'Infaq & Donasi Sosial Mingguan',
    notes: 'Kas tunai'
  });

  return { seeded: true };
}

function resetAllTransactions(db) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec('DELETE FROM reconciliations;');
    db.exec('DELETE FROM transactions;');
    db.exec('COMMIT;');
    return { reset: true };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Menghitung Rekapitulasi 12 Bulan (Januari s/d Desember) untuk Laporan Tahunan
 */
function getYearlyMonthlyRecap(db, year, accountId = null) {
  const targetYear = Number(year || new Date().getFullYear());
  if (!Number.isInteger(targetYear) || targetYear < 2000 || targetYear > 2100) {
    throw new Error('Tahun laporan tidak valid.');
  }

  const accId = accountId ? Number(accountId) : null;

  let baseInitial = 0;
  if (accId) {
    const acc = db.prepare('SELECT initial_balance FROM accounts WHERE id = ?').get(accId);
    baseInitial = acc ? acc.initial_balance : 0;
  } else {
    const row = db
      .prepare('SELECT COALESCE(SUM(initial_balance), 0) AS total_init FROM accounts WHERE is_active = 1')
      .get();
    baseInitial = row ? row.total_init : 0;
  }

  const yearStart = `${targetYear}-01-01`;
  const preSql = accId
    ? `SELECT COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE -amount END), 0) AS net_pre
       FROM transactions WHERE account_id = ? AND tx_date < ?`
    : `SELECT COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE -amount END), 0) AS net_pre
       FROM transactions WHERE tx_date < ?`;
  const preParams = accId ? [accId, yearStart] : [yearStart];
  const preRow = db.prepare(preSql).get(...preParams);

  let runningOpening = baseInitial + (preRow ? preRow.net_pre : 0);

  const monthNames = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];

  const months = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const prefix = `${targetYear}-${mm}-%`;
    const mSql = accId
      ? `SELECT
          COALESCE(SUM(CASE WHEN type IN ('IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS pure_income,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS pure_expense,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_IN' THEN amount ELSE 0 END), 0) AS transfer_in,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_OUT' THEN amount ELSE 0 END), 0) AS transfer_out,
          COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS total_debit,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'TRANSFER_OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS total_credit,
          COUNT(id) AS tx_count
         FROM transactions
         WHERE account_id = ? AND tx_date LIKE ?`
      : `SELECT
          COALESCE(SUM(CASE WHEN type IN ('IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS pure_income,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS pure_expense,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_IN' THEN amount ELSE 0 END), 0) AS transfer_in,
          COALESCE(SUM(CASE WHEN type = 'TRANSFER_OUT' THEN amount ELSE 0 END), 0) AS transfer_out,
          COALESCE(SUM(CASE WHEN type IN ('IN', 'TRANSFER_IN', 'ADJUSTMENT_IN') THEN amount ELSE 0 END), 0) AS total_debit,
          COALESCE(SUM(CASE WHEN type IN ('OUT', 'TRANSFER_OUT', 'ADJUSTMENT_OUT') THEN amount ELSE 0 END), 0) AS total_credit,
          COUNT(id) AS tx_count
         FROM transactions
         WHERE tx_date LIKE ?`;

    const mParams = accId ? [accId, prefix] : [prefix];
    const row = db.prepare(mSql).get(...mParams);

    const opening_balance = runningOpening;
    const closing_balance = opening_balance + row.total_debit - row.total_credit;
    runningOpening = closing_balance;

    months.push({
      month_number: m,
      month_code: `${targetYear}-${mm}`,
      month_name: monthNames[m - 1],
      opening_balance,
      pure_income: row.pure_income,
      pure_expense: row.pure_expense,
      transfer_in: row.transfer_in,
      transfer_out: row.transfer_out,
      total_debit: row.total_debit,
      total_credit: row.total_credit,
      closing_balance,
      tx_count: row.tx_count
    });
  }

  return {
    year: targetYear,
    account_id: accId,
    months
  };
}

/**
 * Menghapus / Clear Data Transaksi:
 * - mode: 'OLDER_THAN_1_MONTH' | 'BEFORE_THIS_MONTH' | 'DATE_RANGE' | 'SELECTED_IDS'
 * - rollover_balance: jika true (Tutup Buku), akumulasi mutasi bersih dari transaksi yang dihapus
 *   ditambahkan ke initial_balance masing-masing akun agar saldo akhir kas saat ini tetap 100% akurat.
 *   Jika false (Hapus Data Salah), transaksi dihapus tanpa mengubah initial_balance sehingga efek salah input langsung batal.
 */
function clearTransactions(db, options = {}) {
  const mode = String(options.mode || '').toUpperCase();
  const rolloverBalance = Boolean(options.rollover_balance);
  const accountId = options.account_id ? Number(options.account_id) : null;

  let targetRows = [];
  let resolvedCutoff = null;

  if (mode === 'OLDER_THAN_1_MONTH') {
    let cutoffStr = options.cutoff_date ? validateIsoDate(options.cutoff_date) : '';
    if (!cutoffStr) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 30);
      cutoffStr = cutoff.toISOString().slice(0, 10);
    }
    resolvedCutoff = cutoffStr;
    if (accountId) {
      targetRows = db
        .prepare('SELECT * FROM transactions WHERE tx_date <= ? AND account_id = ?')
        .all(cutoffStr, accountId);
    } else {
      targetRows = db.prepare('SELECT * FROM transactions WHERE tx_date <= ?').all(cutoffStr);
    }
  } else if (mode === 'BEFORE_THIS_MONTH') {
    const now = new Date();
    const firstOfMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const cutoffStr = options.cutoff_date ? validateIsoDate(options.cutoff_date) : firstOfMonth;
    resolvedCutoff = cutoffStr;
    if (accountId) {
      targetRows = db
        .prepare('SELECT * FROM transactions WHERE tx_date < ? AND account_id = ?')
        .all(cutoffStr, accountId);
    } else {
      targetRows = db.prepare('SELECT * FROM transactions WHERE tx_date < ?').all(cutoffStr);
    }
  } else if (mode === 'DATE_RANGE') {
    const startDate = validateIsoDate(options.start_date);
    const endDate = validateIsoDate(options.end_date);
    resolvedCutoff = `${startDate} s/d ${endDate}`;
    if (accountId) {
      targetRows = db
        .prepare('SELECT * FROM transactions WHERE tx_date >= ? AND tx_date <= ? AND account_id = ?')
        .all(startDate, endDate, accountId);
    } else {
      targetRows = db
        .prepare('SELECT * FROM transactions WHERE tx_date >= ? AND tx_date <= ?')
        .all(startDate, endDate);
    }
  } else if (mode === 'SELECTED_IDS') {
    const rawIds = Array.isArray(options.ids) ? options.ids : [];
    const validIds = rawIds.map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0);
    if (validIds.length === 0) {
      throw new Error('Pilih minimal satu transaksi yang ingin dihapus.');
    }
    const findStmt = db.prepare('SELECT * FROM transactions WHERE id = ?');
    for (const id of validIds) {
      const row = findStmt.get(id);
      if (row) targetRows.push(row);
    }
  } else {
    throw new Error('Mode pembersihan data (clear) tidak valid.');
  }

  if (targetRows.length === 0) {
    return {
      cleared_count: 0,
      rollover_applied: rolloverBalance,
      rolled_over: rolloverBalance,
      cutoff_date: resolvedCutoff
    };
  }

  // Sertakan juga pasangan mutasi transfer (related_tx_id) agar tidak ada transaksi transfer timpang
  const allToDeleteMap = new Map();
  const findByIdStmt = db.prepare('SELECT * FROM transactions WHERE id = ?');
  for (const row of targetRows) {
    allToDeleteMap.set(row.id, row);
    if (row.related_tx_id && !allToDeleteMap.has(row.related_tx_id)) {
      const partner = findByIdStmt.get(row.related_tx_id);
      if (partner) {
        allToDeleteMap.set(partner.id, partner);
      }
    }
  }

  const finalRows = Array.from(allToDeleteMap.values());

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (rolloverBalance) {
      // Hitung perubahan bersih per akun dari transaksi yang akan di-clear lalu tambahkan ke initial_balance
      const netByAccount = new Map();
      for (const tx of finalRows) {
        const isDebit = ['IN', 'TRANSFER_IN', 'ADJUSTMENT_IN'].includes(tx.type);
        const delta = isDebit ? tx.amount : -tx.amount;
        netByAccount.set(tx.account_id, (netByAccount.get(tx.account_id) || 0) + delta);
      }
      const updateInitStmt = db.prepare(
        'UPDATE accounts SET initial_balance = initial_balance + ? WHERE id = ?'
      );
      for (const [accId, netDelta] of netByAccount.entries()) {
        if (netDelta !== 0) {
          updateInitStmt.run(netDelta, accId);
        }
      }
    }

    const delStmt = db.prepare('DELETE FROM transactions WHERE id = ?');
    for (const tx of finalRows) {
      delStmt.run(tx.id);
    }

    db.exec('COMMIT;');
    return {
      cleared_count: finalRows.length,
      rollover_applied: rolloverBalance,
      rolled_over: rolloverBalance,
      cutoff_date: resolvedCutoff
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

module.exports = { createDatabase };
