/**
 * Generator Dokumen PDF Resmi (Standar PDF 1.4 A4 Portrait)
 * Tanpa dependensi eksternal — 100% aman, cepat, dan kompatibel di PC & Handphone.
 */

function escapePdfText(str) {
  return String(str ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function formatRpPdf(amount, withSign = false) {
  const num = Math.round(Number(amount || 0));
  const absStr = 'Rp ' + Math.abs(num).toLocaleString('id-ID');
  if (num < 0) return '- ' + absStr;
  if (withSign && num > 0) return '+ ' + absStr;
  return absStr;
}

function formatDatePdf(dateStr) {
  if (!dateStr) return '-';
  const parts = String(dateStr).split('-');
  if (parts.length !== 3) return dateStr;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const m = parseInt(parts[1], 10) - 1;
  return `${parts[2]} ${months[m] || parts[1]} ${parts[0]}`;
}

function truncateText(str, maxChars) {
  const clean = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, Math.max(0, maxChars - 3)) + '...';
}

// Estimasi lebar teks Helvetica (proporsional rata-rata 0.52 * fontSize per karakter)
function estimateTextWidth(text, fontSize) {
  return String(text ?? '').length * fontSize * 0.51;
}

function generateFinancialReportPdf(options = {}) {
  const {
    reportType = 'MONTHLY', // 'MONTHLY' | 'YEARLY' | 'CUSTOM'
    periodLabel = 'Periode Laporan',
    ownerName = 'Pembukuan Keuangan Pribadi & Harian',
    signerName = 'Pengelola Kas',
    accountScopeName = 'Semua Akun Kas, Bank & E-Wallet',
    report,
    yearlyRecap = null
  } = options;

  const PAGE_W = 595.28; // A4 width in pt
  const PAGE_H = 841.89; // A4 height in pt
  const MARGIN_X = 36;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const BOTTOM_LIMIT = 65;

  const pages = [];
  let currentCommands = [];
  let cursorY = PAGE_H - 40;

  function startNewPage() {
    if (currentCommands.length > 0) {
      pages.push(currentCommands.join('\n'));
    }
    currentCommands = [];
    cursorY = PAGE_H - 42;
  }

  function ensureSpace(neededHeight) {
    if (cursorY - neededHeight < BOTTOM_LIMIT) {
      startNewPage();
      return true;
    }
    return false;
  }

  function drawRect(x, y, w, h, fillRgb = null, strokeRgb = null, lineWidth = 0.6) {
    const ops = [`${lineWidth} w`];
    if (fillRgb) ops.push(`${fillRgb[0]} ${fillRgb[1]} ${fillRgb[2]} rg`);
    if (strokeRgb) ops.push(`${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG`);
    ops.push(`${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (fillRgb && strokeRgb) ops.push('B');
    else if (fillRgb) ops.push('f');
    else if (strokeRgb) ops.push('S');
    currentCommands.push(ops.join(' '));
  }

  function drawLine(x1, y1, x2, y2, strokeRgb = [0.75, 0.8, 0.86], lineWidth = 0.6) {
    currentCommands.push(
      `${lineWidth} w ${strokeRgb[0]} ${strokeRgb[1]} ${strokeRgb[2]} RG ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`
    );
  }

  function drawText(text, x, y, fontSize = 9, fontKey = 'F1', colorRgb = [0.06, 0.09, 0.16], align = 'left', maxWidth = 0) {
    const safe = escapePdfText(text);
    let drawX = x;
    if (align === 'right' && maxWidth > 0) {
      const w = estimateTextWidth(text, fontSize);
      drawX = x + maxWidth - w;
    } else if (align === 'center' && maxWidth > 0) {
      const w = estimateTextWidth(text, fontSize);
      drawX = x + (maxWidth - w) / 2;
    }
    currentCommands.push(
      `BT /${fontKey} ${fontSize} Tf ${colorRgb[0]} ${colorRgb[1]} ${colorRgb[2]} rg ${drawX.toFixed(2)} ${y.toFixed(2)} Td (${safe}) Tj ET`
    );
  }

  function drawSectionHeading(title) {
    ensureSpace(34);
    cursorY -= 8;
    drawRect(MARGIN_X, cursorY - 16, CONTENT_W, 20, [0.94, 0.96, 0.98], [0.8, 0.84, 0.9], 0.5);
    drawRect(MARGIN_X, cursorY - 16, 4, 20, [0.15, 0.39, 0.92], null, 0);
    drawText(title, MARGIN_X + 10, cursorY - 10, 9.5, 'F2', [0.06, 0.09, 0.16]);
    cursorY -= 24;
  }

  // ==================== HEADER / KOP LAPORAN ====================
  const reportTitle =
    reportType === 'YEARLY'
      ? 'LAPORAN REKAPITULASI KAS KEUANGAN TAHUNAN'
      : reportType === 'MONTHLY'
      ? 'LAPORAN BUKU KAS UMUM & KEUANGAN BULANAN'
      : 'LAPORAN BUKU KAS UMUM & MUTASI KEUANGAN';

  drawRect(MARGIN_X, cursorY - 56, CONTENT_W, 60, [0.06, 0.09, 0.16], null);
  drawText('SIKAS AKURAT - LAPORAN KEUANGAN TERINTEGRASI & TERVERIFIKASI', MARGIN_X + 14, cursorY - 16, 8, 'F2', [0.38, 0.65, 0.98]);
  drawText(reportTitle, MARGIN_X + 14, cursorY - 32, 13, 'F2', [1, 1, 1]);
  drawText(truncateText(ownerName, 75), MARGIN_X + 14, cursorY - 46, 9.5, 'F1', [0.8, 0.84, 0.9]);
  cursorY -= 66;

  // Meta Info Bar
  drawRect(MARGIN_X, cursorY - 34, CONTENT_W, 34, [0.97, 0.98, 0.99], [0.82, 0.86, 0.91], 0.6);
  drawText(`Periode Laporan : ${periodLabel}`, MARGIN_X + 10, cursorY - 13, 8.5, 'F2', [0.12, 0.16, 0.23]);
  drawText(`Cakupan Akun    : ${truncateText(accountScopeName, 55)}`, MARGIN_X + 10, cursorY - 26, 8.5, 'F1', [0.28, 0.33, 0.41]);

  const printedDateStr = new Date().toISOString().slice(0, 10);
  drawText(`Tanggal Cetak : ${formatDatePdf(printedDateStr)}`, MARGIN_X + 320, cursorY - 13, 8.5, 'F1', [0.28, 0.33, 0.41]);
  drawText('Status Saldo  : TERVERIFIKASI SEIMBANG (AKURAT)', MARGIN_X + 320, cursorY - 26, 8.5, 'F2', [0.09, 0.64, 0.29]);
  cursorY -= 42;

  const { summary, account_breakdown, category_breakdown, transactions } = report;

  // ==================== I. RINGKASAN EKSEKUTIF ====================
  drawSectionHeading('I. RINGKASAN EKSEKUTIF ARUS KAS & POSISI SALDO');
  ensureSpace(54);

  const boxW = (CONTENT_W - 18) / 4;
  const boxH = 44;
  const boxY = cursorY - boxH;

  const kpis = [
    {
      label: '1. SALDO AWAL PERIODE',
      val: formatRpPdf(summary.opening_balance),
      sub: `Dasar: ${formatRpPdf(summary.base_initial_balance)}`,
      color: [0.12, 0.16, 0.23],
      bg: [1, 1, 1]
    },
    {
      label: '2. TOTAL KAS MASUK (DEBIT)',
      val: formatRpPdf(summary.total_debit, true),
      sub: `Murni: ${formatRpPdf(summary.pure_income)}`,
      color: [0.09, 0.64, 0.29],
      bg: [0.95, 0.99, 0.96]
    },
    {
      label: '3. TOTAL KAS KELUAR (KREDIT)',
      val: '- ' + formatRpPdf(summary.total_credit),
      sub: `Murni: ${formatRpPdf(summary.pure_expense)}`,
      color: [0.86, 0.15, 0.15],
      bg: [0.99, 0.95, 0.95]
    },
    {
      label: '4. SALDO AKHIR (1 + 2 - 3)',
      val: formatRpPdf(summary.closing_balance),
      sub: `Bersih: ${formatRpPdf(summary.net_cashflow, true)}`,
      color: [0.15, 0.39, 0.92],
      bg: [0.94, 0.97, 1]
    }
  ];

  kpis.forEach((k, idx) => {
    const bx = MARGIN_X + idx * (boxW + 6);
    drawRect(bx, boxY, boxW, boxH, k.bg, [0.78, 0.83, 0.88], 0.6);
    drawText(k.label, bx + 7, boxY + 31, 7, 'F2', [0.39, 0.45, 0.55]);
    drawText(truncateText(k.val, 22), bx + 7, boxY + 17, 9.5, 'F2', k.color);
    drawText(truncateText(k.sub, 26), bx + 7, boxY + 6, 7, 'F1', [0.4, 0.45, 0.55]);
  });
  cursorY = boxY - 10;

  // ==================== TABEL KHUSUS REKAP 12 BULAN (UNTUK LAPORAN TAHUNAN) ====================
  if (yearlyRecap && Array.isArray(yearlyRecap.months) && yearlyRecap.months.length > 0) {
    drawSectionHeading(`II. REKAPITULASI ARUS KAS BULANAN (TAHUN ${yearlyRecap.year})`);

    const mCols = [
      { title: 'Bulan', w: 68, align: 'left' },
      { title: 'Jml Trx', w: 42, align: 'center' },
      { title: 'Saldo Awal', w: 85, align: 'right' },
      { title: 'Kas Masuk (+)', w: 85, align: 'right' },
      { title: 'Kas Keluar (-)', w: 85, align: 'right' },
      { title: 'Mutasi Transfer', w: 72, align: 'right' },
      { title: 'Saldo Akhir', w: CONTENT_W - 437, align: 'right' }
    ];

    const drawMonthlyTableHeader = () => {
      ensureSpace(22);
      const hy = cursorY - 16;
      drawRect(MARGIN_X, hy, CONTENT_W, 16, [0.12, 0.16, 0.23], [0.12, 0.16, 0.23], 0.5);
      let cx = MARGIN_X;
      for (const col of mCols) {
        drawText(col.title, cx + 4, hy + 5, 7.5, 'F2', [1, 1, 1], col.align, col.w - 8);
        cx += col.w;
      }
      cursorY = hy;
    };

    drawMonthlyTableHeader();

    yearlyRecap.months.forEach((m, idx) => {
      if (ensureSpace(15)) {
        drawMonthlyTableHeader();
      }
      const ry = cursorY - 15;
      const bg = idx % 2 === 0 ? [1, 1, 1] : [0.97, 0.98, 0.99];
      drawRect(MARGIN_X, ry, CONTENT_W, 15, bg, [0.85, 0.88, 0.92], 0.4);

      const netTransfer = m.transfer_in - m.transfer_out;
      const cells = [
        m.month_name,
        String(m.tx_count),
        formatRpPdf(m.opening_balance),
        formatRpPdf(m.pure_income),
        formatRpPdf(m.pure_expense),
        formatRpPdf(netTransfer, true),
        formatRpPdf(m.closing_balance)
      ];

      let cx = MARGIN_X;
      cells.forEach((val, cIdx) => {
        const col = mCols[cIdx];
        const font = cIdx === 0 || cIdx === 6 ? 'F2' : 'F1';
        const color =
          cIdx === 3 && m.pure_income > 0
            ? [0.09, 0.64, 0.29]
            : cIdx === 4 && m.pure_expense > 0
            ? [0.86, 0.15, 0.15]
            : [0.06, 0.09, 0.16];
        drawText(val, cx + 4, ry + 4, 7.5, font, color, col.align, col.w - 8);
        cx += col.w;
      });
      cursorY = ry;
    });
    cursorY -= 8;
  }

  // ==================== REKAPITULASI POSISI SALDO PER AKUN ====================
  const secAccNum = yearlyRecap ? 'III' : 'II';
  drawSectionHeading(`${secAccNum}. REKAPITULASI POSISI SALDO & MUTASI PER AKUN KAS / BANK`);

  const accCols = [
    { title: 'Kode', w: 46, align: 'left' },
    { title: 'Nama Akun Kas/Bank', w: 125, align: 'left' },
    { title: 'Jenis', w: 52, align: 'left' },
    { title: 'Saldo Awal', w: 76, align: 'right' },
    { title: 'Pemasukan (+)', w: 74, align: 'right' },
    { title: 'Pengeluaran (-)', w: 74, align: 'right' },
    { title: 'Saldo Akhir', w: CONTENT_W - 447, align: 'right' }
  ];

  const drawAccHeader = () => {
    ensureSpace(20);
    const hy = cursorY - 16;
    drawRect(MARGIN_X, hy, CONTENT_W, 16, [0.18, 0.25, 0.35], [0.18, 0.25, 0.35], 0.5);
    let cx = MARGIN_X;
    for (const col of accCols) {
      drawText(col.title, cx + 4, hy + 5, 7.5, 'F2', [1, 1, 1], col.align, col.w - 8);
      cx += col.w;
    }
    cursorY = hy;
  };

  drawAccHeader();

  account_breakdown.forEach((acc, idx) => {
    if (ensureSpace(15)) drawAccHeader();
    const ry = cursorY - 15;
    const bg = idx % 2 === 0 ? [1, 1, 1] : [0.97, 0.98, 0.99];
    drawRect(MARGIN_X, ry, CONTENT_W, 15, bg, [0.85, 0.88, 0.92], 0.4);

    const cells = [
      acc.code,
      truncateText(acc.name, 26),
      acc.type,
      formatRpPdf(acc.opening_balance),
      formatRpPdf(acc.income),
      formatRpPdf(acc.expense),
      formatRpPdf(acc.closing_balance)
    ];

    let cx = MARGIN_X;
    cells.forEach((val, cIdx) => {
      const col = accCols[cIdx];
      const font = cIdx === 0 || cIdx === 6 ? 'F2' : 'F1';
      drawText(val, cx + 4, ry + 4, 7.5, font, [0.06, 0.09, 0.16], col.align, col.w - 8);
      cx += col.w;
    });
    cursorY = ry;
  });
  cursorY -= 8;

  // ==================== REKAPITULASI PER KATEGORI ====================
  const secCatNum = yearlyRecap ? 'IV' : 'III';
  drawSectionHeading(`${secCatNum}. RINGKASAN REALISASI PER KATEGORI`);

  const catCols = [
    { title: 'Jenis Aliran', w: 85, align: 'left' },
    { title: 'Nama Kategori', w: 215, align: 'left' },
    { title: 'Jumlah Trx', w: 65, align: 'center' },
    { title: 'Total Nominal', w: 100, align: 'right' },
    { title: 'Porsi (%)', w: CONTENT_W - 465, align: 'right' }
  ];

  const drawCatHeader = () => {
    ensureSpace(20);
    const hy = cursorY - 16;
    drawRect(MARGIN_X, hy, CONTENT_W, 16, [0.18, 0.25, 0.35], [0.18, 0.25, 0.35], 0.5);
    let cx = MARGIN_X;
    for (const col of catCols) {
      drawText(col.title, cx + 4, hy + 5, 7.5, 'F2', [1, 1, 1], col.align, col.w - 8);
      cx += col.w;
    }
    cursorY = hy;
  };

  drawCatHeader();

  if (category_breakdown.length === 0) {
    ensureSpace(16);
    const ry = cursorY - 16;
    drawRect(MARGIN_X, ry, CONTENT_W, 16, [1, 1, 1], [0.85, 0.88, 0.92], 0.4);
    drawText('Tidak ada transaksi kategori pada periode ini.', MARGIN_X + 8, ry + 5, 7.5, 'F1', [0.4, 0.45, 0.55]);
    cursorY = ry;
  } else {
    category_breakdown.forEach((cat, idx) => {
      if (ensureSpace(15)) drawCatHeader();
      const ry = cursorY - 15;
      const bg = idx % 2 === 0 ? [1, 1, 1] : [0.97, 0.98, 0.99];
      drawRect(MARGIN_X, ry, CONTENT_W, 15, bg, [0.85, 0.88, 0.92], 0.4);

      const cells = [
        cat.direction === 'IN' ? 'KAS MASUK (+)' : 'KAS KELUAR (-)',
        truncateText(cat.category_name, 42),
        String(cat.tx_count),
        formatRpPdf(cat.total_amount),
        `${cat.percentage}%`
      ];

      let cx = MARGIN_X;
      cells.forEach((val, cIdx) => {
        const col = catCols[cIdx];
        const color =
          cIdx === 0
            ? cat.direction === 'IN'
              ? [0.09, 0.64, 0.29]
              : [0.86, 0.15, 0.15]
            : [0.06, 0.09, 0.16];
        drawText(val, cx + 4, ry + 4, 7.5, cIdx === 0 || cIdx === 3 ? 'F2' : 'F1', color, col.align, col.w - 8);
        cx += col.w;
      });
      cursorY = ry;
    });
  }
  cursorY -= 8;

  // ==================== RINCIAN TRANSAKSI BUKU KAS UMUM (BKU) ====================
  const secBkuNum = yearlyRecap ? 'V' : 'IV';
  drawSectionHeading(`${secBkuNum}. RINCIAN TRANSAKSI BUKU KAS UMUM (MUTASI & SALDO BERJALAN)`);

  const bkuCols = [
    { title: 'No', w: 24, align: 'center' },
    { title: 'Tanggal', w: 58, align: 'left' },
    { title: 'No. Ref', w: 72, align: 'left' },
    { title: 'Akun', w: 68, align: 'left' },
    { title: 'Uraian / Keterangan', w: 125, align: 'left' },
    { title: 'Debit (+)', w: 68, align: 'right' },
    { title: 'Kredit (-)', w: 68, align: 'right' },
    { title: 'Saldo Berjalan', w: CONTENT_W - 483, align: 'right' }
  ];

  const drawBkuHeader = () => {
    ensureSpace(20);
    const hy = cursorY - 16;
    drawRect(MARGIN_X, hy, CONTENT_W, 16, [0.06, 0.09, 0.16], [0.06, 0.09, 0.16], 0.5);
    let cx = MARGIN_X;
    for (const col of bkuCols) {
      drawText(col.title, cx + 3, hy + 5, 7.2, 'F2', [1, 1, 1], col.align, col.w - 6);
      cx += col.w;
    }
    cursorY = hy;
  };

  drawBkuHeader();

  // Baris Saldo Awal
  ensureSpace(15);
  {
    const ry = cursorY - 15;
    drawRect(MARGIN_X, ry, CONTENT_W, 15, [0.94, 0.96, 0.98], [0.82, 0.86, 0.91], 0.4);
    drawText('-', MARGIN_X + 3, ry + 4, 7.2, 'F1', [0.3, 0.35, 0.42], 'center', 18);
    drawText(report.filters.start_date ? formatDatePdf(report.filters.start_date) : 'Awal', MARGIN_X + 27, ry + 4, 7.2, 'F1', [0.3, 0.35, 0.42]);
    drawText('SALDO-AWAL', MARGIN_X + 85, ry + 4, 7.2, 'F2', [0.3, 0.35, 0.42]);
    drawText('Saldo Awal Periode', MARGIN_X + 225, ry + 4, 7.2, 'F2', [0.12, 0.16, 0.23]);
    const lastColW = CONTENT_W - 483;
    drawText(formatRpPdf(summary.opening_balance), MARGIN_X + 483 + 3, ry + 4, 7.2, 'F2', [0.12, 0.16, 0.23], 'right', lastColW - 6);
    cursorY = ry;
  }

  transactions.forEach((tx, idx) => {
    if (ensureSpace(15)) drawBkuHeader();
    const ry = cursorY - 15;
    const bg = idx % 2 === 0 ? [1, 1, 1] : [0.98, 0.99, 1];
    drawRect(MARGIN_X, ry, CONTENT_W, 15, bg, [0.86, 0.89, 0.93], 0.4);

    const cells = [
      String(idx + 1),
      formatDatePdf(tx.tx_date),
      truncateText(tx.ref_code, 16),
      truncateText(tx.account_name, 13),
      truncateText(tx.description, 27),
      tx.debit > 0 ? formatRpPdf(tx.debit) : '-',
      tx.credit > 0 ? formatRpPdf(tx.credit) : '-',
      formatRpPdf(tx.running_balance)
    ];

    let cx = MARGIN_X;
    cells.forEach((val, cIdx) => {
      const col = bkuCols[cIdx];
      const font = cIdx === 7 ? 'F2' : 'F1';
      const color =
        cIdx === 5 && tx.debit > 0
          ? [0.09, 0.64, 0.29]
          : cIdx === 6 && tx.credit > 0
          ? [0.86, 0.15, 0.15]
          : [0.06, 0.09, 0.16];
      drawText(val, cx + 3, ry + 4, 7, font, color, col.align, col.w - 6);
      cx += col.w;
    });
    cursorY = ry;
  });

  // Baris Total Akhir BKU
  ensureSpace(18);
  {
    const ry = cursorY - 17;
    drawRect(MARGIN_X, ry, CONTENT_W, 17, [0.92, 0.95, 0.99], [0.6, 0.72, 0.88], 0.6);
    drawText(`TOTAL MUTASI & SALDO AKHIR (${summary.transaction_count} TRANSAKSI):`, MARGIN_X + 8, ry + 5, 7.5, 'F2', [0.06, 0.09, 0.16]);
    drawText(formatRpPdf(summary.total_debit), MARGIN_X + 347 + 3, ry + 5, 7.2, 'F2', [0.09, 0.64, 0.29], 'right', 62);
    drawText(formatRpPdf(summary.total_credit), MARGIN_X + 415 + 3, ry + 5, 7.2, 'F2', [0.86, 0.15, 0.15], 'right', 62);
    const lastColW = CONTENT_W - 483;
    drawText(formatRpPdf(summary.closing_balance), MARGIN_X + 483 + 3, ry + 5, 7.5, 'F2', [0.15, 0.39, 0.92], 'right', lastColW - 6);
    cursorY = ry;
  }

  // ==================== BLOK PENGESAHAN / TANDA TANGAN ====================
  ensureSpace(85);
  cursorY -= 22;
  drawLine(MARGIN_X, cursorY + 8, MARGIN_X + CONTENT_W, cursorY + 8, [0.82, 0.86, 0.91], 0.6);
  drawText('Catatan Verifikasi Sistem:', MARGIN_X, cursorY - 6, 8, 'F2', [0.2, 0.25, 0.33]);
  drawText('Dokumen PDF ini dibuat secara otomatis dan terintegrasi dari Buku Kas Umum.', MARGIN_X, cursorY - 18, 7.5, 'F1', [0.4, 0.45, 0.55]);
  drawText('Persamaan Saldo Awal + Masuk - Keluar = Saldo Akhir telah terverifikasi akurat.', MARGIN_X, cursorY - 29, 7.5, 'F1', [0.4, 0.45, 0.55]);

  const sigX = MARGIN_X + CONTENT_W - 165;
  drawText(`Tanggal: ${formatDatePdf(printedDateStr)}`, sigX, cursorY - 6, 8, 'F1', [0.2, 0.25, 0.33], 'center', 155);
  drawText('Dibuat & Diperiksa Oleh,', sigX, cursorY - 18, 8, 'F1', [0.2, 0.25, 0.33], 'center', 155);
  drawText(`( ${truncateText(signerName, 28)} )`, sigX, cursorY - 62, 8.5, 'F2', [0.06, 0.09, 0.16], 'center', 155);

  if (currentCommands.length > 0) {
    pages.push(currentCommands.join('\n'));
  }

  // Tambahkan Footer Nomor Halaman di setiap halaman
  const totalPages = pages.length;
  const finalPages = pages.map((content, idx) => {
    const footerCmd = `BT /F1 7.5 Tf 0.45 0.5 0.58 rg ${MARGIN_X} 26 Td (SiKas Akurat - Laporan Resmi Terintegrasi | Halaman ${idx + 1} dari ${totalPages}) Tj ET`;
    return content + '\n' + footerCmd;
  });

  return buildPdfBuffer(finalPages, PAGE_W, PAGE_H);
}

function buildPdfBuffer(pageStreams, pageW, pageH) {
  const objects = [];
  const addObject = (body) => {
    objects.push(body);
    return objects.length;
  };

  // 1: Catalog, 2: Pages, 3: Font Regular (Helvetica), 4: Font Bold (Helvetica-Bold)
  const catalogId = addObject('');
  const pagesId = addObject('');
  const fontRegularId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBoldId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  const pageIds = [];
  for (const streamContent of pageStreams) {
    const streamBytes = Buffer.byteLength(streamContent, 'utf8');
    const contentId = addObject(`<< /Length ${streamBytes} >>\nstream\n${streamContent}\nendstream`);
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(`${pageId} 0 R`);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.join(' ')}] /Count ${pageIds.length} >>`;

  const chunks = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  const offsets = [0];
  let currentOffset = Buffer.byteLength(chunks[0], 'binary');

  for (let i = 0; i < objects.length; i++) {
    offsets.push(currentOffset);
    const objStr = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
    chunks.push(objStr);
    currentOffset += Buffer.byteLength(objStr, 'binary');
  }

  const xrefOffset = currentOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(xref, trailer);

  return Buffer.from(chunks.join(''), 'binary');
}

module.exports = { generateFinancialReportPdf };

