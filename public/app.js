const state = {
  accounts: [],
  categories: [],
  report: null,
  yearly_recap: null,
  reconciliations: [],
  selectedTxIds: new Set(),
  filters: {
    account_id: '',
    start_date: '',
    end_date: '',
    type: '',
    category_id: '',
    search: ''
  }
};

function formatRupiah(amount, withSign = false) {
  const num = Math.round(Number(amount || 0));
  const absFormatted = 'Rp ' + Math.abs(num).toLocaleString('id-ID');
  if (num < 0) return '- ' + absFormatted;
  if (withSign && num > 0) return '+ ' + absFormatted;
  return absFormatted;
}

function formatDateID(dateStr) {
  if (!dateStr) return '-';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
    'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'
  ];
  const mIdx = parseInt(parts[1], 10) - 1;
  return `${parts[2]} ${months[mIdx] || parts[1]} ${parts[0]}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message, isError = false) {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${isError ? 'error' : ''}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function apiRequest(url, options = {}) {
  const savedPin = localStorage.getItem('sikas_access_pin') || '';
  const sessionToken = localStorage.getItem('sikas_session_token') || '';
  const headers = {
    'Content-Type': 'application/json',
    'X-Access-Pin': savedPin,
    'X-Session-Token': sessionToken,
    ...(options.headers || {})
  };
  const res = await fetch(url, {
    ...options,
    headers
  });
  const data = await res.json();
  if (res.status === 401 && data.pin_required) {
    openModal('pinUnlockModal');
    setTimeout(() => document.getElementById('unlockPinInput').focus(), 60);
    throw new Error(data.error || 'Masukkan PIN Akses Pribadi Anda.');
  }
  if (!res.ok || !data.ok) {
    throw new Error(data.error || 'Terjadi kesalahan saat memproses permintaan.');
  }
  return data;
}

function getTodayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getCurrentTimeHHMM() {
  const now = new Date();
  return String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
}

function applyDatePreset(preset) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth();
  const fmt = (dt) => {
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  };

  let start = '';
  let end = '';

  if (preset === 'today') {
    start = fmt(now);
    end = fmt(now);
  } else if (preset === 'last_7_days') {
    const past = new Date(now);
    past.setDate(now.getDate() - 6);
    start = fmt(past);
    end = fmt(now);
  } else if (preset === 'this_month') {
    start = fmt(new Date(y, m, 1));
    end = fmt(new Date(y, m + 1, 0));
  } else if (preset === 'last_month') {
    start = fmt(new Date(y, m - 1, 1));
    end = fmt(new Date(y, m, 0));
  } else if (preset === 'this_year') {
    start = `${y}-01-01`;
    end = `${y}-12-31`;
  } else if (preset === 'all') {
    start = '';
    end = '';
  }

  state.filters.start_date = start;
  state.filters.end_date = end;
  document.getElementById('filterStartDate').value = start;
  document.getElementById('filterEndDate').value = end;

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.preset === preset);
  });
}

function buildFilterQueryString() {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(state.filters)) {
    if (v !== '' && v !== null && v !== undefined) {
      params.set(k, v);
    }
  }
  return params.toString();
}

async function loadBootstrap() {
  try {
    applyDatePreset('this_month');
    const qs = buildFilterQueryString();
    const data = await apiRequest(`/api/bootstrap?${qs}`);
    state.pin_enabled = Boolean(data.pin_enabled);
    state.network = data.network || { port: 3000, lan_urls: [] };
    state.accounts = data.accounts;
    state.categories = data.categories;
    state.report = data.report;
    state.yearly_recap = data.yearly_recap || null;
    state.reconciliations = data.reconciliations;
    state.selectedTxIds.clear();
    const lockBtn = document.getElementById('btnLockNow');
    if (lockBtn) {
      lockBtn.classList.toggle('hidden', !state.pin_enabled);
    }
    renderAll();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function refreshReportAndAccounts() {
  try {
    const qs = buildFilterQueryString();
    const data = await apiRequest(`/api/report?${qs}`);
    state.accounts = data.accounts;
    state.report = data.report;
    if (data.yearly_recap) {
      state.yearly_recap = data.yearly_recap;
    }
    state.selectedTxIds.clear();
    renderAll();
  } catch (err) {
    showToast(err.message, true);
  }
}

function renderAll() {
  renderAccountStrip();
  populateFilterDropdowns();
  renderBkuTab();
  renderAccountsAndReconTab();
  renderIntegratedReportTab();
  renderSettingsTab();
}

function renderAccountStrip() {
  const container = document.getElementById('accountCardsContainer');
  const totalBalance = state.accounts.reduce((acc, a) => acc + a.current_balance, 0);
  const totalTx = state.accounts.reduce((acc, a) => acc + a.tx_count, 0);
  const activeAccId = String(state.filters.account_id || '');

  const typeLabelMap = {
    TUNAI: '💵 Tunai',
    BANK: '🏦 Bank',
    EWALLET: '📱 E-Wallet',
    TABUNGAN: '🔐 Tabungan'
  };

  let html = `
    <div class="account-card ${activeAccId === '' ? 'active-filter' : ''}" data-acc-id="">
      <div class="account-card-top">
        <span class="account-badge-type" style="background:#dbeafe;color:#1d4ed8;">GABUNGAN</span>
        <span style="font-size:0.75rem;color:#64748b;">${state.accounts.length} Akun Aktif</span>
      </div>
      <div class="account-card-name">Total Seluruh Kas &amp; Bank</div>
      <div class="account-card-balance">${formatRupiah(totalBalance)}</div>
      <div class="account-card-meta">
        <span>Total Mutasi: ${totalTx} trx</span>
        <span>Semua Akun</span>
      </div>
    </div>
  `;

  for (const acc of state.accounts) {
    const isSelected = activeAccId === String(acc.id);
    const reconBadge = acc.last_reconciliation
      ? `Cek: ${formatDateID(acc.last_reconciliation.recon_date)}`
      : 'Belum Rekonsiliasi';

    html += `
      <div class="account-card ${isSelected ? 'active-filter' : ''}" data-acc-id="${acc.id}" style="border-top: 4px solid ${escapeHtml(acc.color)};">
        <div class="account-card-top">
          <span class="account-badge-type">${typeLabelMap[acc.type] || acc.type}</span>
          <span style="font-size:0.72rem;font-family:monospace;color:#64748b;">${escapeHtml(acc.code)}</span>
        </div>
        <div class="account-card-name" title="${escapeHtml(acc.name)}">${escapeHtml(acc.name)}</div>
        <div class="account-card-balance">${formatRupiah(acc.current_balance)}</div>
        <div class="account-card-meta">
          <span>Awal: ${formatRupiah(acc.initial_balance)}</span>
          <span>${escapeHtml(reconBadge)}</span>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;

  container.querySelectorAll('.account-card').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.dataset.accId;
      state.filters.account_id = id;
      document.getElementById('filterAccount').value = id;
      refreshReportAndAccounts();
    });
  });
}

function populateFilterDropdowns() {
  const filterAcc = document.getElementById('filterAccount');
  const currentAccVal = String(state.filters.account_id || '');
  filterAcc.innerHTML =
    `<option value="">Semua Akun (Gabungan)</option>` +
    state.accounts
      .map(
        (a) =>
          `<option value="${a.id}" ${String(a.id) === currentAccVal ? 'selected' : ''}>${escapeHtml(a.code)} — ${escapeHtml(a.name)} (${formatRupiah(a.current_balance)})</option>`
      )
      .join('');

  const filterCat = document.getElementById('filterCategory');
  const currentCatVal = String(state.filters.category_id || '');
  filterCat.innerHTML =
    `<option value="">Semua Kategori</option>` +
    state.categories
      .map(
        (c) =>
          `<option value="${c.id}" ${String(c.id) === currentCatVal ? 'selected' : ''}>${escapeHtml(c.icon)} ${escapeHtml(c.name)} (${c.type})</option>`
      )
      .join('');
}

function updateSelectedTxButton() {
  const btn = document.getElementById('btnDeleteSelectedTx');
  const countSpan = document.getElementById('selectedTxCount');
  const chkAll = document.getElementById('chkSelectAllTx');
  if (!btn || !countSpan) return;
  const count = state.selectedTxIds.size;
  countSpan.textContent = String(count);
  btn.classList.toggle('hidden', count === 0);
  if (chkAll && state.report) {
    const total = state.report.transactions.length;
    chkAll.checked = total > 0 && count === total;
  }
}

