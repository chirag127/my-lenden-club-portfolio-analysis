/*!
 * LenDenClub portfolio scraper — single-file console edition (v3)
 * ------------------------------------------------------------------
 * Run on https://app.lendenclub.com while logged in, with DevTools open:
 *   1. Open the Console tab.
 *   2. Paste this whole file and press Enter.
 *   3. Wait for "DONE". Two JSON files download automatically.
 *
 * What it does
 *   - Pages v7 portfolio-loan-list in batches of 10 for OPEN and CLOSED loans.
 *   - Fetches borrower-details for every loan (score, bureau, city, income...).
 *   - Fetches portfolio totals and the live marketplace snapshot.
 *   - Produces the two files the analytics pipeline expects:
 *       lending_data_import_<date>.json   flat loan records
 *       lendenclub_FULL_<date>.json       list rows + raw detail payloads
 *
 * Safety
 *   - Signed agreement URLs are removed (STRIP_AGREEMENT = true).
 *   - PAN / phone / email keys are removed recursively.
 *   - Requests and credentials go only to LenDenClub; exports stay local.
 *   - Exports still contain sensitive borrower data. Do not publish them.
 *   - Raw files stay local; do not commit them (see .gitignore).
 *
 * Credentials and recovery
 *   Paste Authorization and x-ldc-key from the SAME successful request when
 *   prompted. The investor ID is read from the token; no credentials are saved.
 *   Stop: window.__ldcScraperStop(); save progress: window.__ldcSavePartial().
 *   Save completed files again: window.__ldcSaveResults().
 *   Partial data is memory-only: save it before closing/reloading this tab.
 *   Completeness covers MANUAL_LENDING only; marketplace data is a 10-row sample.
 */
