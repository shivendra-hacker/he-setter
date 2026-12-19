#!/usr/bin/env node
/*
 * Local web UI for he-setter. Serves a single terminal-themed page, parses an
 * uploaded audit report, lists instruction files, and streams live run
 * progress (current question name + count) as the runner processes each one.
 *
 *   node src/server.js            # http://127.0.0.1:4178
 *
 * Binds to localhost only. Runs are DRY-RUN unless the request explicitly asks
 * to apply. The UI drives the same cli.js pipeline you run by hand; it does NOT
 * author fixes (that needs Claude) — it executes an authored instruction file.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const UPLOADS = path.join(ROOT, 'uploads');
const CLI = path.join(ROOT, 'cli.js');
const PORT = Number(process.env.HE_UI_PORT || 4178);
const HOST = process.env.HE_UI_HOST || '127.0.0.1'; // set 0.0.0.0 for an internal-server deploy
const TOKEN = process.env.HE_UI_TOKEN || '';        // optional shared access token for /api/*
fs.mkdirSync(UPLOADS, { recursive: true });

const send = (res, code, body, type = 'application/json') =>
  { res.writeHead(code, { 'Content-Type': type }); res.end(body); };
const sendJson = (res, code, obj) => send(res, code, JSON.stringify(obj));

// Only allow instruction files that live inside the project.
function safeInside(p) {
  const abs = path.resolve(ROOT, p);
  return abs === ROOT || abs.startsWith(ROOT + path.sep) ? abs : null;
}

// Find candidate instruction files: *.json under fixes/ and the project root
// that are an array whose first item has a setter_id.
function listInstructionFiles() {
  const out = [];
  const scan = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { if (!['node_modules', '.git', 'data', '.chrome-profile'].includes(e.name)) scan(fp); }
      else if (e.name.endsWith('.json') && !e.name.includes('package')) {
        try {
          const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
          const arr = Array.isArray(j) ? j : j.questions;
          if (Array.isArray(arr) && arr[0] && arr[0].setter_id) {
            const actions = arr.reduce((n, q) => n + (q.actions ? q.actions.length : 0), 0);
            out.push({ path: path.relative(ROOT, fp), questions: arr.length, actions,
              authored: actions > 0, label: path.relative(ROOT, fp) });
          }
        } catch { /* not an instruction file */ }
      }
    }
  };
  scan(ROOT);
  const seen = new Set();
  return out.filter((f) => (seen.has(f.path) ? false : seen.add(f.path)))
    .sort((a, b) => a.path.localeCompare(b.path));
}

// The batch to run: HE_BATCH_FILE if set, else the newest batch.json under
// fixes/, else the newest instruction file. No per-run file choosing.
function activeBatchFile() {
  if (process.env.HE_BATCH_FILE) { const p = safeInside(process.env.HE_BATCH_FILE); if (p && fs.existsSync(p)) return p; }
  const files = listInstructionFiles().map((f) => path.join(ROOT, f.path));
  const batches = files.filter((p) => path.basename(p) === 'batch.json');
  const pool = batches.length ? batches : files;
  if (!pool.length) return null;
  return pool.map((p) => ({ p, m: fs.statSync(p).mtimeMs })).sort((a, b) => b.m - a.m)[0].p;
}

function batchSummary() {
  const bf = activeBatchFile();
  if (!bf) return { file: null, count: 0, totalActions: 0, questions: [] };
  const arr = JSON.parse(fs.readFileSync(bf, 'utf8'));
  const questions = (Array.isArray(arr) ? arr : arr.questions || []).map((q) => ({
    setter_id: q.setter_id, question_name: q.question_name || '', fix: q._fix || '',
    actions: (q.actions || []).length, action_types: [...new Set((q.actions || []).map((a) => a.type))],
  }));
  return { file: path.relative(ROOT, bf), count: questions.length,
    totalActions: questions.reduce((n, q) => n + q.actions, 0), questions };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  try {
    // --- optional access gate for API routes ---
    if (TOKEN && u.pathname.startsWith('/api/')) {
      const given = req.headers['x-token'] || u.searchParams.get('token') || '';
      if (given !== TOKEN) return sendJson(res, 401, { error: 'unauthorized' });
    }
    // --- static ---
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
      return send(res, 200, fs.readFileSync(path.join(PUBLIC, 'index.html')), 'text/html; charset=utf-8');
    }
    // --- the batch of fixes that RUN will apply (no per-run choosing) ---
    if (req.method === 'GET' && u.pathname === '/api/batch') {
      return sendJson(res, 200, batchSummary());
    }
    // --- upload audit report (raw bytes; filename in header) ---
    if (req.method === 'POST' && u.pathname === '/api/upload') {
      const name = (req.headers['x-filename'] || 'report.xlsx').toString().replace(/[^\w.\- ]/g, '_');
      const buf = await readBody(req);
      const dest = path.join(UPLOADS, name);
      fs.writeFileSync(dest, buf);
      const scaffold = path.join(UPLOADS, name.replace(/\.[^.]+$/, '') + '.scaffold.json');
      const child = spawn('node', [CLI, 'audit', dest, '--out', scaffold], { cwd: ROOT });
      let outLog = '';
      child.stdout.on('data', (d) => (outLog += d));
      child.stderr.on('data', (d) => (outLog += d));
      child.on('close', (code) => {
        if (code !== 0 || !fs.existsSync(scaffold)) return sendJson(res, 500, { error: 'audit failed', log: outLog });
        const questions = JSON.parse(fs.readFileSync(scaffold, 'utf8'));
        sendJson(res, 200, { ok: true, count: questions.length, questions, scaffold: path.relative(ROOT, scaffold) });
      });
      return;
    }
    // --- run an instruction file, streaming progress as NDJSON ---
    if (req.method === 'POST' && u.pathname === '/api/run') {
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const abs = (body.file && safeInside(body.file)) || activeBatchFile();
      if (!abs || !fs.existsSync(abs)) return sendJson(res, 400, { error: 'no batch instruction file found' });
      const args = [CLI, 'run', abs];
      if (body.apply === true) args.push('--apply');
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });
      const child = spawn('node', args, { cwd: ROOT, env: { ...process.env, HE_PROGRESS: '1' } });
      let buf = '';
      const pump = (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          if (line.startsWith('@@PROGRESS ')) res.write(line.slice(11) + '\n');
          else if (line.trim()) res.write(JSON.stringify({ event: 'log', line }) + '\n');
        }
      };
      child.stdout.on('data', (d) => pump(d.toString()));
      child.stderr.on('data', (d) => pump(d.toString()));
      child.on('close', (code) => { res.write(JSON.stringify({ event: 'exit', code }) + '\n'); res.end(); });
      req.on('close', () => { try { child.kill(); } catch {} });
      return;
    }
    send(res, 404, 'Not found', 'text/plain');
  } catch (e) {
    sendJson(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  const shown = HOST === '0.0.0.0' ? `http://<this-server-ip>:${PORT}` : `http://${HOST}:${PORT}`;
  console.log(`\n  he-setter UI  ->  ${shown}${TOKEN ? '   (token required: append ?token=…)' : ''}`);
  if (HOST === '0.0.0.0' && !TOKEN) console.log('  ! bound to all interfaces with no HE_UI_TOKEN — keep this on a trusted internal network.');
  console.log('  (Ctrl+C to stop)\n');
});
