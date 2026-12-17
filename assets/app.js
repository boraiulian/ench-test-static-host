const $ = s => document.querySelector(s);
const url = p => new URL(p, location.href).href;
const res = (status, value, detail = '') => ({ status, value, detail });
const ok = (v, d) => res('ok', v, d);
const warn = (v, d) => res('warn', v, d);
const fail = (v, d) => res('fail', v, d);
const info = (v, d) => res('info', v, d);

async function req(path, opts = {}) {
  const t0 = performance.now();
  const r = await fetch(url(path), { cache: 'no-store', redirect: 'follow', ...opts });
  return { r, ms: performance.now() - t0 };
}

const fmtMs = ms => `${ms.toFixed(0)} ms`;
const median = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

const MIME = [
  ['assets/style.css', /^text\/css/],
  ['assets/app.js', /^(text|application)\/(x-)?(javascript|ecmascript)/],
  ['test/data.json', /^application\/json/],
  ['test/image.svg', /^image\/svg\+xml/],
  ['test/module.wasm', /^application\/wasm/],
  ['test/plain.txt', /^text\/plain/],
  ['favicon.svg', /^image\/svg\+xml/],
];

let indexHeaders = null;

const tests = [
  ['HTTPS', async () =>
    location.protocol === 'https:' ? ok('da') : fail('nu', 'Pagina e servită pe HTTP simplu')],

  ['Protocol', async () => {
    const p = performance.getEntriesByType('navigation')[0]?.nextHopProtocol || '';
    if (p === 'h3') return ok('HTTP/3');
    if (p === 'h2') return ok('HTTP/2');
    return warn(p || 'necunoscut', 'HTTP/1.1, fără multiplexare');
  }],

  ['TTFB pagină', async () => {
    const n = performance.getEntriesByType('navigation')[0];
    if (!n || !n.responseStart) return info('n/a');
    const ttfb = n.responseStart - n.requestStart;
    const s = ttfb < 200 ? 'ok' : ttfb < 600 ? 'warn' : 'fail';
    return res(s, fmtMs(ttfb), `DNS ${fmtMs(n.domainLookupEnd - n.domainLookupStart)} · conexiune ${fmtMs(n.connectEnd - n.connectStart)}`);
  }],

  ['Latență fișier mic', async () => {
    const times = [];
    for (let i = 0; i < 7; i++) {
      const { r, ms } = await req('test/plain.txt');
      await r.text();
      times.push(ms);
    }
    const m = median(times);
    return res(m < 100 ? 'ok' : m < 300 ? 'warn' : 'fail', fmtMs(m), `mediana din 7 · min ${fmtMs(Math.min(...times))} · max ${fmtMs(Math.max(...times))}`);
  }],

  ['MIME types', async () => {
    const bad = [];
    for (const [path, re] of MIME) {
      let { r } = await req(path, { method: 'HEAD' });
      if (!r.ok) ({ r } = await req(path));
      const ct = r.headers.get('content-type') || '(lipsă)';
      if (!r.ok || !re.test(ct)) bad.push(`${path} → ${r.ok ? ct : r.status}`);
    }
    return bad.length ? fail(`${bad.length}/${MIME.length} greșite`, bad.join(' · ')) : ok(`${MIME.length}/${MIME.length}`, 'css, js, json, svg, wasm, txt');
  }],

  ['Compresie', async () => {
    const { r } = await req('test/compress.txt');
    if (!r.ok) return fail(`${r.status}`, 'test/compress.txt nu a fost servit, testul nu e valid');
    const enc = r.headers.get('content-encoding');
    const body = await r.text();
    const kb = (body.length / 1024).toFixed(0);
    if (enc && /br|zstd/.test(enc)) return ok(enc, `${kb} KB text`);
    if (enc) return ok(enc, `${kb} KB text · brotli/zstd ar fi mai mic`);
    return warn('niciuna', `${kb} KB text servit necomprimat`);
  }],

  ['Cache-Control assets', async () => {
    const { r } = await req('assets/style.css');
    const cc = r.headers.get('cache-control');
    if (!cc) return warn('lipsă', 'Browserul ghicește singur (heuristic caching)');
    const age = +(cc.match(/max-age=(\d+)/) || [])[1];
    return info(cc, age ? `≈ ${(age / 3600).toFixed(1)} h` : '');
  }],

  ['Revalidare 304', async () => {
    const { r } = await req('assets/style.css');
    const etag = r.headers.get('etag');
    const lm = r.headers.get('last-modified');
    if (etag) {
      const { r: r2 } = await req('assets/style.css', { headers: { 'If-None-Match': etag } });
      return r2.status === 304 ? ok('304 via ETag', etag) : warn(`${r2.status}`, `ETag ${etag} există dar nu e respectat`);
    }
    if (lm) {
      const { r: r2 } = await req('assets/style.css', { headers: { 'If-Modified-Since': lm } });
      return r2.status === 304 ? ok('304 via Last-Modified', lm) : warn(`${r2.status}`, 'Last-Modified ignorat');
    }
    return fail('fără ETag/Last-Modified', 'Fiecare reload descarcă tot');
  }],

  ['Range requests', async () => {
    const { r } = await req('test/big.bin', { headers: { Range: 'bytes=0-1023' } });
    const len = (await r.arrayBuffer()).byteLength;
    if (r.status === 206 && len === 1024) return ok('206', r.headers.get('content-range') || '');
    return warn(`${r.status}`, `Range ignorat, a trimis ${(len / 1024).toFixed(0)} KB · video seek / resume download nu merg`);
  }],

  ['Pagină 404', async () => {
    const { r } = await req(`__nu-exista-${Date.now().toString(36)}`);
    const body = await r.text();
    const custom = body.includes('custom-404-ok');
    if (r.status === 404) return custom ? ok('404 custom') : warn('404 default', '404.html nu e folosit');
    if (r.status === 200) return warn('200', custom ? '404.html servit cu status 200 (soft 404)' : 'Fallback SPA sau soft 404');
    return fail(`${r.status}`);
  }],

  ['Index director', async () => {
    const { r } = await req('test/sub/');
    const okBody = r.ok && (await r.text()).includes('SUB-INDEX-OK');
    if (!okBody) return fail(`${r.status}`, 'test/sub/ nu servește index.html');
    const { r: r2 } = await req('test/sub');
    const d = r2.redirected ? 'test/sub → redirect cu /' : r2.ok ? 'test/sub servit fără redirect' : `test/sub → ${r2.status}`;
    return ok('index.html', d);
  }],

  ['Path cu spații și diacritice', async () => {
    const { r } = await req('test/fișier test.txt');
    const good = r.ok && (await r.text()).includes('UNICODE-OK');
    return good ? ok('ok', '/test/fișier test.txt') : fail(`${r.status}`, 'Encoding URL / UTF-8 pe filesystem');
  }],

  ['Dotfiles blocate', async () => {
    const { r } = await req('test/.secret');
    const leaked = r.ok && (await r.text()).includes('DOTFILE-LEAK');
    return leaked ? warn('servit public', 'Fișierele .env, .git etc. ar fi accesibile') : ok(`${r.status}`, 'test/.secret nu e servit');
  }],

  ['Viteză descărcare', async () => {
    const { r, ms: hdr } = await req('test/big.bin');
    const t0 = performance.now();
    const buf = await r.arrayBuffer();
    const total = hdr + (performance.now() - t0);
    const mbps = buf.byteLength * 8 / total / 1000;
    const s = mbps > 50 ? 'ok' : mbps > 10 ? 'warn' : 'fail';
    return res(s, `${mbps.toFixed(1)} Mbps`, `${(buf.byteLength / 1048576).toFixed(1)} MB în ${fmtMs(total)} · limitat și de conexiunea ta`);
  }],

  ['Headere securitate', async () => {
    const h = await getIndexHeaders();
    const want = ['strict-transport-security', 'x-content-type-options', 'x-frame-options', 'content-security-policy', 'referrer-policy'];
    const have = want.filter(k => h.has(k));
    const missing = want.filter(k => !h.has(k));
    const s = have.length >= 3 ? 'ok' : have.length ? 'warn' : 'info';
    return res(s, `${have.length}/${want.length}`, missing.length ? `lipsesc: ${missing.join(', ')}` : 'toate prezente');
  }],

  ['Server', async () => {
    const h = await getIndexHeaders();
    const srv = h.get('server') || h.get('x-powered-by') || 'ascuns';
    const extra = ['cf-ray', 'x-cache', 'cf-cache-status', 'x-served-by', 'age', 'via']
      .filter(k => h.has(k)).map(k => `${k}: ${h.get(k)}`).join(' · ');
    return info(srv, extra || '');
  }],
];