(async () => {
  'use strict';

  const CONFIG = {
    apiBase: 'https://investor-api.lendenclub.com/api/ims/retail-investor',
    partnerCode: 'LDC',
    pageSize: 10,
    listConcurrency: 2,
    detailConcurrency: 4,
    requestDelayMs: 180,
    retries: 3,
    stripAgreement: true,
    autoDownload: true,
  };

  if (location.origin !== 'https://app.lendenclub.com') {
    console.error('[LDC] Run this on https://app.lendenclub.com/portfolio');
    return;
  }
  if (window.__ldcScraperRunning || window.__ldcPageTestRunning) {
    console.warn('[LDC] A scrape is already running in this tab.');
    return;
  }
  window.__ldcScraperRunning = true;

  const started = Date.now();
  const log = (...args) => console.log('%c[LDC]', 'color:#2ee6a7;font-weight:700', ...args);
  const warn = (...args) => console.warn('[LDC]', ...args);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const num = (v, fallback = 0) => {
    if (v === null || v === undefined || v === '' || v === '-') return fallback;
    const n = Number(String(v).replace(/[%,₹\s]/g, ''));
    return Number.isFinite(n) ? n : fallback;
  };
  const round = (v, dp = 2) => Math.round((Number(v) + Number.EPSILON) * 10 ** dp) / 10 ** dp;
  const txt = (v, fallback = '') => (v === null || v === undefined || v === '-' ? fallback : String(v).trim());

  // ------------------------------------------------------------------ UI ----
  const ui = document.createElement('div');
  ui.id = 'ldc-scraper-ui';
  ui.style.cssText = [
    'position:fixed', 'right:18px', 'bottom:18px', 'z-index:2147483647',
    'width:330px', 'padding:14px 16px', 'border-radius:14px',
    'background:rgba(8,13,24,.97)', 'color:#e2e8f0',
    'border:1px solid rgba(46,230,167,.35)',
    'box-shadow:0 18px 50px rgba(0,0,0,.55)',
    'font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace',
  ].join(';');
  ui.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <strong style="color:#2ee6a7;letter-spacing:.04em">LDC SCRAPER</strong>
      <span data-close style="cursor:pointer;opacity:.6">✕</span>
    </div>
    <div data-phase style="margin-bottom:6px">Starting…</div>
    <div style="height:6px;border-radius:6px;background:rgba(148,163,184,.18);overflow:hidden">
      <div data-bar style="height:100%;width:0%;background:linear-gradient(90deg,#2ee6a7,#22d3ee);transition:width .2s"></div>
    </div>
    <div data-meta style="margin-top:8px;color:#94a3b8;font-size:11px"></div>
  `;
  document.body.appendChild(ui);
  const phaseEl = ui.querySelector('[data-phase]');
  const barEl = ui.querySelector('[data-bar]');
  const metaEl = ui.querySelector('[data-meta]');
  ui.querySelector('[data-close]').onclick = () => ui.remove();
  const setPhase = (text, pct, meta) => {
    if (phaseEl) phaseEl.textContent = text;
    if (barEl && Number.isFinite(pct)) barEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    if (metaEl && meta !== undefined) metaEl.textContent = meta;
  };

  const finish = (ok, message) => {
    window.__ldcScraperRunning = false;
    setPhase(ok ? 'DONE' : 'FAILED', 100, message ?? '');
    if (!ok) warn(message);
  };

  function download(name, data) {
    const blob = new Blob([JSON.stringify(sanitise(data), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    try { a.click(); } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  // ------------------------------------------------------- credentials ----
  // Credentials are entered locally and are never included in exports.
  function detectCredentials() {
    const token = (window.prompt('Paste current Authorization from a successful LenDenClub request (kept in this tab only):') || '').trim().replace(/^Token\s+/i, '');
    if (!token) throw new Error('Canceled: no Authorization.');
    let payload;
    try {
      const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      payload = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
    } catch { throw new Error('Invalid Authorization token format.'); }
    if (typeof payload?.user?.user_id !== 'string' || !payload.user.user_id ||
        !Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now() + 60000) {
      throw new Error('Token missing account ID or expired. Use a fresh successful request.');
    }
    const apiKey = (window.prompt('Paste x-ldc-key from the SAME successful request:') || '').trim();
    if (!apiKey) throw new Error('Canceled: no x-ldc-key.');
    return { investorId: payload.user.user_id, apiKey, authorization: `Token ${token}`, expiresAt: payload.exp * 1000 };
  }

  let creds;
  try {
    creds = detectCredentials();
  } catch (error) {
    finish(false, error.message);
    return;
  }
  log('Credentials loaded; values are not logged.');
  const controller = new AbortController();
  let stopped = false;
  const partial = {
    generated_at: new Date().toISOString(), complete: false,
    loan_lists: { open: [], closed: [] }, reported_counts: {},
    borrower_details: Object.create(null),
  };
  window.__ldcScrapePartial = partial;
  window.__ldcScraperStop = () => { stopped = true; controller.abort(); };
  window.__ldcSavePartial = () => download('lendenclub_PARTIAL.json', sanitise(partial));

  function stop(message) {
    stopped = true;
    controller.abort();
    return new Error(message);
  }

  async function request(path, { method = 'GET', body } = {}) {
    const version = /^\/(portfolio-loan-list|available-loans)(?:\?|$)/.test(path) ? 'v7' : 'v6';
    const base = `${CONFIG.apiBase}/${version}/web`;
    for (let attempt = 0; attempt <= CONFIG.retries; attempt += 1) {
      if (stopped) throw new Error('Stopped; partial data is retained.');
      if (Date.now() >= creds.expiresAt - 1000) throw stop('Authorization expired; partial data is retained.');
      let res;
      try {
        res = await fetch(`${base}${path}`, {
          method, mode: 'cors', credentials: 'omit', redirect: 'error',
          headers: {
            accept: '*/*', 'accept-language': 'en-IN,en-US;q=0.9,en;q=0.8',
            authorization: creds.authorization, 'x-ldc-key': creds.apiKey,
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
        });
      } catch {
        throw stop('Network/CORS failure, timeout, or cancellation. Stopped without retrying; partial data is retained.');
      }
      if ([401, 403, 429].includes(res.status)) {
        throw stop(`HTTP ${res.status}; stopped without retrying. Check normal portfolio access before restarting.`);
      }
      if (res.status >= 500 && attempt < CONFIG.retries) {
        await res.body?.cancel();
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (!res.ok) throw stop(`HTTP ${res.status}; partial data is retained.`);
      let json;
      try { json = await res.json(); }
      catch { throw stop('API returned invalid JSON.'); }
      if (!json || ![1, true].includes(json.success)) throw stop('API did not report success.');
      return json;
    }
    throw stop('Request retries exhausted.');
  }

  async function pool(items, limit, worker, report = true) {
    let index = 0;
    let done = 0;
    let failure;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (!stopped && index < items.length) {
        const current = index++;
        try {
          await worker(items[current], current);
          done += 1;
          if (report && (done % 25 === 0 || done === items.length)) {
            setPhase('Fetching borrower details', 20 + (done / items.length) * 70, `${done} / ${items.length} loans`);
          }
        } catch (error) {
          failure ??= error;
          stopped = true;
          controller.abort();
        }
      }
    });
    // Wait for in-flight workers before releasing the duplicate-run guard.
    await Promise.all(runners);
    if (failure) throw failure;
    if (stopped) throw new Error('Stopped; partial data is retained.');
  }

  async function fetchList(type) {
    const rows = partial.loan_lists[type.toLowerCase()];
    const seen = new Set();
    let total;
    const pages = new Map();
    async function page(start) {
      const json = await request('/portfolio-loan-list', {
        method: 'POST', body: {
          page_size: 10, start, investor_id: creds.investorId,
          partner_code: CONFIG.partnerCode, partner_id: '',
          investment_type: 'MANUAL_LENDING', loan_type: type,
        },
      });
      const data = json?.data;
      if (!Array.isArray(data?.loans) || !Number.isSafeInteger(data.loan_count) || data.loan_count < 0) {
        throw stop('Unexpected loan-list response; refusing an incomplete export.');
      }
      if (total !== undefined && data.loan_count !== total) throw stop('Loan count changed during pagination; restart for a fresh snapshot.');
      total = data.loan_count;
      partial.reported_counts[type.toLowerCase()] = total;
      if (data.loans.length !== Math.min(10, Math.max(0, total - start))) {
        throw stop('Short or oversized loan page; refusing an incomplete export.');
      }
      const pageIds = new Set();
      for (const row of data.loans) {
        const id = row?.loan_id;
        if (typeof id !== 'string' || !id.trim() || seen.has(id) || pageIds.has(id)) {
          throw stop('Missing or duplicate loan ID; refusing an incomplete export.');
        }
        if (typeof row.source !== 'string' || !row.source.trim()) {
          throw stop('Missing loan source; refusing to guess borrower-detail parameters.');
        }
        pageIds.add(id);
      }
      for (const id of pageIds) seen.add(id);
      const saved = data.loans.map((row) => sanitise({ ...row, __list_type: type, __investment_type: 'MANUAL_LENDING' }));
      pages.set(start, saved);
      rows.push(...saved);
      setPhase(`Listing ${type} loans`, type === 'OPEN' ? rows.length / Math.max(total, 1) * 15 : 15 + rows.length / Math.max(total, 1) * 5, `${rows.length} / ${total} rows`);
      await sleep(CONFIG.requestDelayMs);
    }
    await page(0);
    const offsets = Array.from({ length: Math.max(0, Math.ceil(total / 10) - 1) }, (_, i) => (i + 1) * 10);
    await pool(offsets, CONFIG.listConcurrency, page, false);
    rows.splice(0, rows.length, ...[...pages].sort((a, b) => a[0] - b[0]).flatMap((entry) => entry[1]));
    if (rows.length !== total) throw stop('Loan count mismatch; refusing an incomplete export.');
    return { rows, total };
  }

  // ----------------------------------------------------------- sanitise ----
  const PII_KEY = /^(pan|pan_no|pan_number|phone|phone_number|mobile|mobile_number|email|email_address|aadhaar|aadhar|account_number|bank_account_number|ifsc|upi|investor_id|authorization|token|access_token|refresh_token|api_key|x-ldc-key)$/i;
  function sanitise(value) {
    if (Array.isArray(value)) return value.map(sanitise);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (PII_KEY.test(key)) continue;
      if (CONFIG.stripAgreement && /agreement/i.test(key)) continue;
      out[key] = sanitise(val);
    }
    return out;
  }

  // -------------------------------------------------------------- dates ----
  function isoDate(value) {
    const s = txt(value);
    if (!s) return '';
    const dmy = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return iso ? iso[0] : '';
  }
  function addMonths(iso, months) {
    if (!iso) return '';
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1 + months, d));
    return date.toISOString().slice(0, 10);
  }

  // ------------------------------------------------------------ flatten ----
  function toLoanRecord(row, detail) {
    const d = detail?.loan ?? {};
    const personal = detail?.personal ?? {};
    const professional = detail?.professional ?? {};
    const bureau = detail?.bureau ?? {};
    const listType = String(row.__list_type || 'OPEN').toLowerCase();
    const id = txt(row.loan_id || d.loan_id);
    const tenure = Math.max(1, Math.round(num(d.tenure, num(String(row.loan_tenure).replace(/\D+/g, ''), 1))));
    const amount = round(num(row.lent_amount, num(d.amount)), 2);
    const pos = round(num(row.pos), 2);
    const npaAmount = round(num(row.npa), 2);
    const dpd = Math.max(0, Math.round(num(d.dpd)));
    const received = round(
      listType === 'open' ? num(row.total_received_amount) : num(row.received_amount, num(row.total_received_amount)),
      2,
    );
    const principalRec = round(num(row.principal_received, num(row.principle_received)), 2);
    const fee = round(num(row.fee), 2);
    const interestRec = round(
      listType === 'open' ? num(row.net_interest_received) + fee : num(row.interest_received, received - principalRec),
      2,
    );
    const netProfit = round(
      listType === 'open' ? interestRec - fee : num(row['p_&_l'], received - amount),
      2,
    );
    const status = listType === 'open' ? 'ACTIVE' : npaAmount > 0 ? 'NPA' : 'CLOSED';
    const disb = isoDate(d.disbursement_date);
    const investment = isoDate(d.investment_date) || disb;
    const maturity = addMonths(disb, tenure);
    const closure = isoDate(d.closed_or_npa_date) || isoDate(d.closure_or_npa_date);
    const rate = round(num(String(d.borrower_apr_percent ?? '').replace('%', ''), num(row.rate)), 2);
    const incomeRaw = num(professional.income);
    const income = incomeRaw > 0 ? round(incomeRaw, 2) : 0;
    const borrowerAmount = round(num(d.amount), 2);
    const bureauRaw = num(bureau.score_range);
    const score = Math.round(num(d.lenden_score));
    const ann = amount ? round((netProfit / amount) * (12 / tenure) * 100, 2) : 0;
    const riskCategory = txt(d.risk);
    const gradeMatch = riskCategory.match(/^(AAA|AA|A)\b/i);
    const prepaid = status === 'CLOSED' && Boolean(closure && maturity && closure < maturity);

    return {
      id,
      order: txt(d.order),
      disb_date: disb,
      investment_date: investment,
      maturity_date: maturity,
      closure_date: closure,
      source: txt(row.source),
      investment_type: txt(row.__investment_type, 'MANUAL_LENDING'),
      amount,
      pos,
      status,
      tenure,
      tenure_months: tenure,
      score,
      score_bin_20: '',
      score_bin_15: '',
      rate,
      repay_type: /daily|edi/i.test(txt(row.loan_type)) ? 'Daily' : 'Monthly',
      dpd,
      dpd_bucket: dpd <= 0 ? '0 DPD' : dpd <= 30 ? '1-30 DPD' : dpd <= 60 ? '31-60 DPD' : dpd <= 90 ? '61-90 DPD' : '90+ DPD',
      overdue: dpd > 0,
      npa_flag: npaAmount > 0,
      received,
      principal_rec: principalRec,
      interest_rec: interestRec,
      fee,
      npa: npaAmount,
      net_profit: netProfit,
      ann_net_pct: ann,
      ann_npa_pct: status === 'NPA' ? ann : 0,
      borrower_name: txt(personal.name, txt(row.borrower_name, 'Borrower')).replace(/\s+/g, ' '),
      borrower_age: txt(personal.age),
      borrower_gender: txt(personal.gender),
      borrower_city: txt(personal.city),
      borrower_state: '',
      borrower_stay_type: txt(personal.stay_type),
      borrower_income: income,
      borrower_profession: txt(professional.profession, txt(d.borrower_type)),
      borrower_employer: txt(professional.employer),
      borrower_employment_status: txt(professional.employment_status),
      borrower_employment_type: txt(professional.employment_type),
      borrower_marital_status: txt(personal.marital_status),
      // Never carry signed document URLs into the flat export.
      agreement_url: '',
      bureau_score_exact: txt(bureau.score_range),
      bureau_score: bureauRaw > 0 ? Math.round(bureauRaw) : 0,
      lenden_score: txt(d.lenden_score),
      borrower_loan_amount: borrowerAmount,
      loan_to_income: borrowerAmount && income ? round(borrowerAmount / income, 2) : 0,
      loan_purpose: txt(d.loan_purpose),
      risk_category: riskCategory,
      risk_grade: gradeMatch ? gradeMatch[1].toUpperCase() : '',
      default_repayment_mode: txt(d.default_repayment_mode),
      prepaid,
      dpd_strict_npa: dpd > 90 ? 1 : 0,
      __list_type: String(row.__list_type || 'OPEN'),
      __expected_returns: round(num(row.expected_returns), 2),
      __loan_type: txt(row.loan_type, 'MONTHLY'),
      __scheme_id: txt(row.scheme_id),
    };
  }

  // ----------------------------------------------------------------- run ----
  try {
    setPhase('Fetching open loan list', 1);
    const open = await fetchList('OPEN');
    log(`Open list: ${open.rows.length} rows (reported ${open.total})`);

    setPhase('Fetching closed loan list', 17);
    const closed = await fetchList('CLOSED');
    log(`Closed list: ${closed.rows.length} rows (reported ${closed.total})`);

    const allRows = [...open.rows, ...closed.rows];
    const seen = new Set();
    const uniqueRows = allRows.filter((row) => {
      const id = txt(row.loan_id);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    log(`Unique loans: ${uniqueRows.length}`);
    // Zero reported loans is a valid, complete portfolio.

    if (uniqueRows.length !== allRows.length) throw stop('Loan appears in both lists; restart for a consistent snapshot.');
    const details = partial.borrower_details;
    const failed = 0;
    setPhase('Fetching borrower details', 20, `0 / ${uniqueRows.length} loans`);
    await pool(uniqueRows, CONFIG.detailConcurrency, async (row) => {
      const loanId = txt(row.loan_id);
      const qs = new URLSearchParams({
        partner_code: CONFIG.partnerCode,
        loan_id: loanId,
        source: txt(row.source, 'LMS'),
        investor_id: creds.investorId,
        is_upcoming_investments_details: 'False',
      });
      const json = await request(`/borrower-details?${qs}`);
      if (!json.data || typeof json.data !== 'object' || Array.isArray(json.data) ||
          !json.data.loan || typeof json.data.loan !== 'object' || Array.isArray(json.data.loan)) {
        throw stop('Unexpected borrower-details response; partial data is retained.');
      }
      const returnedIds = [json.data.loan_id, json.data.loan.loan_id].filter(id => id !== undefined);
      if (!returnedIds.length || returnedIds.some(id => id !== loanId)) {
        throw stop('Borrower detail ID mismatch; partial data is retained.');
      }
      details[loanId] = sanitise(json.data);
      await sleep(CONFIG.requestDelayMs);
    });
    log(`Details: ${Object.keys(details).length} ok, ${failed} failed`);

    setPhase('Fetching portfolio totals', 92);
    const portfolio = sanitise(await request('/portfolio', { method: 'POST', body: {} }));
    partial.portfolio = portfolio;

    setPhase('Fetching marketplace sample', 95);
    const available = sanitise(await request('/available-loans', {
      method: 'POST',
      body: {
        filters: [], sort_by: [], partner_code: CONFIG.partnerCode,
        investor_id: creds.investorId, partner_id: '',
        limit: 10, offset: 0, loan_ids: [],
      },
    }));
    partial.available_loans = available;

    const generatedAt = new Date().toISOString();
    const asOf = generatedAt.slice(0, 10);
    const loans = uniqueRows.map((row) => toLoanRecord(row, details[txt(row.loan_id)]));

    const flat = {
      generated_at: generatedAt,
      source: 'lendenclub_scraper_v3',
      // Deliberately redacted: the dashboard never needs the investor identifier.
      investor_id: 'redacted',
      portfolio_kpis_source: portfolio?.data ?? portfolio ?? {},
      available_loans_sample: available?.data ?? available ?? {},
      loans,
    };

    const full = {
      generated_at: generatedAt,
      investor_id: 'redacted',
      counts: {
        open: open.rows.length,
        closed: closed.rows.length,
        details: Object.keys(details).length,
        failed_details: failed,
        reported_open: open.total,
        reported_closed: closed.total,
      },
      loan_lists: {
        open: open.rows,
        closed: closed.rows,
      },
      borrower_details: details,
      normalize_failures: failed,
      portfolio: portfolio?.data ?? portfolio ?? {},
      available_loans: available?.data ?? available ?? {},
    };

    partial.complete = true;
    window.__ldcScrapeResult = { flat, full };
    window.__ldcSaveResults = async () => {
      download(`lending_data_import_${asOf}.json`, flat);
      await sleep(600);
      download(`lendenclub_FULL_${asOf}.json`, full);
    };

    if (CONFIG.autoDownload) await window.__ldcSaveResults();

    // Both payloads remain available even if the browser blocks automatic downloads.

    const counts = loans.reduce(
      (acc, loan) => {
        acc[loan.status] = (acc[loan.status] || 0) + 1;
        return acc;
      },
      {},
    );
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    log('Status mix', counts);
    log(`Files ready in ${seconds}s. window.__ldcScrapeResult has both payloads.`);
    finish(
      true,
      `${loans.length} loans · ${counts.ACTIVE || 0} active · ${counts.CLOSED || 0} closed · ${counts.NPA || 0} NPA · ${seconds}s`,
    );
  } catch (err) {
    console.error(err);
    finish(false, err?.message || String(err));
  }
})();
