#!/usr/bin/env node
/*
 * HackerEarth setter — batch auto-update harness.
 *
 * Reads an instruction file (JSON) describing, per question, a setter_id and a
 * list of actions to apply. For each question it:
 *   1. navigates to the setter form for that setter_id,
 *   2. verifies the on-page question name matches what the sheet expects,
 *   3. applies each action in order,
 *   4. clicks "Save changes",
 *   5. moves on to the next question.
 *
 * SAFETY: runs in DRY-RUN by default (nothing is changed or saved). It only
 * mutates the page and clicks Save when you pass --apply. Deleting a test case
 * is IRREVERSIBLE (immediate server-side AJAX) — review the dry-run log first.
 *
 * Usage:
 *   node src/update_questions.js <instructions.json>            # dry run
 *   node src/update_questions.js <instructions.json> --apply    # really do it
 *   node src/update_questions.js <instructions.json> --only 58442
 *   node src/update_questions.js <instructions.json> --apply --force   # skip name check
 *
 * See questions.example.json for the instruction schema.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const config = require('./config');

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const FORCE = argv.includes('--force');
const onlyIdx = argv.indexOf('--only');
const ONLY = onlyIdx !== -1 ? String(argv[onlyIdx + 1]) : null;
const fileArg = argv.find((a, i) => !a.startsWith('--') && (i === 0 || argv[i - 1] !== '--only'));

if (!fileArg) {
  console.error('Usage: node src/update_questions.js <instructions.json> [--apply] [--only <setterId>] [--force]');
  process.exit(1);
}

const INSTRUCTIONS_PATH = path.resolve(fileArg);
const DATA_ROOT = path.dirname(INSTRUCTIONS_PATH); // file paths in actions are resolved relative to the instruction file

// Friendly field name -> CKEditor underlying element name (verified on the form)
const RICHTEXT_FIELDS = {
  statement: 'description',
  description: 'description',
  sample_explanation: 'sample_explanation',
  explanation: 'sample_explanation',
  summary: 'summary',
  short_description: 'summary',
  editorial: 'editorial',
};

// Boilerplate / code-snippet language tokens as used in the form's element ids
// (id_<LANG>_snippet, id_<LANG>_snippet_head, id_<LANG>_snippet_tail; enable
// checkbox id_<LANG>). Verified live.
const VALID_LANG_TOKENS = new Set([
  'BASH', 'C', 'CPP14', 'CPP17', 'CLOJURE', 'CSHARP', 'D', 'ERLANG', 'FSHARP',
  'GO', 'GO1_26', 'GROOVY', 'HASKELL', 'JAVA8', 'JAVA14', 'JAVA17',
  'JAVASCRIPT_NODE', 'JULIA', 'KOTLIN', 'LISP_SBCL', 'LUA', 'OBJECTIVEC',
  'OCAML', 'OCTAVE', 'PASCAL', 'PERL', 'PHP', 'PYTHON', 'PYTHON3', 'PYTHON3_8',
  'R', 'RACKET', 'RUBY', 'RUST', 'SCALA', 'SWIFT', 'TYPESCRIPT', 'VB',
]);

// Accept human-friendly language names and map them to the form's token.
const LANG_ALIASES = {
  'C++': 'CPP17', 'CPP': 'CPP17', 'C++14': 'CPP14', 'C++17': 'CPP17',
  'C#': 'CSHARP', 'JAVA': 'JAVA17', 'PY': 'PYTHON3', 'PYTHON2': 'PYTHON',
  'PYTHON3.8': 'PYTHON3_8', 'JS': 'JAVASCRIPT_NODE', 'JAVASCRIPT': 'JAVASCRIPT_NODE',
  'NODE': 'JAVASCRIPT_NODE', 'NODEJS': 'JAVASCRIPT_NODE', 'TS': 'TYPESCRIPT',
  'GOLANG': 'GO',
};

function resolveLang(input) {
  const key = String(input).trim().toUpperCase();
  const token = LANG_ALIASES[key] || key;
  if (!VALID_LANG_TOKENS.has(token)) {
    throw new Error(`Unknown language "${input}" (resolved "${token}"). Valid tokens: ${[...VALID_LANG_TOKENS].join(', ')}`);
  }
  return token;
}

const SNIPPET_SUFFIX = { body: '_snippet', head: '_snippet_head', tail: '_snippet_tail' };

function log(...a) { console.log(...a); }
function warn(...a) { console.warn('  ! ', ...a); }
function tag() { return APPLY ? '[APPLY]' : '[DRY-RUN]'; }

// --- Metrics -------------------------------------------------------------
// Append one row per question to a CSV so each run's per-question timing is
// captured. Script time is the end-to-end wall clock from opening the page to
// after Save. The claude_tokens column is left blank for manual entry from
// Claude Code's own usage (the script cannot observe Claude token spend).
const METRICS_FILE = process.env.HE_METRICS_FILE || path.join(__dirname, '..', 'metrics', 'run-metrics.csv');
const METRICS_COLS = ['timestamp', 'mode', 'setter_id', 'question_name', 'num_actions', 'action_types', 'duration_s', 'status', 'claude_tokens', 'claude_minutes'];
function csvCell(v) { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function appendMetrics(rows) {
  if (!rows.length) return;
  try {
    fs.mkdirSync(path.dirname(METRICS_FILE), { recursive: true });
    const fresh = !fs.existsSync(METRICS_FILE);
    const lines = rows.map((r) => METRICS_COLS.map((c) => csvCell(r[c])).join(','));
    fs.appendFileSync(METRICS_FILE, (fresh ? METRICS_COLS.join(',') + '\n' : '') + lines.join('\n') + '\n');
    log(`\nMetrics appended to ${METRICS_FILE}`);
  } catch (e) { warn('Could not write metrics: ' + e.message); }
}

// --- Progress events (for the UI) ---------------------------------------
// When HE_PROGRESS is set, emit one machine-readable line per lifecycle event,
// prefixed with @@PROGRESS, which the UI server parses from stdout.
const PROGRESS = !!process.env.HE_PROGRESS;
function progress(obj) { if (PROGRESS) process.stdout.write('@@PROGRESS ' + JSON.stringify(obj) + '\n'); }

function resolveFile(p) {
  const abs = path.isAbsolute(p) ? p : path.join(DATA_ROOT, p);
  if (!fs.existsSync(abs)) throw new Error(`File not found: ${abs}`);
  return abs;
}

// ---------------------------------------------------------------------------
// CKEditor helpers (run in page context)
// ---------------------------------------------------------------------------
async function setRichText(page, fieldName, html) {
  const elName = RICHTEXT_FIELDS[fieldName] || fieldName;
  await page.evaluate(({ elName, html }) => {
    if (typeof CKEDITOR === 'undefined') throw new Error('CKEDITOR global not found on page');
    const inst = Object.values(CKEDITOR.instances)
      .find((i) => i.element && i.element.$ && i.element.$.name === elName);
    if (!inst) throw new Error('No CKEditor instance for field: ' + elName);
    inst.setData(html);
    inst.updateElement();
  }, { elName, html });
}

async function getRichText(page, fieldName) {
  const elName = RICHTEXT_FIELDS[fieldName] || fieldName;
  return page.evaluate(({ elName }) => {
    const inst = Object.values(CKEDITOR.instances)
      .find((i) => i.element && i.element.$ && i.element.$.name === elName);
    return inst ? inst.getData() : null;
  }, { elName });
}

// Read-only: how many times `find` occurs in a rich-text field (for dry-run).
async function countInRichText(page, fieldName, find) {
  const elName = RICHTEXT_FIELDS[fieldName] || fieldName;
  return page.evaluate(({ elName, find }) => {
    const inst = Object.values(CKEDITOR.instances)
      .find((i) => i.element && i.element.$ && i.element.$.name === elName);
    if (!inst) return { error: 'no editor for ' + elName };
    const data = inst.getData();
    let c = 0, idx = 0;
    while (find && (idx = data.indexOf(find, idx)) !== -1) { c++; idx += find.length; }
    return { count: c };
  }, { elName, find });
}

async function replaceInRichText(page, fieldName, find, replace, all) {
  const elName = RICHTEXT_FIELDS[fieldName] || fieldName;
  return page.evaluate(({ elName, find, replace, all }) => {
    const inst = Object.values(CKEDITOR.instances)
      .find((i) => i.element && i.element.$ && i.element.$.name === elName);
    if (!inst) throw new Error('No CKEditor instance for field: ' + elName);
    let data = inst.getData();
    const before = data;
    if (all) data = data.split(find).join(replace);
    else data = data.replace(find, replace);
    const changed = data !== before;
    if (changed) { inst.setData(data); inst.updateElement(); }
    return { changed };
  }, { elName, find, replace, all });
}

// Set a boilerplate snippet textarea (body/head/tail) for a language. The
// textareas are plain and hidden, so we set .value and fire input/change rather
// than using fill() (which refuses hidden elements). Optionally tick the
// language's enable checkbox.
async function setBoilerplate(page, token, section, code, enable) {
  const suffix = SNIPPET_SUFFIX[section];
  if (!suffix) throw new Error(`Bad snippet section "${section}" (use body|head|tail)`);
  return page.evaluate(({ token, suffix, code, enable }) => {
    const ta = document.getElementById('id_' + token + suffix);
    if (!ta) throw new Error('No snippet textarea: id_' + token + suffix);
    ta.value = code;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    if (enable) {
      const cb = document.getElementById('id_' + token);
      if (cb && !cb.checked) cb.click();
    }
    return { ok: true };
  }, { token, suffix, code, enable });
}

async function countInBoilerplate(page, token, section, find) {
  const suffix = SNIPPET_SUFFIX[section];
  if (!suffix) return { error: 'bad section ' + section };
  return page.evaluate(({ token, suffix, find }) => {
    const ta = document.getElementById('id_' + token + suffix);
    if (!ta) return { error: 'no textarea id_' + token + suffix };
    const data = ta.value; let c = 0, idx = 0;
    while (find && (idx = data.indexOf(find, idx)) !== -1) { c++; idx += find.length; }
    return { count: c };
  }, { token, suffix, find });
}

async function replaceInBoilerplate(page, token, section, find, replace, all) {
  const suffix = SNIPPET_SUFFIX[section];
  if (!suffix) throw new Error(`Bad snippet section "${section}" (use body|head|tail)`);
  return page.evaluate(({ token, suffix, find, replace, all }) => {
    const ta = document.getElementById('id_' + token + suffix);
    if (!ta) throw new Error('No snippet textarea: id_' + token + suffix);
    const before = ta.value;
    ta.value = all ? before.split(find).join(replace) : before.replace(find, replace);
    const changed = ta.value !== before;
    if (changed) {
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { changed };
  }, { token, suffix, find, replace, all });
}

// Read the ordered list of test-case ids (one per row, top to bottom).
async function getTestcaseIds(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('a.delete-item-ajax')]
      .map((a) => (a.getAttribute('target') || '').replace('testcase', ''))
      .filter(Boolean)
  );
}

// ---------------------------------------------------------------------------
// Per-question processing
// ---------------------------------------------------------------------------
async function processQuestion(page, q) {
  const url = config.buildUrl(q.setter_id);
  log(`\n=== Question ${q.setter_id} — ${q.question_name || '(no name given)'} ===`);
  log(`    ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
  // Wait for the form to be interactive (title field + CKEditor present).
  await page.waitForSelector('#id_title', { timeout: config.actionTimeoutMs });
  await page.waitForFunction(() => typeof CKEDITOR !== 'undefined' && Object.keys(CKEDITOR.instances).length > 0,
    null, { timeout: config.actionTimeoutMs }).catch(() => warn('CKEditor not detected (rich-text actions may fail)'));

  // --- Safety: confirm we are on the right problem ---
  const onPageName = (await page.inputValue('#id_title').catch(() => '')) || '';
  if (q.question_name) {
    const a = onPageName.trim().toLowerCase();
    const b = String(q.question_name).trim().toLowerCase();
    if (a !== b) {
      warn(`Name mismatch: page says "${onPageName}" but sheet expects "${q.question_name}".`);
      if (APPLY && !FORCE) { warn('Skipping this question in apply mode (use --force to override).'); return { skipped: true }; }
      warn(APPLY ? 'Proceeding because --force was given.' : 'Dry-run: continuing so you can review (apply would skip this without --force).');
    } else {
      log(`    Verified question name: "${onPageName}"`);
    }
  }

  let mutated = false;
  for (const action of (q.actions || [])) {
    try {
      const didMutate = await applyAction(page, action);
      mutated = mutated || didMutate;
    } catch (e) {
      warn(`Action ${action.type} FAILED: ${e.message}`);
      if (!q.continue_on_error) throw e;
    }
  }

  if (!mutated) { log('    No changes applied.'); return { saved: false }; }

  if (!APPLY) {
    log(`    ${tag()} Would click "Save changes" now.`);
    return { saved: false };
  }

  // Save
  await page.click('#save_as_draft', { timeout: config.actionTimeoutMs });
  await page.waitForTimeout(2500); // allow the save request to complete
  log('    [APPLY] Clicked "Save changes".');
  return { saved: true };
}

// ---------------------------------------------------------------------------
// Action dispatch
// Returns true if it mutated (or would mutate) the page.
// ---------------------------------------------------------------------------
async function applyAction(page, action) {
  switch (action.type) {
    // ---- Plain text: question name --------------------------------------
    case 'set_question_name': {
      log(`    ${tag()} set question name -> "${action.text}"`);
      if (APPLY) await page.fill('#id_title', action.text);
      return true;
    }

    // ---- Rich text (CKEditor) -------------------------------------------
    case 'set_statement':
    case 'set_sample_explanation':
    case 'set_summary':
    case 'set_editorial':
    case 'set_richtext': {
      const field = action.field || action.type.replace('set_', '');
      const html = action.html != null ? action.html : fs.readFileSync(resolveFile(action.html_file), 'utf8');
      log(`    ${tag()} set rich-text field "${field}" (${html.length} chars)`);
      if (APPLY) await setRichText(page, field, html);
      return true;
    }

    case 'replace_in_statement':
    case 'replace_in_richtext': {
      const field = action.field || 'statement';
      log(`    ${tag()} replace in "${field}": ${JSON.stringify(action.find)} -> ${JSON.stringify(action.replace)}${action.all ? ' (all)' : ''}`);
      if (APPLY) {
        const r = await replaceInRichText(page, field, action.find, action.replace, !!action.all);
        if (!r.changed) warn('replace found no match — nothing changed.');
      } else {
        const c = await countInRichText(page, field, action.find);
        if (c.error) warn(c.error);
        else if (c.count === 0) warn('dry-run: find string NOT present (0 matches) — this edit would do nothing.');
        else log(`      dry-run: ${c.count} match(es) for the find string.`);
      }
      return true;
    }

    // ---- Sample input / output files ------------------------------------
    case 'replace_sample_input':
    case 'replace_sample_output': {
      const sel = action.type === 'replace_sample_input' ? '#id_sample_input_file' : '#id_sample_output_file';
      const file = resolveFile(action.file);
      log(`    ${tag()} upload ${action.type === 'replace_sample_input' ? 'sample input' : 'sample output'} <- ${file}`);
      if (APPLY) await page.setInputFiles(sel, file);
      return true;
    }

    // ---- Test cases ------------------------------------------------------
    case 'set_testcase_field': {
      // position is 1-based, matching the visible table order.
      const ids = await getTestcaseIds(page);
      const id = ids[action.position - 1];
      if (!id) throw new Error(`No test case at position ${action.position} (found ${ids.length}).`);
      log(`    ${tag()} test case #${action.position} (id ${id}): set ${JSON.stringify(action.set)}`);
      if (APPLY) {
        if (action.set.score != null) await page.fill(`input[name="score${id}"]`, String(action.set.score));
        if (action.set.explanation != null) await page.fill(`input[name="explanation${id}"]`, String(action.set.explanation));
        if (action.set.visible != null) await page.setChecked(`input[name="visibility${id}"]`, !!action.set.visible);
      }
      return true;
    }

    case 'delete_testcase': {
      // IRREVERSIBLE immediate AJAX delete.
      const ids = await getTestcaseIds(page);
      const id = ids[action.position - 1];
      if (!id) throw new Error(`No test case at position ${action.position} (found ${ids.length}).`);
      log(`    ${tag()} DELETE test case #${action.position} (id ${id}) — IRREVERSIBLE`);
      if (APPLY) {
        // Accept any confirm() dialog the delete may raise.
        page.once('dialog', (d) => d.accept().catch(() => {}));
        await page.click(`a.delete-item-ajax[target="testcase${id}"]`, { timeout: config.actionTimeoutMs });
        await page.waitForTimeout(1500); // let the AJAX delete settle + table re-render
      }
      return true;
    }

    case 'add_testcase': {
      // NOTE: validated structurally (upload via #input-file / #output-file,
      // then set score/visible/explanation on the new row), but please run this
      // on ONE question with --apply and eyeball the result before batch use,
      // since the exact post-upload row behaviour can vary.
      const inFile = resolveFile(action.input_file);
      const outFile = resolveFile(action.output_file);
      log(`    ${tag()} ADD test case: input=${inFile} output=${outFile} score=${action.score ?? '(default)'} visible=${!!action.visible}`);
      if (APPLY) {
        const before = await getTestcaseIds(page);
        await page.setInputFiles('#input-file', inFile);
        await page.setInputFiles('#output-file', outFile);
        // Upload is an immediate AJAX add; the new row can take a while for a
        // large file. Poll up to ~30s for a new test-case id to appear.
        let newId = null;
        for (let i = 0; i < 30; i++) {
          await page.waitForTimeout(1000);
          const after = await getTestcaseIds(page);
          newId = after.find((x) => !before.includes(x));
          if (newId) break;
        }
        if (newId) {
          if (action.score != null) await page.fill(`input[name="score${newId}"]`, String(action.score)).catch((e) => warn('score set failed: ' + e.message));
          if (action.explanation != null) await page.fill(`input[name="explanation${newId}"]`, String(action.explanation)).catch(() => {});
          if (action.visible != null) await page.setChecked(`input[name="visibility${newId}"]`, !!action.visible).catch((e) => warn('visibility set failed: ' + e.message));
          log(`      added test-case id ${newId}; set score=${action.score ?? '(default)'} visible=${!!action.visible}`);
        } else {
          warn('Could not identify the new test-case row after upload within 30s.');
        }
      }
      return true;
    }

    // ---- Boilerplate / code snippets ------------------------------------
    // Code Snippets (Summary tab): each language has Head / Body / Tail
    // textareas (id_<LANG>_snippet[_head|_tail]) and an enable checkbox id_<LANG>.
    case 'set_boilerplate': {
      const token = resolveLang(action.language);
      const section = (action.section || 'body').toLowerCase();
      const code = action.code != null ? action.code : fs.readFileSync(resolveFile(action.code_file), 'utf8');
      log(`    ${tag()} set boilerplate ${token}/${section} (${code.length} chars)${action.enable ? ' + enable language' : ''}`);
      if (APPLY) await setBoilerplate(page, token, section, code, !!action.enable);
      return true;
    }

    case 'replace_in_boilerplate': {
      const token = resolveLang(action.language);
      const section = (action.section || 'body').toLowerCase();
      log(`    ${tag()} replace in boilerplate ${token}/${section}: ${JSON.stringify(action.find)} -> ${JSON.stringify(action.replace)}${action.all ? ' (all)' : ''}`);
      if (APPLY) {
        const r = await replaceInBoilerplate(page, token, section, action.find, action.replace, !!action.all);
        if (!r.changed) warn('replace found no match — nothing changed.');
      } else {
        const c = await countInBoilerplate(page, token, section, action.find);
        if (c.error) warn(c.error);
        else if (c.count === 0) warn('dry-run: find string NOT present (0 matches) — this edit would do nothing.');
        else log(`      dry-run: ${c.count} match(es) in ${token}/${section}.`);
      }
      return true;
    }

    default:
      throw new Error(`Unknown action type: ${action.type}`);
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
(async () => {
  const raw = fs.readFileSync(INSTRUCTIONS_PATH, 'utf8');
  let questions = JSON.parse(raw);
  if (!Array.isArray(questions)) questions = questions.questions || [];
  if (ONLY) questions = questions.filter((q) => String(q.setter_id) === ONLY);

  log(`${tag()} Loaded ${questions.length} question(s) from ${INSTRUCTIONS_PATH}`);
  if (!APPLY) log('Nothing will be changed or saved. Add --apply to perform the fixes.');
  if (questions.length === 0) { log('No questions to process.'); process.exit(0); }

  const launchOpts = { headless: config.headless };
  if (config.channel) launchOpts.channel = config.channel;
  if (config.profileDirectory) launchOpts.args = [`--profile-directory=${config.profileDirectory}`];

  const context = await chromium.launchPersistentContext(config.userDataDir, launchOpts);
  context.setDefaultTimeout(config.actionTimeoutMs);
  const page = context.pages()[0] || (await context.newPage());

  progress({ event: 'start', total: questions.length, mode: APPLY ? 'apply' : 'dry-run' });
  const summary = [];
  const statusOf = (s) => s.error ? 'error' : s.skipped ? 'skipped' : s.saved ? 'saved' : (APPLY ? 'no-changes' : 'dry-run-ok');
  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    progress({ event: 'question', index: i + 1, total: questions.length, setter_id: q.setter_id, name: q.question_name || '' });
    const t0 = Date.now();
    let res;
    try {
      res = await processQuestion(page, q);
    } catch (e) {
      warn(`Question ${q.setter_id} aborted: ${e.message}`);
      res = { error: e.message };
    }
    const durationMs = Date.now() - t0;
    const row = { id: q.setter_id, name: q.question_name || '', numActions: (q.actions || []).length,
      actionTypes: [...new Set((q.actions || []).map((a) => a.type))].join('|'), durationMs, ...res };
    summary.push(row);
    progress({ event: 'question_done', index: i + 1, total: questions.length, setter_id: q.setter_id,
      name: q.question_name || '', status: statusOf(row), duration_s: +(durationMs / 1000).toFixed(1) });
    if (APPLY && config.pauseBetweenQuestionsMs) await page.waitForTimeout(config.pauseBetweenQuestionsMs);
  }
  const ts = new Date().toISOString();

  log('\n===== Summary =====');
  log(`  ${'setter'.padEnd(8)} ${'time'.padStart(7)}  status   question`);
  let totalMs = 0;
  for (const s of summary) {
    totalMs += s.durationMs || 0;
    const t = ((s.durationMs || 0) / 1000).toFixed(1) + 's';
    log(`  ${String(s.id).padEnd(8)} ${t.padStart(7)}  ${statusOf(s).padEnd(8)} ${s.name}${s.error ? ' — ' + s.error : ''}`);
  }
  log(`  ${''.padEnd(8)} ${(totalMs / 1000).toFixed(1) + 's'.padStart(0)} total for ${summary.length} question(s)`);

  // Persist per-question metrics (both dry-run and apply; mode column distinguishes).
  appendMetrics(summary.map((s) => ({
    timestamp: ts, mode: APPLY ? 'apply' : 'dry-run', setter_id: s.id, question_name: s.name,
    num_actions: s.numActions, action_types: s.actionTypes,
    duration_s: ((s.durationMs || 0) / 1000).toFixed(1), status: statusOf(s),
    claude_tokens: '', claude_minutes: '',
  })));

  progress({ event: 'end', total: summary.length, total_s: +(totalMs / 1000).toFixed(1),
    results: summary.map((s) => ({ setter_id: s.id, name: s.name, status: statusOf(s), duration_s: +((s.durationMs || 0) / 1000).toFixed(1) })) });

  await context.close();
  process.exit(0);
})().catch((e) => { progress({ event: 'fatal', message: e.message }); console.error('FATAL:', e); process.exit(1); });