function renderBkuTab() {
  if (!state.report) return;
  const { summary, transactions } = state.report;

  document.getElementById('kpiOpeningBalance').textContent = formatRupiah(summary.opening_balance);
  document.getElementById('kpiOpeningSub').textContent =
    `Saldo dasar: ${formatRupiah(summary.base_initial_balance)} | Mutasi lalu: ${formatRupiah(summary.pre_period_mutation, true)}`;

  document.getElementById('kpiPureIncome').textContent = formatRupiah(summary.pure_income);
  document.getElementById('kpiDebitSub').textContent =
    `Total Debit BKU: ${formatRupiah(summary.total_debit)} (Transfer masuk: ${formatRupiah(summary.transfer_in)})`;

  document.getElementById('kpiPureExpense').textContent = formatRupiah(summary.pure_expense);
  document.getElementById('kpiCreditSub').textContent =
    `Total Kredit BKU: ${formatRupiah(summary.total_credit)} (Transfer keluar: ${formatRupiah(summary.transfer_out)})`;

  document.getElementById('kpiClosingBalance').textContent = formatRupiah(summary.bku_closing_balance);
  const netSign = summary.net_cashflow >= 0 ? 'Surplus Bersih' : 'Defisit Bersih';
  document.getElementById('kpiNetCashflowSub').textContent =
    `${netSign}: ${formatRupiah(summary.net_cashflow, true)} (${summary.transaction_count} transaksi)`;

  const tbody = document.getElementById('bkuTableBody');
  const tfoot = document.getElementById('bkuTableFoot');

  const openingRowHtml = `
    <tr class="row-opening">
      <td class="text-center no-print">—</td>
      <td><span class="ref-badge">SALDO-AWAL</span></td>
      <td>${state.filters.start_date ? formatDateID(state.filters.start_date) : 'Awal Buku'}</td>
      <td>${state.filters.account_id ? 'Akun Terpilih' : 'Semua Akun'}</td>
      <td>—</td>
      <td><strong>Saldo Awal Periode (Akumulasi sebelum periode laporan)</strong></td>
      <td class="text-right">—</td>
      <td class="text-right">—</td>
      <td class="text-right"><strong>${formatRupiah(summary.opening_balance)}</strong></td>
      <td class="text-center no-print">—</td>
    </tr>
  `;

  if (transactions.length === 0) {
    tbody.innerHTML =
      openingRowHtml +
      `<tr>
        <td colspan="10" class="text-center text-muted" style="padding: 2rem;">
          Belum ada transaksi pada filter/periode ini. Klik tombol <strong>+ Kas Masuk</strong> atau <strong>- Kas Keluar</strong> di atas untuk mencatat.
        </td>
      </tr>`;
  } else {
    const rowsHtml = transactions
      .map((tx) => {
        const isTransfer = tx.type === 'TRANSFER_IN' || tx.type === 'TRANSFER_OUT';
        const isChecked = state.selectedTxIds.has(tx.id);
        const badgeType =
          tx.type === 'TRANSFER_IN'
            ? '<span class="ref-badge" style="background:#eff6ff;color:#1d4ed8;">TRANSFER MASUK</span>'
            : tx.type === 'TRANSFER_OUT'
            ? '<span class="ref-badge" style="background:#fef3c7;color:#b45309;">TRANSFER KELUAR</span>'
            : '';

        return `
          <tr>
            <td class="text-center no-print">
              <input type="checkbox" class="chk-tx-row" data-id="${tx.id}" ${isChecked ? 'checked' : ''} />
            </td>
            <td><span class="ref-badge">${escapeHtml(tx.ref_code)}</span></td>
            <td>
              <div><strong>${formatDateID(tx.tx_date)}</strong></div>
              <div class="tx-desc-sub">${escapeHtml(tx.tx_time)} WIB</div>
            </td>
            <td>
              <span class="acc-pill">
                <span class="acc-dot" style="background:${escapeHtml(tx.account_color)}"></span>
                ${escapeHtml(tx.account_name)}
              </span>
            </td>
            <td>
              <span class="cat-badge">
                <span>${escapeHtml(tx.category_icon || '📋')}</span>
                <span>${escapeHtml(tx.category_name || 'Umum')}</span>
              </span>
            </td>
            <td>
              <div class="tx-desc-main">${escapeHtml(tx.description)} ${badgeType}</div>
              ${tx.notes ? `<div class="tx-desc-sub">${escapeHtml(tx.notes)}</div>` : ''}
            </td>
            <td class="text-right ${tx.debit > 0 ? 'text-success' : 'text-muted'}" style="font-weight:600;">
              ${tx.debit > 0 ? formatRupiah(tx.debit) : '—'}
            </td>
            <td class="text-right ${tx.credit > 0 ? 'text-danger' : 'text-muted'}" style="font-weight:600;">
              ${tx.credit > 0 ? formatRupiah(tx.credit) : '—'}
            </td>
            <td class="text-right" style="font-weight:700;">
              <div>${formatRupiah(tx.running_balance)}</div>
              ${
                !state.filters.account_id
                  ? `<div class="tx-desc-sub">Saldo ${escapeHtml(tx.account_code)}: ${formatRupiah(tx.account_running_balance)}</div>`
                  : ''
              }
            </td>
            <td class="text-center no-print">
              <div class="action-btn-group">
                ${
                  !isTransfer
                    ? `<button class="icon-btn btn-edit-tx" data-id="${tx.id}" title="Edit Transaksi">✏️</button>`
                    : ''
                }
                <button class="icon-btn btn-del-tx" data-id="${tx.id}" title="Hapus Transaksi">🗑️</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.innerHTML = openingRowHtml + rowsHtml;
  }

  tfoot.innerHTML = `
    <tr>
      <td colspan="6" class="text-right">TOTAL MUTASI PERIODE INI (${summary.transaction_count} Transaksi):</td>
      <td class="text-right text-success">${formatRupiah(summary.total_debit)}</td>
      <td class="text-right text-danger">${formatRupiah(summary.total_credit)}</td>
      <td class="text-right text-primary">${formatRupiah(summary.closing_balance)}</td>
      <td class="no-print"></td>
    </tr>
  `;

  // Render Mobile Card Feed (#mobileBkuFeed) for Handphone Screens
  const mobileFeed = document.getElementById('mobileBkuFeed');
  if (mobileFeed) {
    const mobOpenHtml = `
      <div class="mob-tx-card" style="background:#f1f5f9;border-left:4px solid #64748b;">
        <div class="mob-tx-top">
          <div>
            <div class="mob-tx-title">Saldo Awal Periode</div>
            <div class="mob-tx-meta"><span>${state.filters.start_date ? formatDateID(state.filters.start_date) : 'Awal Buku'}</span></div>
          </div>
          <div class="mob-tx-amount-col">
            <div class="mob-tx-amount">${formatRupiah(summary.opening_balance)}</div>
          </div>
        </div>
      </div>
    `;

    const mobRowsHtml =
      transactions.length === 0
        ? `<div class="mob-tx-card text-center text-muted" style="padding:1.5rem;">Belum ada transaksi pada periode ini. Ketuk tombol <strong>＋</strong> di bawah untuk mencatat.</div>`
        : transactions
            .map((tx) => {
              const isDebit = tx.debit > 0;
              const isTransfer = tx.type === 'TRANSFER_IN' || tx.type === 'TRANSFER_OUT';
              return `
                <div class="mob-tx-card" style="border-left: 4px solid ${isDebit ? '#16a34a' : '#dc2626'};">
                  <div class="mob-tx-top">
                    <div>
                      <div class="mob-tx-title">${escapeHtml(tx.category_icon || '📋')} ${escapeHtml(tx.description)}</div>
                      <div class="mob-tx-meta">
                        <span class="acc-pill" style="padding:0.1rem 0.45rem;font-size:0.7rem;">
                          <span class="acc-dot" style="background:${escapeHtml(tx.account_color)}"></span>
                          ${escapeHtml(tx.account_name)}
                        </span>
                        <span>• ${formatDateID(tx.tx_date)} ${escapeHtml(tx.tx_time)}</span>
                      </div>
                      ${tx.notes ? `<div class="tx-desc-sub" style="margin-top:0.2rem;">${escapeHtml(tx.notes)}</div>` : ''}
                    </div>
                    <div class="mob-tx-amount-col">
                      <div class="mob-tx-amount ${isDebit ? 'text-success' : 'text-danger'}">
                        ${isDebit ? '+ ' + formatRupiah(tx.debit) : '- ' + formatRupiah(tx.credit)}
                      </div>
                      <div class="mob-tx-running">Saldo: <strong>${formatRupiah(tx.running_balance)}</strong></div>
                    </div>
                  </div>
                  <div class="mob-tx-footer">
                    <label style="display:inline-flex;align-items:center;gap:0.35rem;cursor:pointer;">
                      <input type="checkbox" class="chk-tx-row" data-id="${tx.id}" ${state.selectedTxIds.has(tx.id) ? 'checked' : ''} />
                      <span class="ref-badge">${escapeHtml(tx.ref_code)}</span>
                    </label>
                    <div class="action-btn-group">
                      ${
                        !isTransfer
                          ? `<button class="icon-btn btn-edit-tx" data-id="${tx.id}" type="button">✏️ Edit</button>`
                          : ''
                      }
                      <button class="icon-btn btn-del-tx" data-id="${tx.id}" type="button">🗑️ Hapus</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('');

    const mobCloseHtml = `
      <div class="mob-tx-card" style="background:#eff6ff;border-left:4px solid #2563eb;">
        <div class="mob-tx-top">
          <div>
            <div class="mob-tx-title">Saldo Akhir Periode (${summary.transaction_count} Trx)</div>
            <div class="mob-tx-meta">Masuk: ${formatRupiah(summary.total_debit)} | Keluar: ${formatRupiah(summary.total_credit)}</div>
          </div>
          <div class="mob-tx-amount-col">
            <div class="mob-tx-amount text-primary">${formatRupiah(summary.closing_balance)}</div>
          </div>
        </div>
      </div>
    `;

    mobileFeed.innerHTML = mobOpenHtml + mobRowsHtml + mobCloseHtml;
  }

  document.querySelectorAll('.chk-tx-row').forEach((chk) => {
    chk.addEventListener('change', () => {
      const id = Number(chk.dataset.id);
      if (chk.checked) state.selectedTxIds.add(id);
      else state.selectedTxIds.delete(id);
      document.querySelectorAll(`.chk-tx-row[data-id="${id}"]`).forEach((el) => {
        el.checked = chk.checked;
      });
      updateSelectedTxButton();
    });
  });
  updateSelectedTxButton();

  document.querySelectorAll('#bkuTableBody .btn-edit-tx, #mobileBkuFeed .btn-edit-tx').forEach((btn) => {
    btn.addEventListener('click', () => openEditTransactionModal(Number(btn.dataset.id)));
  });

  document.querySelectorAll('#bkuTableBody .btn-del-tx, #mobileBkuFeed .btn-del-tx').forEach((btn) => {
    btn.addEventListener('click', () => handleDeleteTransaction(Number(btn.dataset.id)));
  });
}

function renderAccountsAndReconTab() {
  const tbody = document.getElementById('accountsDetailTableBody');
  tbody.innerHTML = state.accounts
    .map(
      (acc) => `
      <tr>
        <td>
          <div style="display:flex;align-items:center;gap:0.5rem;">
            <span class="acc-dot" style="background:${escapeHtml(acc.color)};width:10px;height:10px;"></span>
            <div>
              <strong>${escapeHtml(acc.name)}</strong>
              <div class="tx-desc-sub">${escapeHtml(acc.code)} ${acc.account_number ? '• ' + escapeHtml(acc.account_number) : ''}</div>
            </div>
          </div>
        </td>
        <td><span class="account-badge-type">${escapeHtml(acc.type)}</span></td>
        <td class="text-right">${formatRupiah(acc.initial_balance)}</td>
        <td class="text-right text-success">${formatRupiah(acc.total_debit)}</td>
        <td class="text-right text-danger">${formatRupiah(acc.total_credit)}</td>
        <td class="text-right" style="font-weight:800;">${formatRupiah(acc.current_balance)}</td>
        <td class="text-center">
          <div class="action-btn-group">
            <button class="icon-btn btn-edit-acc" data-id="${acc.id}" title="Edit Akun">✏️</button>
            <button class="icon-btn btn-del-acc" data-id="${acc.id}" title="Hapus Akun">🗑️</button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');

  tbody.querySelectorAll('.btn-edit-acc').forEach((btn) => {
    btn.addEventListener('click', () => openEditAccountModal(Number(btn.dataset.id)));
  });
  tbody.querySelectorAll('.btn-del-acc').forEach((btn) => {
    btn.addEventListener('click', () => handleDeleteAccount(Number(btn.dataset.id)));
  });

  // Populate Reconciliation Account Select
  const reconSelect = document.getElementById('reconAccountId');
  const currentSelected = reconSelect.value || (state.accounts[0] ? String(state.accounts[0].id) : '');
  reconSelect.innerHTML = state.accounts
    .map(
      (a) =>
        `<option value="${a.id}" ${String(a.id) === String(currentSelected) ? 'selected' : ''}>${escapeHtml(a.code)} — ${escapeHtml(a.name)}</option>`
    )
    .join('');

  if (!document.getElementById('reconDate').value) {
    document.getElementById('reconDate').value = getTodayISO();
  }

  updateReconPreview();

  // Render Reconciliation History
  const histBody = document.getElementById('reconciliationHistoryBody');
  if (!state.reconciliations || state.reconciliations.length === 0) {
    histBody.innerHTML = `<tr><td colspan="8" class="text-center text-muted" style="padding:1.5rem;">Belum ada riwayat rekonsiliasi saldo.</td></tr>`;
  } else {
    histBody.innerHTML = state.reconciliations
      .map((r) => {
        const statusBadge =
          r.status === 'MATCHED'
            ? '<span class="ref-badge" style="background:#dcfce7;color:#15803d;">✓ COCOK</span>'
            : r.status === 'ADJUSTED'
            ? '<span class="ref-badge" style="background:#dbeafe;color:#1d4ed8;">⚖️ DISESUAIKAN OTOMATIS</span>'
            : '<span class="ref-badge" style="background:#fef2f2;color:#dc2626;">! SELISIH DICATAT</span>';
        return `
          <tr>
            <td>${escapeHtml(r.created_at)}</td>
            <td>${formatDateID(r.recon_date)}</td>
            <td><strong>${escapeHtml(r.account_name)}</strong> (${escapeHtml(r.account_code)})</td>
            <td class="text-right">${formatRupiah(r.system_balance)}</td>
            <td class="text-right"><strong>${formatRupiah(r.actual_balance)}</strong></td>
            <td class="text-right ${r.difference === 0 ? 'text-success' : 'text-danger'}">
              ${r.difference === 0 ? 'Rp 0' : formatRupiah(r.difference, true)}
            </td>
            <td>${statusBadge}</td>
            <td>${escapeHtml(r.notes || '-')}</td>
          </tr>
        `;
      })
      .join('');
  }
}

function updateReconPreview() {
  const accId = Number(document.getElementById('reconAccountId').value);
  const acc = state.accounts.find((a) => a.id === accId);
  const sysDisplay = document.getElementById('reconSystemBalanceDisplay');
  const diffDisplay = document.getElementById('reconDiffDisplay');
  const actualInput = document.getElementById('reconActualBalance');

  if (!acc) {
    sysDisplay.textContent = 'Rp 0';
    diffDisplay.textContent = 'Rp 0';
    return;
  }

  sysDisplay.textContent = formatRupiah(acc.current_balance);
  const rawActual = actualInput.value;
  if (rawActual === '') {
    diffDisplay.textContent = 'Masukkan saldo aktual';
    diffDisplay.className = 'recon-metric-val text-muted';
    return;
  }

  const actual = Math.round(Number(rawActual));
  const diff = actual - acc.current_balance;
  if (diff === 0) {
    diffDisplay.textContent = 'Rp 0 (Cocok 100%)';
    diffDisplay.className = 'recon-metric-val text-success';
  } else if (diff > 0) {
    diffDisplay.textContent = `${formatRupiah(diff, true)} (Fisik Lebih Banyak)`;
    diffDisplay.className = 'recon-metric-val text-primary';
  } else {
    diffDisplay.textContent = `${formatRupiah(diff, true)} (Fisik Kurang / Selisih)`;
    diffDisplay.className = 'recon-metric-val text-danger';
  }
}

function renderIntegratedReportTab() {
  if (!state.report) return;
  const { summary, transactions, account_breakdown, category_breakdown } = state.report;

  const ownerName = document.getElementById('reportOwnerName').value || 'Pembukuan Keuangan Pribadi & Harian';
  const signerName = document.getElementById('reportSignerName').value || 'Pengelola Kas';
  document.getElementById('printOwnerSubtitle').textContent = ownerName;
  document.getElementById('printSignerDisplay').textContent = signerName;

  const periodStr =
    state.filters.start_date || state.filters.end_date
      ? `${state.filters.start_date ? formatDateID(state.filters.start_date) : 'Awal'} s/d ${
          state.filters.end_date ? formatDateID(state.filters.end_date) : 'Sekarang'
        }`
      : 'Semua Waktu (Keseluruhan)';
  document.getElementById('printPeriodText').textContent = periodStr;

  const selectedAcc = state.accounts.find((a) => String(a.id) === String(state.filters.account_id));
  document.getElementById('printAccountScopeText').textContent = selectedAcc
    ? `${selectedAcc.code} — ${selectedAcc.name}`
    : 'Semua Akun Kas, Bank & E-Wallet (Gabungan)';

  const nowStr = new Date().toLocaleString('id-ID', {
    dateStyle: 'long',
    timeStyle: 'short'
  });
  document.getElementById('printTimestampText').textContent = nowStr;
  document.getElementById('printSignDate').textContent = `Dicetak tanggal: ${formatDateID(getTodayISO())}`;

  // Bagian I: Ringkasan Eksekutif
  document.getElementById('repOpening').textContent = formatRupiah(summary.opening_balance);
  document.getElementById('repTotalDebit').textContent = formatRupiah(summary.total_debit, true);
  document.getElementById('repPureInNote').textContent =
    `Pemasukan Murni: ${formatRupiah(summary.pure_income)} | Transfer Masuk: ${formatRupiah(summary.transfer_in)}`;

  document.getElementById('repTotalCredit').textContent = '- ' + formatRupiah(summary.total_credit);
  document.getElementById('repPureOutNote').textContent =
    `Pengeluaran Murni: ${formatRupiah(summary.pure_expense)} | Transfer Keluar: ${formatRupiah(summary.transfer_out)}`;

  document.getElementById('repClosing').textContent = formatRupiah(summary.closing_balance);
  document.getElementById('repNetCashflowNote').textContent =
    `Selisih Pemasukan - Pengeluaran Murni: ${formatRupiah(summary.net_cashflow, true)}`;

  // Initialize Month & Year Pickers if empty
  const monthPicker = document.getElementById('exportMonthPicker');
  const yearPicker = document.getElementById('exportYearPicker');
  const todayIso = getTodayISO();
  if (monthPicker && !monthPicker.value) {
    monthPicker.value = state.filters.start_date
      ? state.filters.start_date.slice(0, 7)
      : todayIso.slice(0, 7);
  }
  if (yearPicker && !yearPicker.value) {
    yearPicker.value = state.filters.start_date
      ? state.filters.start_date.slice(0, 4)
      : todayIso.slice(0, 4);
  }

  // Render Rekapitulasi 12 Bulan (Januari - Desember) & Tombol Export PDF Perbulan
  const yearlyBody = document.getElementById('repYearlyMonthlyBody');
  const yearlyTitle = document.getElementById('repYearlyRecapTitle');
  if (yearlyBody && state.yearly_recap && Array.isArray(state.yearly_recap.months)) {
    if (yearlyTitle) {
      yearlyTitle.textContent = `REKAPITULASI ARUS KAS PERBULAN — TAHUN ${state.yearly_recap.year}`;
    }
    yearlyBody.innerHTML = state.yearly_recap.months
      .map((m) => {
        const netTr = m.transfer_in - m.transfer_out;
        return `
          <tr>
            <td><strong>${escapeHtml(m.month_name)} ${state.yearly_recap.year}</strong></td>
            <td class="text-center">${m.tx_count}</td>
            <td class="text-right">${formatRupiah(m.opening_balance)}</td>
            <td class="text-right ${m.pure_income > 0 ? 'text-success' : ''}">${formatRupiah(m.pure_income)}</td>
            <td class="text-right ${m.pure_expense > 0 ? 'text-danger' : ''}">${formatRupiah(m.pure_expense)}</td>
            <td class="text-right">${formatRupiah(netTr, true)}</td>
            <td class="text-right"><strong>${formatRupiah(m.closing_balance)}</strong></td>
            <td class="text-center no-print">
              <button type="button" class="btn btn-sm btn-outline btn-month-pdf" data-month="${escapeHtml(m.month_code)}" title="Unduh PDF Bulan ${escapeHtml(m.month_name)}">
                📄 PDF
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    yearlyBody.querySelectorAll('.btn-month-pdf').forEach((btn) => {
      btn.addEventListener('click', () => {
        downloadPdfReport({ mode: 'MONTHLY', month: btn.dataset.month });
      });
    });
  }

  // Bagian II: Rekapitulasi per Akun
  const accBody = document.getElementById('repAccountBreakdownBody');
  const accFoot = document.getElementById('repAccountBreakdownFoot');

  let sumOpen = 0,
    sumIn = 0,
    sumOut = 0,
    sumTrIn = 0,
    sumTrOut = 0,
    sumClose = 0;

  accBody.innerHTML = account_breakdown
    .map((a) => {
      sumOpen += a.opening_balance;
      sumIn += a.income;
      sumOut += a.expense;
      sumTrIn += a.transfer_in;
      sumTrOut += a.transfer_out;
      sumClose += a.closing_balance;

      return `
        <tr>
          <td><strong>${escapeHtml(a.code)}</strong></td>
          <td>${escapeHtml(a.name)}</td>
          <td>${escapeHtml(a.type)}</td>
          <td class="text-right">${formatRupiah(a.opening_balance)}</td>
          <td class="text-right text-success">${formatRupiah(a.income)}</td>
          <td class="text-right text-danger">${formatRupiah(a.expense)}</td>
          <td class="text-right">${formatRupiah(a.transfer_in)}</td>
          <td class="text-right">${formatRupiah(a.transfer_out)}</td>
          <td class="text-right"><strong>${formatRupiah(a.closing_balance)}</strong></td>
        </tr>
      `;
    })
    .join('');

  accFoot.innerHTML = `
    <tr>
      <td colspan="3" class="text-right">TOTAL SELURUH AKUN:</td>
      <td class="text-right">${formatRupiah(sumOpen)}</td>
      <td class="text-right text-success">${formatRupiah(sumIn)}</td>
      <td class="text-right text-danger">${formatRupiah(sumOut)}</td>
      <td class="text-right">${formatRupiah(sumTrIn)}</td>
      <td class="text-right">${formatRupiah(sumTrOut)}</td>
      <td class="text-right text-primary">${formatRupiah(sumClose)}</td>
    </tr>
  `;

  // Bagian III: Rekapitulasi per Kategori
  const inCats = category_breakdown.filter((c) => c.direction === 'IN');
  const outCats = category_breakdown.filter((c) => c.direction === 'OUT');

  const renderCatRows = (items, emptyMsg) => {
    if (items.length === 0) {
      return `<tr><td colspan="4" class="text-center text-muted">${emptyMsg}</td></tr>`;
    }
    return items
      .map(
        (c) => `
        <tr>
          <td>${escapeHtml(c.category_icon)} ${escapeHtml(c.category_name)}</td>
          <td class="text-center">${c.tx_count}</td>
          <td class="text-right"><strong>${formatRupiah(c.total_amount)}</strong></td>
          <td class="text-right">${c.percentage}%</td>
        </tr>
      `
      )
      .join('');
  };

  document.getElementById('repCategoryInBody').innerHTML = renderCatRows(
    inCats,
    'Tidak ada pemasukan pada periode ini'
  );
  document.getElementById('repCategoryOutBody').innerHTML = renderCatRows(
    outCats,
    'Tidak ada pengeluaran pada periode ini'
  );

  // Bagian IV: Rincian Buku Kas Umum di Laporan
  const repLedgerBody = document.getElementById('repLedgerBody');
  const repLedgerFoot = document.getElementById('repLedgerFoot');

  const openingRepRow = `
    <tr class="row-opening">
      <td class="text-center">-</td>
      <td>SALDO-AWAL</td>
      <td>${state.filters.start_date ? formatDateID(state.filters.start_date) : 'Awal'}</td>
      <td>${selectedAcc ? escapeHtml(selectedAcc.name) : 'Semua Akun'}</td>
      <td>Saldo Awal</td>
      <td><strong>Saldo Awal Periode</strong></td>
      <td class="text-right">-</td>
      <td class="text-right">-</td>
      <td class="text-right"><strong>${formatRupiah(summary.opening_balance)}</strong></td>
    </tr>
  `;

  repLedgerBody.innerHTML =
    openingRepRow +
    transactions
      .map(
        (tx, idx) => `
        <tr>
          <td class="text-center">${idx + 1}</td>
          <td>${escapeHtml(tx.ref_code)}</td>
          <td>${formatDateID(tx.tx_date)}</td>
          <td>${escapeHtml(tx.account_name)}</td>
          <td>${escapeHtml(tx.category_name || '-')}</td>
          <td>${escapeHtml(tx.description)}${tx.notes ? ` (${escapeHtml(tx.notes)})` : ''}</td>
          <td class="text-right">${tx.debit > 0 ? formatRupiah(tx.debit) : '-'}</td>
          <td class="text-right">${tx.credit > 0 ? formatRupiah(tx.credit) : '-'}</td>
          <td class="text-right"><strong>${formatRupiah(tx.running_balance)}</strong></td>
        </tr>
      `
      )
      .join('');

  repLedgerFoot.innerHTML = `
    <tr>
      <td colspan="6" class="text-right">TOTAL MUTASI &amp; SALDO AKHIR PERIODE:</td>
      <td class="text-right text-success">${formatRupiah(summary.total_debit)}</td>
      <td class="text-right text-danger">${formatRupiah(summary.total_credit)}</td>
      <td class="text-right text-primary">${formatRupiah(summary.closing_balance)}</td>
    </tr>
  `;
}

function renderSettingsTab() {
  const tbody = document.getElementById('categoriesTableBody');
  tbody.innerHTML = state.categories
    .map(
      (c) => `
      <tr>
        <td><strong>${escapeHtml(c.icon)} ${escapeHtml(c.name)}</strong></td>
        <td>
          <span class="ref-badge" style="${
            c.type === 'IN'
              ? 'background:#dcfce7;color:#15803d;'
              : c.type === 'OUT'
              ? 'background:#fef2f2;color:#dc2626;'
              : ''
          }">
            ${c.type === 'IN' ? 'Pemasukan (IN)' : c.type === 'OUT' ? 'Pengeluaran (OUT)' : 'Sistem'}
          </span>
        </td>
        <td class="text-center">
          ${
            c.is_system
              ? '<span class="text-muted" style="font-size:0.75rem;">Sistem</span>'
              : `<button class="icon-btn btn-del-cat" data-id="${c.id}" title="Hapus Kategori">🗑️</button>`
          }
        </td>
      </tr>
    `
    )
    .join('');

  tbody.querySelectorAll('.btn-del-cat').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        const res = await apiRequest(`/api/categories/${btn.dataset.id}`, { method: 'DELETE' });
        state.categories = res.categories;
        renderAll();
        showToast('Kategori berhasil dihapus.');
      } catch (err) {
        showToast(err.message, true);
      }
    });
  });
}

