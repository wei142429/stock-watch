'use strict';
// 零依赖盯盘服务:脸+哨兵,不选股不下单。部署: node server.js (PORT 环境变量)
const http = require('http'), fs = require('fs'), path = require('path');
const PORT = process.env.PORT || 3000;
const TOKEN = process.env.SNAPSHOT_TOKEN || '';
const SNAP = path.join(__dirname, 'data', 'snapshot.json');
let snapshot = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
let quotes = {}, quoteAt = null, quoteErr = null, alerts = [];

function sinaCode(c, isIndex) {
  if (isIndex) return (c.startsWith('399') ? 'sz' : 'sh') + c;
  return (/^[69]/.test(c) ? 'sh' : 'sz') + c;
}
function allCodes() {
  const m = new Map();
  for (const b of snapshot.batches || []) for (const p of b.picks || []) m.set(p.code, { code: p.code, index: false });
  for (const w of snapshot.watch_extra || []) m.set(w.code, { code: w.code, index: !!w.index });
  return [...m.values()].slice(0, 12);
}
async function fetchQuotes() {
  const list = allCodes(); if (!list.length) return;
  const q = list.map(x => sinaCode(x.code, x.index)).join(',');
  try {
    const r = await fetch('https://hq.sinajs.cn/list=' + q, { headers: { Referer: 'https://finance.sina.com.cn' }, signal: AbortSignal.timeout(8000) });
    const buf = await r.arrayBuffer();
    const text = new TextDecoder('gbk').decode(buf);
    const out = {};
    for (const line of text.split('\n')) {
      const m = line.match(/hq_str_(?:sh|sz)(\d+)="([^"]*)"/); if (!m || !m[2]) continue;
      const f = m[2].split(',');
      const price = parseFloat(f[3]), prev = parseFloat(f[2]);
      if (!price) continue;
      out[m[1]] = { name: f[0], open: +f[1], prev_close: prev, price, high: +f[4], low: +f[5],
        pct: prev ? +(((price - prev) / prev) * 100).toFixed(2) : null, date: f[30] || '', time: f[31] || '' };
    }
    if (Object.keys(out).length) { quotes = out; quoteAt = new Date().toISOString(); quoteErr = null; checkAlerts(); }
    else quoteErr = 'empty';
  } catch (e) { quoteErr = String(e.message || e); }
}
function checkAlerts() {
  alerts = [];
  for (const b of snapshot.batches || []) for (const p of b.picks || []) {
    const qt = quotes[p.code]; if (!qt) continue;
    if (p.stop && qt.price <= p.stop) alerts.push({ code: p.code, name: p.name, type: 'stop', price: qt.price, level: p.stop, at: quoteAt });
    if (p.take && qt.price >= p.take) alerts.push({ code: p.code, name: p.name, type: 'take', price: qt.price, level: p.take, at: quoteAt });
    if (Math.abs(qt.pct) >= 9.5) alerts.push({ code: p.code, name: p.name, type: 'move9.5', price: qt.price, pct: qt.pct, at: quoteAt });
    else if (Math.abs(qt.pct) >= 5) alerts.push({ code: p.code, name: p.name, type: 'move5', price: qt.price, pct: qt.pct, at: quoteAt });
    else if (Math.abs(qt.pct) >= 3) alerts.push({ code: p.code, name: p.name, type: 'move3', price: qt.price, pct: qt.pct, at: quoteAt });
  }
}
function tradingNow() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
  const day = d.getDay(), mins = d.getHours() * 60 + d.getMinutes();
  return day >= 1 && day <= 5 && ((mins >= 570 && mins <= 690) || (mins >= 780 && mins <= 900));
}
async function loop() { await fetchQuotes(); setTimeout(loop, tradingNow() ? 60000 : 1800000); }
loop();

const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
function send(res, code, body, type) { res.writeHead(code, { 'Content-Type': type || 'application/json;charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); }
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/health') return send(res, 200, JSON.stringify({ ok: true, quote_at: quoteAt, quote_err: quoteErr, version: snapshot.version }));
  if (u.pathname === '/alerts') return send(res, 200, JSON.stringify({ alerts, quote_at: quoteAt }));
  if (u.pathname === '/api/state') return send(res, 200, JSON.stringify({ snapshot, quotes, quote_at: quoteAt, quote_err: quoteErr, alerts, server_time: new Date().toISOString() }));
  if (u.pathname === '/api/snapshot' && req.method === 'POST') {
    if (!TOKEN || req.headers['x-snapshot-token'] !== TOKEN) return send(res, 401, '{"error":"bad token"}');
    let body = ''; req.on('data', c => { body += c; if (body.length > 200000) req.destroy(); });
    req.on('end', () => {
      try { const s = JSON.parse(body); if (!Array.isArray(s.batches)) throw new Error('batches required');
        snapshot = s; fs.writeFileSync(SNAP + '.tmp', JSON.stringify(s)); fs.renameSync(SNAP + '.tmp', SNAP);
        fetchQuotes(); send(res, 200, JSON.stringify({ ok: true, version: s.version }));
      } catch (e) { send(res, 400, JSON.stringify({ error: String(e.message) })); }
    }); return;
  }
  const file = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  const fp = path.join(__dirname, 'public', path.basename(file));
  fs.readFile(fp, (e, data) => e ? send(res, 404, 'not found', 'text/plain') : send(res, 200, data, MIME[path.extname(fp)] || 'text/plain'));
}).listen(PORT, () => console.log('stock-watch on', PORT));
