import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/downloader/lendenclub-scraper.js', import.meta.url), 'utf8');
const token = (payload = { user: { user_id: 'PRIVATE-INVESTOR' }, exp: 4102444800 }) => `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
const row = (id) => ({ loan_id: id, source: 'TEST', lent_amount: '1,000', loan_tenure: '6 Months', net_received: 100, net_earned: 10 });
const detail = (id) => ({ success: 1, data: { loan_id: id, loan: { loan_id: id, tenure: 6, disbursement_date: '31/08/2024' }, personal: { state: 'TEST', phone: 'PRIVATE-PHONE' }, agreement_url: 'PRIVATE-URL', nested: { authorization: 'PRIVATE-TOKEN', investor_id: 'PRIVATE-INVESTOR' } } });
function harness({ open = 23, closed = 11, override, prompts = [token(), 'PRIVATE-KEY'], origin = 'https://app.lendenclub.com', downloadError = false } = {}) {
  const calls = [], downloads = [], logs = [], elements = [], blobs = new Map();
  let live = 0, maxList = 0, maxDetail = 0, promptsUsed = 0;
  const timers = new Map(); let time = 0, timerId = 0;
  const setTimer = (fn, ms) => { timers.set(++timerId, { fn, at: time + ms }); return timerId; };
  const timeoutSignals = [];
  class LocalURL extends URL { static createObjectURL(blob) { const key = `blob:${blobs.size}`; blobs.set(key, blob); return key; } static revokeObjectURL(key) { blobs.delete(key); } }
  const makeElement = (tag) => { const queries = new Map(); const el = { tag, style: {}, textContent: '', children: [], appendChild(child) { this.children.push(child); }, remove() {}, querySelector(q) { if (!queries.has(q)) queries.set(q, makeElement(q)); return queries.get(q); }, click() { if (tag === 'a') { if (downloadError) throw Error('PRIVATE-DOWNLOAD'); downloads.push({ name: this.download, blob: blobs.get(this.href) }); } else this.onclick?.(); } }; elements.push(el); return el; };
  const c = vm.createContext({ URL: LocalURL, URLSearchParams, Blob, atob, AbortController, AbortSignal: { any: AbortSignal.any.bind(AbortSignal), timeout(ms) { const ctl = new AbortController(); timeoutSignals.push(ctl); return ctl.signal; } }, location: { origin }, document: { body: makeElement('body'), createElement: makeElement, getElementById: () => null }, setTimeout: setTimer, clearTimeout: id => timers.delete(id), console: Object.fromEntries(['log', 'warn', 'error'].map(k => [k, (...args) => logs.push(args.map(String).join(' '))])), prompt: () => { promptsUsed++; return prompts.shift() ?? null; } });
  c.window = c;
  c.fetch = async (input, init) => {
    const url = new URL(input), body = init.body ? JSON.parse(init.body) : undefined;
    const call = { url, init, body }; calls.push(call);
    const isList = url.pathname.endsWith('/portfolio-loan-list'), isDetail = url.pathname.endsWith('/borrower-details');
    live++; if (isList) maxList = Math.max(maxList, live); if (isDetail) maxDetail = Math.max(maxDetail, live);
    try {
      await new Promise(resolve => setImmediate(resolve));
      const custom = await override?.(call, c);
      if (custom !== undefined) return custom instanceof Response ? custom : Response.json(custom);
      if (isList) {
        const count = body.loan_type === 'OPEN' ? open : closed;
        return Response.json({ success: 1, data: { loan_count: count, loans: Array.from({ length: Math.min(10, Math.max(0, count - body.start)) }, (_, i) => row(`${body.loan_type}-${body.start + i}`)) } });
      }
      if (isDetail) return Response.json(detail(url.searchParams.get('loan_id')));
      return Response.json({ success: 1, data: {} });
    } finally { live--; }
  };
  const run = () => vm.runInContext(source, c);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
  const drain = async promise => {
    let done = false, error;
    promise.then(() => { done = true; }, e => { done = true; error = e; });
    for (let i = 0; i < 1000 && !done; i++) {
      await settle(); if (done) break;
      const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      assert.ok(entry, 'scraper must finish or have a scheduled timer');
      timers.delete(entry[0]); time = entry[1].at; entry[1].fn();
    }
    assert.equal(done, true, 'scraper must settle'); if (error) throw error;
  };
  return { c, calls, downloads, logs, elements, run, drain, settle, timeoutSignals, get maxList() { return maxList; }, get maxDetail() { return maxDetail; }, get promptsUsed() { return promptsUsed; } };
}

test('exports both lists and every detail using ten-row pages and bounded concurrency', async () => {
  const h = harness(); await h.drain(h.run());
  assert.equal(h.c.__ldcScrapePartial.complete, true, h.logs.join('\n'));
  assert.equal(h.c.__ldcScraperRunning, false);
  assert.equal(h.downloads.length, 2);
  assert.equal(h.maxList, 2); assert.equal(h.maxDetail, 4);
  const list = h.calls.filter(x => x.body?.page_size);
  assert.deepEqual(list.map(x => [x.body.loan_type, x.body.start]), [['OPEN', 0], ['OPEN', 10], ['OPEN', 20], ['CLOSED', 0], ['CLOSED', 10]]);
  for (const call of list) { assert.equal(call.body.page_size, 10); assert.match(call.url.pathname, /\/v7\/web\/portfolio-loan-list$/); assert.equal(call.body.investment_type, 'MANUAL_LENDING'); }
  for (const call of h.calls) { assert.equal(call.init.credentials, 'omit'); assert.equal(call.init.redirect, 'error'); assert.equal(call.init.headers.authorization, `Token ${token()}`); assert.equal(call.init.headers['x-ldc-key'], 'PRIVATE-KEY'); }
  const details = h.calls.filter(x => x.url.pathname.endsWith('/borrower-details'));
  assert.equal(details.length, 34);
  for (const call of details) { assert.match(call.url.pathname, /\/v6\/web\//); assert.equal(call.url.searchParams.get('source'), 'TEST'); }
  assert.deepEqual(h.calls.find(x => x.url.pathname.endsWith('/portfolio')).body, {});
  assert.equal(h.calls.find(x => x.url.pathname.endsWith('/available-loans')).body.limit, 10);
  const flat = JSON.parse(await h.downloads[0].blob.text());
  const full = JSON.parse(await h.downloads[1].blob.text());
  assert.equal(flat.loans.length, 34); assert.equal(full.counts.details, 34);
  assert.equal(flat.loans[0].amount, 1000);
  for (const file of h.downloads) assert.doesNotMatch(await file.blob.text(), /PRIVATE-/);
  await h.drain(h.c.__ldcSaveResults()); assert.equal(h.downloads.length, 4);
});

for (const status of [400, 401, 403, 429]) test(`HTTP ${status} stops without retries and partial save works`, async () => {
  const h = harness({ override: () => new Response('{}', { status }) }); await h.drain(h.run());
  assert.equal(h.calls.length, 1); assert.equal(h.downloads.length, 0); assert.equal(h.c.__ldcScraperRunning, false);
  assert.equal(h.c.__ldcScrapePartial.complete, false); assert.match(h.logs.join(' '), new RegExp(`HTTP ${status}`));
  h.c.__ldcSavePartial(); assert.equal(JSON.parse(await h.downloads[0].blob.text()).complete, false);
});
for (const [name, mutate] of [
  ['short page', d => d.loans.pop()], ['oversized page', d => d.loans.push(row('extra'))],
  ['duplicate ID', d => d.loans[1].loan_id = d.loans[0].loan_id], ['missing ID', d => delete d.loans[0].loan_id],
  ['missing source', d => delete d.loans[0].source], ['invalid count', d => d.loan_count = -1],
]) test(`rejects ${name} rather than exporting incomplete results`, async () => {
  const h = harness({ override: ({ body }) => { if (!body?.page_size) return; const data = { loan_count: 10, loans: Array.from({ length: 10 }, (_, i) => row(`a${i}`)) }; mutate(data); return { success: 1, data }; } });
  await h.drain(h.run()); assert.equal(h.downloads.length, 0); assert.equal(h.c.__ldcScrapePartial.complete, false);
  assert.equal(h.calls.length, 1, `${name} must be rejected on the first page, not by a later cross-list duplicate`);
});
test('count drift preserves valid first page', async () => {
  const h = harness({ override: ({ body }) => body?.start > 0 ? { success: 1, data: { loan_count: 24, loans: [] } } : undefined });
  await h.drain(h.run()); assert.equal(h.c.__ldcScrapePartial.loan_lists.open.length, 10); assert.equal(h.downloads.length, 0);
});
test('detail identity mismatch is not retained', async () => {
  const h = harness({ open: 1, closed: 0, override: ({ url }) => url.pathname.endsWith('/borrower-details') ? detail('wrong') : undefined });
  await h.drain(h.run()); assert.equal(Object.keys(h.c.__ldcScrapePartial.borrower_details).length, 0); assert.equal(h.downloads.length, 0);
});
test('empty portfolio completes with zero details', async () => {
  const h = harness({ open: 0, closed: 0 }); await h.drain(h.run()); assert.equal(h.downloads.length, 2); assert.equal(h.c.__ldcScrapeResult.full.counts.details, 0);
});
for (const prompts of [[null], ['malformed'], [token({ user: { user_id: 'x' }, exp: 1 })], [token(), null]]) test('invalid or canceled credentials never dispatch', async () => {
  const h = harness({ prompts }); await h.drain(h.run()); assert.equal(h.calls.length, 0); assert.equal(h.c.__ldcScraperRunning, false);
});
test('wrong origin never prompts or dispatches', async () => {
  const h = harness({ origin: 'https://example.com' }); await h.drain(h.run()); assert.equal(h.calls.length, 0); assert.equal(h.promptsUsed, 0);
});
test('network errors stop once and do not expose underlying messages', async () => {
  const h = harness({ override: () => { throw Error('PRIVATE-NETWORK'); } }); await h.drain(h.run());
  assert.equal(h.calls.length, 1); assert.equal(h.downloads.length, 0); assert.doesNotMatch(h.logs.join(' '), /PRIVATE-/);
});
test('server errors have bounded retries', async () => {
  const h = harness({ override: () => new Response('{}', { status: 503 }) }); await h.drain(h.run());
  assert.equal(h.calls.length, 4); assert.equal(h.downloads.length, 0); assert.match(h.logs.join(' '), /HTTP 503/);
});
for (const response of [() => new Response('invalid'), () => ({ success: 0 }), () => ({ success: 1 })]) test('malformed API response cannot complete', async () => {
  const h = harness({ override: response }); await h.drain(h.run()); assert.equal(h.downloads.length, 0); assert.equal(h.c.__ldcScrapePartial.complete, false);
});
for (const action of ['stop', 'timeout']) test(`${action} aborts pending fetch and releases run guard`, async () => {
  const h = harness({ override: ({ init }) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Error('PRIVATE-ABORT')), { once: true })) });
  const running = h.run(); await h.settle(); await h.run(); assert.equal(h.promptsUsed, 2);
  if (action === 'stop') h.c.__ldcScraperStop(); else h.timeoutSignals[0].abort();
  await h.drain(running); assert.equal(h.calls.length, 1); assert.equal(h.c.__ldcScraperRunning, false); assert.equal(h.downloads.length, 0);
});