/* ========================================================================= */
/* MODALS & CRUD ACTIONS                                                     */
/* ========================================================================= */

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function setTxModalType(type) {
  document.getElementById('txType').value = type;
  const btnIn = document.getElementById('switchTypeIn');
  const btnOut = document.getElementById('switchTypeOut');

  btnIn.className = `tx-type-btn ${type === 'IN' ? 'active-in' : ''}`;
  btnOut.className = `tx-type-btn ${type === 'OUT' ? 'active-out' : ''}`;

  const catSelect = document.getElementById('txCategoryId');
  const filteredCats = state.categories.filter((c) => c.type === type);
  catSelect.innerHTML = filteredCats
    .map((c) => `<option value="${c.id}">${escapeHtml(c.icon)} ${escapeHtml(c.name)}</option>`)
    .join('');
}

function openNewTransactionModal(defaultType = 'IN') {
  document.getElementById('txId').value = '';
  document.getElementById('txModalTitle').textContent =
    defaultType === 'IN' ? '＋ Catat Kas Masuk (Pemasukan)' : '－ Catat Kas Keluar (Pengeluaran)';

  document.getElementById('txDate').value = getTodayISO();
  document.getElementById('txTime').value = getCurrentTimeHHMM();
  document.getElementById('txAmount').value = '';
  document.getElementById('txDescription').value = '';
  document.getElementById('txNotes').value = '';

  const accSelect = document.getElementById('txAccountId');
  const defaultAccId = state.filters.account_id || (state.accounts[0] ? state.accounts[0].id : '');
  accSelect.innerHTML = state.accounts
    .map(
      (a) =>
        `<option value="${a.id}" ${String(a.id) === String(defaultAccId) ? 'selected' : ''}>${escapeHtml(a.name)} (${formatRupiah(a.current_balance)})</option>`
    )
    .join('');

  setTxModalType(defaultType);
  openModal('txModal');
  setTimeout(() => document.getElementById('txAmount').focus(), 60);
}

