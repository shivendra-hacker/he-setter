#!/usr/bin/env node
/*
 * Parse a HackerEarth audit report (.xlsx) and extract, per question, the
 * setter id, title, flagged checks, issues and the recommended fix. Prints a
 * human-readable report and writes a scaffold instruction file you (or Claude)
 * then fill in with concrete actions.
 *
 *   node src/parse_audit.js <report.xlsx> [--out <scaffold.json>] [--all]
 *
 * By default only questions that appear to need a fix are scaffolded; --all
 * includes every row.
 */
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const outIdx = args.indexOf('--out');
const OUT = outIdx !== -1 ? args[outIdx + 1] : null;
const ALL = args.includes('--all');

if (!file) { console.error('Usage: node src/parse_audit.js <report.xlsx> [--out <scaffold.json>] [--all]'); process.exit(1); }

const wb = XLSX.readFile(file);
// Prefer a sheet named Summary; else the first sheet.
const sheetName = wb.SheetNames.find((n) => /summary/i.test(n)) || wb.SheetNames[0];
const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, blankrows: false, defval: '' });
if (!rows.length) { console.error('Empty sheet:', sheetName); process.exit(1); }

const header = rows[0].map((h) => String(h).trim());
const findCol = (...names) => {
  for (const n of names) {
    const i = header.findIndex((h) => h.toLowerCase() === n.toLowerCase());
    if (i !== -1) return i;
  }
  // fuzzy contains
  for (const n of names) {
    const i = header.findIndex((h) => h.toLowerCase().includes(n.toLowerCase()));
    if (i !== -1) return i;
  }
  return -1;
};

const cId = findCol('Setter_ID', 'setter id', 'setterid');
const cTitle = findCol('Title', 'Question Title', 'name');
const cIssues = findCol('Other comments (issues)', 'issues', 'comments');
const cFix = findCol('Fix for PS', 'fix', 'recommended fix');

if (cId === -1) { console.error('Could not find a Setter_ID column. Headers:', header.join(' | ')); process.exit(1); }

// Check columns = Yes/No style columns (anything not id/title/status/meta/fix/issues
// and not the per-language Platform:/Boilerplate: columns).
const skip = new Set([cId, cTitle, cIssues, cFix]);
const checkCols = header
  .map((h, i) => ({ h, i }))
  .filter(({ h, i }) => !skip.has(i) && !/^platform:|^boilerplate:/i.test(h) &&
    !/^(question|problem id|status|languages reviewed|author)$/i.test(h));

const needsFix = (fix) => {
  const f = String(fix || '').trim().toLowerCase();
  return f && !/^no fix needed|^none\b|^n\/?a$/.test(f);
};

const questions = [];
for (const r of rows.slice(1)) {
  const id = r[cId];
  if (id === '' || id == null) continue;
  const title = cTitle !== -1 ? String(r[cTitle]).trim() : '';
  const issues = cIssues !== -1 ? String(r[cIssues]).trim() : '';
  const fix = cFix !== -1 ? String(r[cFix]).trim() : '';
  const flagged = checkCols
    .map(({ h, i }) => ({ h, v: String(r[i] || '').trim() }))
    .filter(({ v }) => v && !/^yes\b/i.test(v) && !/^(ok|n\/?a|-)$/i.test(v));
  questions.push({ id: String(id), title, issues, fix, flagged });
}

// ---- Human-readable report ----
console.log(`\nAudit: ${path.basename(file)}  (sheet "${sheetName}")  —  ${questions.length} question(s)\n`);
let fixCount = 0;
for (const q of questions) {
  const need = needsFix(q.fix) || q.flagged.length;
  if (need) fixCount++;
  console.log('='.repeat(90));
  console.log(`${need ? '• NEEDS FIX' : '  ok      '}  ${q.id}  ${q.title}`);
  if (q.flagged.length) {
    console.log('   flagged:');
    for (const f of q.flagged) console.log(`     - ${f.h}: ${f.v.slice(0, 80)}`);
  }
  if (q.issues) console.log('   issues: ' + q.issues.slice(0, 400) + (q.issues.length > 400 ? ' …' : ''));
  if (q.fix) console.log('   fix:    ' + q.fix.slice(0, 400) + (q.fix.length > 400 ? ' …' : ''));
}
console.log('='.repeat(90));
console.log(`\n${fixCount} question(s) appear to need a fix.\n`);

// ---- Scaffold instruction file ----
const scaffold = questions
  .filter((q) => ALL || needsFix(q.fix) || q.flagged.length)
  .map((q) => ({
    setter_id: q.id,
    question_name: q.title,
    _issues: q.issues,
    _fix: q.fix,
    _flagged: q.flagged.map((f) => `${f.h}: ${f.v}`),
    actions: [],
  }));

if (OUT) {
  fs.writeFileSync(OUT, JSON.stringify(scaffold, null, 2));
  console.log(`Scaffold written to ${OUT} — fill in each question's "actions" (the _issues/_fix/_flagged`);
  console.log(`fields are notes and are ignored by the runner). Then: he run ${OUT} [--apply]\n`);
} else {
  console.log('Pass --out <file.json> to write a scaffold instruction file.\n');
}