async function getIndexHeaders() {
  if (indexHeaders) return indexHeaders;
  const { r } = await req(location.pathname + location.search);
  indexHeaders = r.headers;
  const lines = [`HTTP ${r.status}`];
  r.headers.forEach((v, k) => lines.push(`${k}: ${v}`));
  $('#headers').textContent = lines.join('\n');
  return indexHeaders;
}

let report = [];

function row(name) {
  const tr = document.createElement('tr');
  tr.innerHTML = '<td><span class="badge run"></span></td><td></td><td>…</td><td></td>';
  tr.children[1].textContent = name;
  $('#results tbody').append(tr);
  return tr;
}

function renderSummary() {
  const c = { ok: 0, warn: 0, fail: 0, info: 0 };
  report.forEach(r => c[r.status]++);
  const labels = { ok: 'OK', warn: 'Atenție', fail: 'Picat', info: 'Info' };
  $('#summary').innerHTML = Object.keys(c)
    .map(k => `<div class="stat ${k}"><b>${c[k]}</b><span>${labels[k]}</span></div>`).join('');
}

async function run() {
  $('#run').disabled = true;
  $('#results tbody').innerHTML = '';
  report = [];
  indexHeaders = null;
  renderSummary();
  await getIndexHeaders().catch(() => {});

  for (const [name, fn] of tests) {
    const tr = row(name);
    let r;
    try { r = await fn(); } catch (e) { r = fail('eroare', e.message); }
    tr.children[0].firstChild.className = `badge ${r.status}`;
    tr.children[2].textContent = r.value;
    tr.children[3].textContent = r.detail;
    report.push({ name, ...r });
    renderSummary();
  }
  $('#run').disabled = false;
}

$('#copy').addEventListener('click', async () => {
  const icon = { ok: '✅', warn: '⚠️', fail: '❌', info: 'ℹ️' };
  const text = [`Static hosting test · ${location.host} · ${new Date().toISOString()}`,
    ...report.map(r => `${icon[r.status]} ${r.name}: ${r.value}${r.detail ? ` (${r.detail})` : ''}`)].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    $('#copy').textContent = 'Copiat';
  } catch {
    $('#copy').textContent = 'Clipboard blocat';
  }
  setTimeout(() => ($('#copy').textContent = 'Copiază raportul'), 1500);
});

$('#host').textContent = location.host || location.href;
$('#build').textContent = document.querySelector('meta[name="build"]')?.content || '?';
$('#run').addEventListener('click', run);
run();