function openEditTransactionModal(txId) {
  if (!state.report) return;
  const tx = state.report.transactions.find((t) => t.id === txId);
  if (!tx) return;

  const baseType = tx.type.includes('IN') ? 'IN' : 'OUT';
  document.getElementById('txId').value = tx.id;
  document.getElementById('txModalTitle').textContent = `Edit Transaksi (${tx.ref_code})`;
  document.getElementById('txDate').value = tx.tx_date;
  document.getElementById('txTime').value = tx.tx_time;
  document.getElementById('txAmount').value = tx.amount;
  document.getElementById('txDescription').value = tx.description;
  document.getElementById('txNotes').value = tx.notes || '';

  const accSelect = document.getElementById('txAccountId');
  accSelect.innerHTML = state.accounts
    .map(
      (a) =>
        `<option value="${a.id}" ${a.id === tx.account_id ? 'selected' : ''}>${escapeHtml(a.name)} (${formatRupiah(a.current_balance)})</option>`
    )
    .join('');

  setTxModalType(baseType);
  if (tx.category_id) {
    document.getElementById('txCategoryId').value = String(tx.category_id);
  }
  openModal('txModal');
}

async function handleDeleteTransaction(txId) {
  if (!confirm('Hapus transaksi ini? Saldo akun dan laporan Buku Kas Umum akan otomatis diperbarui.')) {
    return;
  }
  try {
    await apiRequest(`/api/transactions/${txId}`, { method: 'DELETE' });
    await refreshReportAndAccounts();
    showToast('Transaksi berhasil dihapus & saldo diperbarui.');
  } catch (err) {
    showToast(err.message, true);
  }
}

function openTransferModal() {
  if (state.accounts.length < 2) {
    showToast('Minimal harus ada 2 akun kas/bank untuk melakukan mutasi antar akun.', true);
    return;
  }
  const fromSel = document.getElementById('trFromAccount');
  const toSel = document.getElementById('trToAccount');

  const optionsHtml = state.accounts
    .map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${formatRupiah(a.current_balance)})</option>`)
    .join('');

  fromSel.innerHTML = optionsHtml;
  toSel.innerHTML = optionsHtml;
  fromSel.value = String(state.accounts[0].id);
  toSel.value = String(state.accounts[1].id);

  document.getElementById('trDate').value = getTodayISO();
  document.getElementById('trTime').value = getCurrentTimeHHMM();
  document.getElementById('trAmount').value = '';
  document.getElementById('trDescription').value = '';
  document.getElementById('trNotes').value = '';

  openModal('transferModal');
}

function openAddAccountModal() {
  document.getElementById('accId').value = '';
  document.getElementById('accountModalTitle').textContent = 'Tambah Akun Kas / Bank Baru';
  document.getElementById('accName').value = '';
  document.getElementById('accType').value = 'TUNAI';
  document.getElementById('accColor').value = '#2563eb';
  document.getElementById('accNumber').value = '';
  document.getElementById('accInitialBalance').value = '0';
  openModal('accountModal');
}

function openEditAccountModal(accId) {
  const acc = state.accounts.find((a) => a.id === accId);
  if (!acc) return;
  document.getElementById('accId').value = acc.id;
  document.getElementById('accountModalTitle').textContent = `Edit Akun (${acc.code})`;
  document.getElementById('accName').value = acc.name;
  document.getElementById('accType').value = acc.type;
  document.getElementById('accColor').value = acc.color || '#2563eb';
  document.getElementById('accNumber').value = acc.account_number || '';
  document.getElementById('accInitialBalance').value = acc.initial_balance;
  openModal('accountModal');
}

async function handleDeleteAccount(accId) {
  if (!confirm('Hapus akun ini? (Hanya akun tanpa riwayat transaksi yang dapat dihapus)')) return;
  try {
    await apiRequest(`/api/accounts/${accId}`, { method: 'DELETE' });
    await refreshReportAndAccounts();
    showToast('Akun berhasil dihapus.');
  } catch (err) {
    showToast(err.message, true);
  }
}

/* ========================================================================= */
/* CSV / EXCEL EXPORT                                                        */
/* ========================================================================= */

function exportReportToCSV() {
  if (!state.report) return;
  const { summary, transactions } = state.report;

  const lines = [];
  lines.push(['LAPORAN BUKU KAS UMUM & MUTASI KEUANGAN']);
  lines.push([
    'Periode',
    `${state.filters.start_date || 'Awal'} s/d ${state.filters.end_date || 'Sekarang'}`
  ]);
  lines.push(['Saldo Awal Periode', summary.opening_balance]);
  lines.push(['Total Kas Masuk (Debit)', summary.total_debit]);
  lines.push(['Total Kas Keluar (Kredit)', summary.total_credit]);
  lines.push(['Saldo Akhir Periode', summary.closing_balance]);
  lines.push([]);
  lines.push([
    'No',
    'No Referensi',
    'Tanggal',
    'Jam',
    'Kode Akun',
    'Nama Akun',
    'Jenis Transaksi',
    'Kategori',
    'Uraian / Keterangan',
    'Catatan',
    'Debit (Masuk)',
    'Kredit (Keluar)',
    'Saldo Berjalan'
  ]);

  lines.push([
    '-',
    'SALDO-AWAL',
    state.filters.start_date || '-',
    '-',
    '-',
    state.filters.account_id ? 'Akun Terpilih' : 'Semua Akun',
    'SALDO AWAL',
    '-',
    'Saldo Awal Periode',
    '',
    0,
    0,
    summary.opening_balance
  ]);

  transactions.forEach((tx, idx) => {
    lines.push([
      idx + 1,
      tx.ref_code,
      tx.tx_date,
      tx.tx_time,
      tx.account_code,
      tx.account_name,
      tx.type,
      tx.category_name || '-',
      tx.description,
      tx.notes || '',
      tx.debit,
      tx.credit,
      tx.running_balance
    ]);
  });

  lines.push([
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    'TOTAL MUTASI & SALDO AKHIR',
    '',
    summary.total_debit,
    summary.total_credit,
    summary.closing_balance
  ]);

  const csvContent =
    '\uFEFF' +
    lines
      .map((row) =>
        row
          .map((cell) => {
            const str = String(cell ?? '').replace(/"/g, '""');
            return `"${str}"`;
          })
          .join(',')
      )
      .join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Laporan_Buku_Kas_Umum_${getTodayISO()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast('File CSV (kompatibel Microsoft Excel) berhasil diunduh.');
}

/* ========================================================================= */
/* EVENT LISTENERS INITIALIZATION                                            */
/* ========================================================================= */

function switchTab(tabId) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  document.querySelectorAll('.mob-nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mobTab === tabId);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === tabId);
  });
  if (tabId === 'tab-settings') {
    loadSecurityStatus();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function loadSecurityStatus() {
  const container = document.getElementById('securityEventsContainer');
  if (!container) return;
  try {
    const res = await apiRequest('/api/security/status');
    const events = (res.security && res.security.blocked_events) || [];
    if (events.length === 0) {
      container.innerHTML = '✓ AMAN — 0 serangan siber terdeteksi. Seluruh lapisan WAF, Anti-SQLi & Anti-PHP2Shell aktif.';
    } else {
      container.innerHTML = events
        .map(
          (ev) =>
            `<div>[${escapeHtml(ev.timestamp.slice(11, 19))}] <strong>DIBLOKIR (${escapeHtml(ev.type)})</strong>: ${escapeHtml(ev.detail)} — Path: ${escapeHtml(ev.path)}</div>`
        )
        .join('');
    }
  } catch {
    // Ignore if locked
  }
}

function renderRemoteTunnelStatus(tunnel, pinEnabled) {
  const statusBox = document.getElementById('remoteTunnelStatusBox');
  const pinPrompt = document.getElementById('remoteTunnelPinPrompt');
  const btnStart = document.getElementById('btnStartRemoteTunnel');
  const btnStop = document.getElementById('btnStopRemoteTunnel');
  if (!statusBox) return;

  if (!pinEnabled) {
    pinPrompt?.classList.remove('hidden');
  } else {
    pinPrompt?.classList.add('hidden');
  }

  const t = tunnel || { status: 'STOPPED', public_url: null };

  if (t.status === 'ONLINE' && t.public_url) {
    btnStart?.classList.add('hidden');
    btnStop?.classList.remove('hidden');
    statusBox.innerHTML = `
      <div class="mobile-url-item" style="border-color: #2563eb; background: #ffffff;">
        <div>
          <div class="tx-desc-sub" style="color: #16a34a; font-weight: 700;">
            ● AKTIF — Dapat Diakses dari Luar Wi-Fi (4G/5G/Internet)
          </div>
          <a href="${escapeHtml(t.public_url)}" target="_blank" class="mobile-url-link">${escapeHtml(t.public_url)}</a>
        </div>
        <button type="button" class="btn btn-sm btn-primary btn-copy-url" data-url="${escapeHtml(t.public_url)}">
          📋 Salin Link Luar
        </button>
      </div>
    `;
    statusBox.querySelectorAll('.btn-copy-url').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.url);
          showToast(`Link Akses Luar disalin: ${btn.dataset.url}`);
        } catch {
          showToast(`Ketik di HP: ${btn.dataset.url}`);
        }
      });
    });
  } else if (t.status === 'STARTING') {
    btnStart?.classList.remove('hidden');
    if (btnStart) btnStart.textContent = '⏳ Sedang Menghubungkan Tunnel HTTPS...';
    btnStop?.classList.remove('hidden');
    statusBox.innerHTML = `
      <div class="mobile-url-item">
        <div>
          <div class="tx-desc-sub">Status Tunnel</div>
          <strong>⏳ Sedang membuat jalur HTTPS aman ke internet...</strong>
        </div>
      </div>
    `;
  } else if (t.status === 'ERROR') {
    btnStart?.classList.remove('hidden');
    if (btnStart) btnStart.textContent = '🚀 Coba Lagi Aktifkan Link Akses Luar';
    btnStop?.classList.add('hidden');
    statusBox.innerHTML = `
      <div class="mobile-url-item" style="border-color: #fca5a5; background: #fef2f2;">
        <div>
          <div class="tx-desc-sub" style="color: #dc2626;">Gagal terhubung</div>
          <strong>${escapeHtml(t.error || 'Pastikan PC terhubung ke internet.')}</strong>
        </div>
      </div>
    `;
  } else {
    btnStart?.classList.remove('hidden');
    if (btnStart) btnStart.textContent = '🚀 Aktifkan Link Akses Luar (HTTPS)';
    btnStop?.classList.add('hidden');
    statusBox.innerHTML = `
      <div class="mobile-url-item">
        <div>
          <div class="tx-desc-sub">Status Akses Luar Wi-Fi</div>
          <strong>Belum Aktif — Klik tombol di bawah untuk membuat link HTTPS</strong>
        </div>
      </div>
    `;
  }
}

async function openMobileAccessModal() {
  const container = document.getElementById('mobileUrlsList');
  const lanUrls = (state.network && state.network.lan_urls) || [];

  if (lanUrls.length === 0) {
    container.innerHTML = `
      <div class="mobile-url-item">
        <div>
          <div class="tx-desc-sub">Tidak ditemukan IP Wi-Fi / LAN aktif</div>
          <strong>Pastikan Laptop/PC terhubung ke Wi-Fi atau Hotspot HP</strong>
        </div>
      </div>
    `;
  } else {
    container.innerHTML = lanUrls
      .map(
        (item) => `
        <div class="mobile-url-item">
          <div>
            <div class="tx-desc-sub">Jaringan: <strong>${escapeHtml(item.interface)}</strong></div>
            <a href="${escapeHtml(item.url)}" target="_blank" class="mobile-url-link">${escapeHtml(item.url)}</a>
          </div>
          <button type="button" class="btn btn-sm btn-primary btn-copy-url" data-url="${escapeHtml(item.url)}">
            📋 Salin Link
          </button>
        </div>
      `
      )
      .join('');

    container.querySelectorAll('.btn-copy-url').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.url);
          showToast(`Tautan ${btn.dataset.url} disalin!`);
        } catch {
          showToast(`Ketik di HP: ${btn.dataset.url}`);
        }
      });
    });
  }

  renderRemoteTunnelStatus(state.network?.tunnel, state.pin_enabled);
  openModal('mobileAccessModal');

  try {
    const res = await apiRequest('/api/tunnel/status');
    if (state.network) state.network.tunnel = res.tunnel;
    state.pin_enabled = res.pin_enabled;
    renderRemoteTunnelStatus(res.tunnel, res.pin_enabled);
  } catch {
    // ignore
  }
}

async function downloadPdfReport(opts = {}) {
  const mode = (opts.mode || 'CUSTOM').toUpperCase();
  const params = new URLSearchParams();
  params.set('mode', mode);
  if (state.filters.account_id) {
    params.set('account_id', state.filters.account_id);
  }
  const ownerInput = document.getElementById('reportOwnerName');
  const signerInput = document.getElementById('reportSignerName');
  if (ownerInput && ownerInput.value) params.set('owner', ownerInput.value);
  if (signerInput && signerInput.value) params.set('signer', signerInput.value);

  if (mode === 'MONTHLY') {
    const month = opts.month || document.getElementById('exportMonthPicker')?.value || getTodayISO().slice(0, 7);
    params.set('month', month);
  } else if (mode === 'YEARLY') {
    const year = opts.year || document.getElementById('exportYearPicker')?.value || String(new Date().getFullYear());
    params.set('year', String(year));
  } else {
    if (state.filters.start_date) params.set('start_date', state.filters.start_date);
    if (state.filters.end_date) params.set('end_date', state.filters.end_date);
    if (state.filters.type && state.filters.type !== 'ALL') params.set('type', state.filters.type);
    if (state.filters.category_id && state.filters.category_id !== 'ALL') params.set('category_id', state.filters.category_id);
  }

  try {
    showToast('Menyiapkan dokumen PDF resmi...');
    const headers = {};
    const savedToken = localStorage.getItem('sikas_session_token') || '';
    const savedPin = localStorage.getItem('sikas_access_pin') || '';
    if (savedToken) headers['X-Session-Token'] = savedToken;
    if (savedPin) headers['X-Access-Pin'] = savedPin;

    const response = await fetch(`/api/report/pdf?${params.toString()}`, { headers });
    if (response.status === 401) {
      openModal('pinUnlockModal');
      throw new Error('Silakan masukkan PIN Privasi terlebih dahulu.');
    }
    if (!response.ok) {
      const errJson = await response.json().catch(() => ({}));
      throw new Error(errJson.error || 'Gagal membuat dokumen PDF');
    }

    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="?([^"]+)"?/i);
    const filename = fnMatch ? fnMatch[1] : `Laporan_Kas_${mode}_${getTodayISO()}.pdf`;

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    showToast(`File PDF berhasil diunduh: ${filename}`);
  } catch (err) {
    showToast(err.message, true);
  }
}

function openClearDataModal() {
  const wrongAccSelect = document.getElementById('clearWrongAccount');
  if (wrongAccSelect) {
    wrongAccSelect.innerHTML =
      '<option value="ALL">Semua Akun Kas & Bank</option>' +
      state.accounts.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('');
  }
  const wrongStart = document.getElementById('clearWrongStart');
  const wrongEnd = document.getElementById('clearWrongEnd');
  if (wrongStart && !wrongStart.value) wrongStart.value = getTodayISO();
  if (wrongEnd && !wrongEnd.value) wrongEnd.value = getTodayISO();
  openModal('clearDataModal');
}

document.addEventListener('DOMContentLoaded', () => {
  // Navigation tabs (Desktop & Mobile Bottom Nav)
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  document.querySelectorAll('.mob-nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.mobTab));
  });
  const mobFab = document.getElementById('btnMobileFabAdd');
  if (mobFab) {
    mobFab.addEventListener('click', () => openNewTransactionModal('OUT'));
  }

  // Mobile Filter Toggle
  const btnToggleFilter = document.getElementById('btnToggleMobileFilter');
  if (btnToggleFilter) {
    btnToggleFilter.addEventListener('click', () => {
      const body = document.getElementById('filterControlsBody');
      body.classList.toggle('mobile-open');
    });
  }

  // Quick action buttons
  document.getElementById('btnQuickIn').addEventListener('click', () => openNewTransactionModal('IN'));
  document.getElementById('btnQuickOut').addEventListener('click', () => openNewTransactionModal('OUT'));
  document.getElementById('btnQuickTransfer').addEventListener('click', openTransferModal);
  document.getElementById('btnQuickReconcile').addEventListener('click', () => {
    switchTab('tab-accounts');
    document.getElementById('reconActualBalance').focus();
  });
  document.getElementById('btnMobileAccess').addEventListener('click', openMobileAccessModal);

  document.getElementById('btnStartRemoteTunnel')?.addEventListener('click', async () => {
    const quickPinInput = document.getElementById('tunnelQuickPin');
    const newPin = quickPinInput ? quickPinInput.value.trim() : '';

    if (!state.pin_enabled && !newPin) {
      showToast('Masukkan PIN Keamanan (minimal 4 angka) terlebih dahulu agar link luar Anda aman.', true);
      quickPinInput?.focus();
      return;
    }

    try {
      renderRemoteTunnelStatus({ status: 'STARTING' }, state.pin_enabled);
      const res = await apiRequest('/api/tunnel/start', {
        method: 'POST',
        body: JSON.stringify({ new_pin: newPin || undefined })
      });
      if (res.session_token) {
        localStorage.setItem('sikas_session_token', res.session_token);
        if (newPin) localStorage.setItem('sikas_access_pin', newPin);
      }
      state.pin_enabled = res.pin_enabled;
      if (state.network) state.network.tunnel = res.tunnel;
      renderRemoteTunnelStatus(res.tunnel, state.pin_enabled);
      renderPinStatusCard();

      if (res.tunnel?.status === 'ONLINE' && res.tunnel?.public_url) {
        showToast(`Link Akses Luar Aktif: ${res.tunnel.public_url}`);
      } else if (res.tunnel?.status === 'ERROR') {
        showToast(res.tunnel.error || 'Gagal membuat link akses luar.', true);
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btnStopRemoteTunnel')?.addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/tunnel/stop', { method: 'POST' });
      if (state.network) state.network.tunnel = res.tunnel;
      renderRemoteTunnelStatus(res.tunnel, state.pin_enabled);
      showToast('Link Akses Luar (HTTPS Tunnel) telah dimatikan.');
    } catch (err) {
      showToast(err.message, true);
    }
  });
  const btnLockNow = document.getElementById('btnLockNow');
  if (btnLockNow) {
    btnLockNow.addEventListener('click', () => {
      localStorage.removeItem('sikas_access_pin');
      localStorage.removeItem('sikas_session_token');
      openModal('pinUnlockModal');
      showToast('Aplikasi telah dikunci.');
    });
  }
  const btnRefreshSec = document.getElementById('btnRefreshSecurity');
  if (btnRefreshSec) {
    btnRefreshSec.addEventListener('click', () => {
      loadSecurityStatus();
      showToast('Status keamanan diperbarui.');
    });
  }

  document.getElementById('btnAddAccountStrip').addEventListener('click', openAddAccountModal);
  document.getElementById('btnOpenAddAccount').addEventListener('click', openAddAccountModal);

  document.getElementById('btnSwitchToReport').addEventListener('click', () => {
    switchTab('tab-reports');
  });

  // Modal close handlers
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  // Transaction Type Switcher inside Modal
  document.getElementById('switchTypeIn').addEventListener('click', () => setTxModalType('IN'));
  document.getElementById('switchTypeOut').addEventListener('click', () => setTxModalType('OUT'));

  // Quick Amount Chips & Live Amount Preview
  const txAmountEl = document.getElementById('txAmount');
  const txPreviewEl = document.getElementById('txAmountLivePreview');
  const updateTxPreview = () => {
    if (txPreviewEl) {
      txPreviewEl.textContent = formatRupiah(Number(txAmountEl.value || 0));
    }
  };
  txAmountEl.addEventListener('input', updateTxPreview);

  const trAmountEl = document.getElementById('trAmount');
  const trPreviewEl = document.getElementById('trAmountLivePreview');
  if (trAmountEl && trPreviewEl) {
    trAmountEl.addEventListener('input', () => {
      trPreviewEl.textContent = formatRupiah(Number(trAmountEl.value || 0));
    });
  }

  document.querySelectorAll('.chip-amount').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.getElementById('txAmount').value = chip.dataset.val;
      updateTxPreview();
    });
  });

  // Filter Presets
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyDatePreset(btn.dataset.preset);
      refreshReportAndAccounts();
    });
  });

  // Filter Controls
  const onFilterChange = () => {
    state.filters.account_id = document.getElementById('filterAccount').value;
    state.filters.start_date = document.getElementById('filterStartDate').value;
    state.filters.end_date = document.getElementById('filterEndDate').value;
    state.filters.type = document.getElementById('filterType').value;
    state.filters.category_id = document.getElementById('filterCategory').value;
    state.filters.search = document.getElementById('filterSearch').value;
    refreshReportAndAccounts();
  };

  ['filterAccount', 'filterStartDate', 'filterEndDate', 'filterType', 'filterCategory'].forEach((id) => {
    document.getElementById(id).addEventListener('change', onFilterChange);
  });

  let searchTimeout = null;
  document.getElementById('filterSearch').addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(onFilterChange, 250);
  });

  // Submit Transaction Form
  document.getElementById('txForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const txId = document.getElementById('txId').value;
    const payload = {
      type: document.getElementById('txType').value,
      tx_date: document.getElementById('txDate').value,
      tx_time: document.getElementById('txTime').value,
      account_id: Number(document.getElementById('txAccountId').value),
      category_id: Number(document.getElementById('txCategoryId').value),
      amount: Number(document.getElementById('txAmount').value),
      description: document.getElementById('txDescription').value,
      notes: document.getElementById('txNotes').value
    };

    try {
      if (txId) {
        await apiRequest(`/api/transactions/${txId}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showToast('Transaksi berhasil diperbarui.');
      } else {
        await apiRequest('/api/transactions', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        showToast('Transaksi baru berhasil dicatat ke Buku Kas Umum.');
      }
      closeModal('txModal');
      await refreshReportAndAccounts();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Submit Transfer Form
  document.getElementById('transferForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      from_account_id: Number(document.getElementById('trFromAccount').value),
      to_account_id: Number(document.getElementById('trToAccount').value),
      tx_date: document.getElementById('trDate').value,
      tx_time: document.getElementById('trTime').value,
      amount: Number(document.getElementById('trAmount').value),
      description: document.getElementById('trDescription').value,
      notes: document.getElementById('trNotes').value
    };

    try {
      await apiRequest('/api/transfers', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      closeModal('transferModal');
      await refreshReportAndAccounts();
      showToast('Mutasi antar akun berhasil dicatat secara seimbang.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Submit Account Form
  document.getElementById('accountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const accId = document.getElementById('accId').value;
    const payload = {
      name: document.getElementById('accName').value,
      type: document.getElementById('accType').value,
      color: document.getElementById('accColor').value,
      account_number: document.getElementById('accNumber').value,
      initial_balance: Number(document.getElementById('accInitialBalance').value)
    };

    try {
      if (accId) {
        await apiRequest(`/api/accounts/${accId}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        showToast('Data akun berhasil diperbarui.');
      } else {
        await apiRequest('/api/accounts', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        showToast('Akun kas/bank baru berhasil ditambahkan.');
      }
      closeModal('accountModal');
      await refreshReportAndAccounts();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Reconciliation Live Preview & Submit
  document.getElementById('reconAccountId').addEventListener('change', updateReconPreview);
  document.getElementById('reconActualBalance').addEventListener('input', updateReconPreview);

  document.getElementById('reconcileForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      account_id: Number(document.getElementById('reconAccountId').value),
      recon_date: document.getElementById('reconDate').value,
      actual_balance: Number(document.getElementById('reconActualBalance').value),
      notes: document.getElementById('reconNotes').value,
      auto_adjust: document.getElementById('reconAutoAdjust').checked
    };

    try {
      const res = await apiRequest('/api/reconciliations', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      state.reconciliations = res.reconciliations;
      document.getElementById('reconActualBalance').value = '';
      document.getElementById('reconNotes').value = '';
      await refreshReportAndAccounts();
      showToast('Rekonsiliasi saldo berhasil disimpan & diverifikasi.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Category Form
  document.getElementById('categoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      type: document.getElementById('catType').value,
      icon: document.getElementById('catIcon').value || '🏷️',
      name: document.getElementById('catName').value
    };
    try {
      const res = await apiRequest('/api/categories', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      state.categories = res.categories;
      document.getElementById('catName').value = '';
      renderAll();
      showToast('Kategori baru berhasil ditambahkan.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Report Metadata & Export / Print buttons
  document.getElementById('reportOwnerName').addEventListener('input', renderIntegratedReportTab);
  document.getElementById('reportSignerName').addEventListener('input', renderIntegratedReportTab);
  document.getElementById('btnPrintReport').addEventListener('click', () => window.print());
  document.getElementById('btnExportCsvBku').addEventListener('click', exportReportToCSV);
  document.getElementById('btnExportCsvReport').addEventListener('click', exportReportToCSV);

  // PDF Export & Monthly/Yearly Report Controls
  const exportMonthPicker = document.getElementById('exportMonthPicker');
  const exportYearPicker = document.getElementById('exportYearPicker');
  if (exportMonthPicker && !exportMonthPicker.value) {
    exportMonthPicker.value = getTodayISO().slice(0, 7);
  }
  if (exportYearPicker && !exportYearPicker.value) {
    exportYearPicker.value = String(new Date().getFullYear());
  }

  document.getElementById('btnExportPdfBku')?.addEventListener('click', () => {
    downloadPdfReport({ mode: 'CUSTOM' });
  });
  document.getElementById('btnDownloadActivePdf')?.addEventListener('click', () => {
    downloadPdfReport({ mode: 'CUSTOM' });
  });
  document.getElementById('btnExportMonthlyPdf')?.addEventListener('click', () => {
    const month = document.getElementById('exportMonthPicker')?.value || getTodayISO().slice(0, 7);
    downloadPdfReport({ mode: 'MONTHLY', month });
  });
  document.getElementById('btnExportYearlyPdf')?.addEventListener('click', () => {
    const year = document.getElementById('exportYearPicker')?.value || String(new Date().getFullYear());
    downloadPdfReport({ mode: 'YEARLY', year });
  });
  document.getElementById('btnQuickExportYearTablePdf')?.addEventListener('click', () => {
    const year = document.getElementById('exportYearPicker')?.value || String(new Date().getFullYear());
    downloadPdfReport({ mode: 'YEARLY', year });
  });

  document.getElementById('btnViewMonthReport')?.addEventListener('click', () => {
    const month = document.getElementById('exportMonthPicker')?.value || getTodayISO().slice(0, 7);
    const [yr, mo] = month.split('-').map(Number);
    const lastDay = new Date(yr, mo, 0).getDate();
    state.filters.start_date = `${month}-01`;
    state.filters.end_date = `${month}-${String(lastDay).padStart(2, '0')}`;
    document.getElementById('filterStartDate').value = state.filters.start_date;
    document.getElementById('filterEndDate').value = state.filters.end_date;
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    refreshReportAndAccounts();
    showToast(`Menampilkan Laporan Bulanan: ${month}`);
  });

  document.getElementById('btnViewYearReport')?.addEventListener('click', () => {
    const year = document.getElementById('exportYearPicker')?.value || String(new Date().getFullYear());
    state.filters.start_date = `${year}-01-01`;
    state.filters.end_date = `${year}-12-31`;
    document.getElementById('filterStartDate').value = state.filters.start_date;
    document.getElementById('filterEndDate').value = state.filters.end_date;
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
    refreshReportAndAccounts();
    showToast(`Menampilkan Laporan Tahunan: ${year}`);
  });

  // Select-All & Multi-Delete Wrong Transactions
  const chkSelectAllTx = document.getElementById('chkSelectAllTx');
  if (chkSelectAllTx) {
    chkSelectAllTx.addEventListener('change', () => {
      const txs = state.report?.transactions || [];
      if (chkSelectAllTx.checked) {
        txs.forEach((t) => state.selectedTxIds.add(Number(t.id)));
      } else {
        state.selectedTxIds.clear();
      }
      document.querySelectorAll('.chk-tx-row').forEach((cb) => {
        cb.checked = chkSelectAllTx.checked;
      });
      updateSelectedTxButton();
    });
  }

  document.getElementById('btnDeleteSelectedTx')?.addEventListener('click', async () => {
    const ids = Array.from(state.selectedTxIds);
    if (ids.length === 0) return;
    if (
      !confirm(
        `Hapus ${ids.length} transaksi salah yang dicentang?\nSaldo akun kas & bank akan dikoreksi kembali secara akurat.`
      )
    ) {
      return;
    }
    try {
      const res = await apiRequest('/api/transactions/clear', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'SELECTED_IDS',
          ids,
          rollover_balance: false
        })
      });
      state.selectedTxIds.clear();
      await refreshReportAndAccounts();
      showToast(`Berhasil menghapus ${res.cleared_count} data transaksi yang salah.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Clear Data Modal Buttons
  ['btnOpenClearHeader', 'btnOpenClearBku', 'btnOpenClearReport'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', openClearDataModal);
  });

  document.getElementById('btnBackupPdfBeforeClear')?.addEventListener('click', () => {
    const now = new Date();
    const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const ym = `${prevMonthDate.getFullYear()}-${String(prevMonthDate.getMonth() + 1).padStart(2, '0')}`;
    downloadPdfReport({ mode: 'MONTHLY', month: ym });
  });

  document.getElementById('btnExecuteClearOld')?.addEventListener('click', async () => {
    const mode = document.getElementById('clearOldMode')?.value || 'OLDER_THAN_1_MONTH';
    const rollover = document.getElementById('clearOldRollover')?.checked !== false;
    const modeText =
      mode === 'OLDER_THAN_1_MONTH'
        ? 'yang sudah melewati 1 bulan (> 30 hari yang lalu)'
        : 'sebelum tanggal 1 bulan ini';
    const rolloverText = rollover
      ? 'Tutup Buku Otomatis AKTIF (Saldo saat ini tetap 100% utuh & akurat).'
      : 'Tutup Buku TIDAK aktif (Mutasi lama dihapus tanpa digulung ke saldo awal).';

    if (!confirm(`Yakin ingin menjalankan Clear Data Lama ${modeText}?\n\n${rolloverText}`)) {
      return;
    }

    try {
      const res = await apiRequest('/api/transactions/clear', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          rollover_balance: rollover
        })
      });
      closeModal('clearDataModal');
      await refreshReportAndAccounts();
      if (res.cleared_count > 0) {
        showToast(
          `Clear selesai! ${res.cleared_count} transaksi lama (< ${res.cutoff_date}) dibersihkan${
            res.rolled_over ? ' & saldo telah digulung akurat.' : '.'
          }`
        );
      } else {
        showToast(`Tidak ada transaksi lama sebelum ${res.cutoff_date} yang perlu dibersihkan.`);
      }
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btnExecuteClearWrong')?.addEventListener('click', async () => {
    const start_date = document.getElementById('clearWrongStart')?.value;
    const end_date = document.getElementById('clearWrongEnd')?.value;
    const account_id = document.getElementById('clearWrongAccount')?.value || 'ALL';

    if (!start_date || !end_date) {
      showToast('Pilih rentang tanggal data salah terlebih dahulu.', true);
      return;
    }
    if (start_date > end_date) {
      showToast('Dari Tanggal tidak boleh lebih besar dari Sampai Tanggal.', true);
      return;
    }

    if (
      !confirm(
        `Hapus seluruh data transaksi yang salah pada tanggal ${start_date} s/d ${end_date}?\nSaldo akun akan dikembalikan seperti sebelum data salah tersebut diinput.`
      )
    ) {
      return;
    }

    try {
      const res = await apiRequest('/api/transactions/clear', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'DATE_RANGE',
          start_date,
          end_date,
          account_id,
          rollover_balance: false
        })
      });
      closeModal('clearDataModal');
      await refreshReportAndAccounts();
      showToast(`Berhasil menghapus ${res.cleared_count} data transaksi salah pada periode ${start_date} s/d ${end_date}.`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Settings Reset & Demo Data
  document.getElementById('btnResetTransactions').addEventListener('click', async () => {
    if (!confirm('Yakin ingin menghapus seluruh transaksi untuk memulai pembukuan dari nol?')) return;
    try {
      const res = await apiRequest('/api/demo/reset', { method: 'POST' });
      state.reconciliations = res.reconciliations;
      await refreshReportAndAccounts();
      showToast('Seluruh transaksi berhasil dikosongkan.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btnSeedDemo').addEventListener('click', async () => {
    try {
      const res = await apiRequest('/api/demo/seed', { method: 'POST' });
      state.reconciliations = res.reconciliations;
      await refreshReportAndAccounts();
      showToast('Contoh transaksi berhasil dimuat.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // PIN Unlock Form
  document.getElementById('pinUnlockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = document.getElementById('unlockPinInput').value.trim();
    try {
      const res = await apiRequest('/api/auth/verify', {
        method: 'POST',
        body: JSON.stringify({ pin })
      });
      if (res.session_token) {
        localStorage.setItem('sikas_session_token', res.session_token);
      }
      localStorage.setItem('sikas_access_pin', pin);
      document.getElementById('unlockPinInput').value = '';
      closeModal('pinUnlockModal');
      showToast('Akses PIN diterima. Selamat datang!');
      await loadBootstrap();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // PIN Config Form
  document.getElementById('pinConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const old_pin = document.getElementById('cfgOldPin').value.trim();
    const new_pin = document.getElementById('cfgNewPin').value.trim();
    try {
      const res = await apiRequest('/api/auth/pin', {
        method: 'POST',
        body: JSON.stringify({ old_pin, new_pin })
      });
      if (res.enabled) {
        if (res.session_token) {
          localStorage.setItem('sikas_session_token', res.session_token);
        }
        localStorage.setItem('sikas_access_pin', new_pin);
        showToast('PIN Privasi (PBKDF2) berhasil diaktifkan! Hanya perangkat Anda yang dapat mengakses.');
      } else {
        localStorage.removeItem('sikas_access_pin');
        localStorage.removeItem('sikas_session_token');
        showToast('PIN Privasi dinonaktifkan.');
      }
      document.getElementById('cfgOldPin').value = '';
      document.getElementById('cfgNewPin').value = '';
      await loadBootstrap();
    } catch (err) {
      showToast(err.message, true);
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  loadBootstrap();
});

