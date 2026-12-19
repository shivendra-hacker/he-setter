#!/usr/bin/env node
/*
 * Validate an instruction file WITHOUT opening a browser: checks JSON shape,
 * that each question has a setter_id and actions, that every action has a known
 * type and its required fields, and that any referenced files exist. Fast
 * pre-flight so mistakes are caught before a (slow, stateful) browser run.
 *
 *   node src/validate_questions.js <questions.json>
 *
 * Exit code 0 if clean, 1 if any error.
 */
const fs = require('fs');
const path = require('path');

const fileArg = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!fileArg) { console.error('Usage: node src/validate_questions.js <questions.json>'); process.exit(1); }
const INSTR = path.resolve(fileArg);
const ROOT = path.dirname(INSTR);

// required: list of required keys; oneOf: groups where at least one key must be present
const SPEC = {
  set_question_name: { required: ['text'] },
  set_statement: { oneOf: [['html', 'html_file']] },
  set_sample_explanation: { oneOf: [['html', 'html_file']] },
  set_summary: { oneOf: [['html', 'html_file']] },
  set_editorial: { oneOf: [['html', 'html_file']] },
  set_richtext: { required: ['field'], oneOf: [['html', 'html_file']] },
  replace_in_statement: { required: ['find', 'replace'] },
  replace_in_richtext: { required: ['find', 'replace'] },
  replace_sample_input: { required: ['file'], files: ['file'] },
  replace_sample_output: { required: ['file'], files: ['file'] },
  set_testcase_field: { required: ['position', 'set'] },
  delete_testcase: { required: ['position'] },
  add_testcase: { required: ['input_file', 'output_file'], files: ['input_file', 'output_file'] },
  set_boilerplate: { required: ['language'], oneOf: [['code', 'code_file']] },
  replace_in_boilerplate: { required: ['language', 'find', 'replace'] },
};
const FILE_KEYS = ['file', 'html_file', 'code_file', 'input_file', 'output_file'];

let errors = 0, warnings = 0;
const err = (m) => { console.error('  ✗ ' + m); errors++; };
const warn = (m) => { console.warn('  ! ' + m); warnings++; };

let data;
try { data = JSON.parse(fs.readFileSync(INSTR, 'utf8')); }
catch (e) { console.error('✗ Not valid JSON: ' + e.message); process.exit(1); }
let questions = Array.isArray(data) ? data : (data.questions || []);
if (!Array.isArray(questions)) { console.error('✗ Top level must be an array of questions.'); process.exit(1); }

console.log(`Validating ${questions.length} question(s) in ${path.basename(INSTR)}\n`);

questions.forEach((q, qi) => {
  const where = `Q${qi + 1} (${q.setter_id || '?'})`;
  if (!q.setter_id) err(`${where}: missing setter_id`);
  if (!q.question_name) warn(`${where}: no question_name — the live-title safety check will be skipped`);
  const actions = q.actions || [];
  if (!Array.isArray(actions)) { err(`${where}: actions must be an array`); return; }
  if (actions.length === 0) warn(`${where}: no actions (nothing to do)`);

  actions.forEach((a, ai) => {
    const at = `${where} action ${ai + 1}`;
    const spec = SPEC[a.type];
    if (!a.type) { err(`${at}: missing "type"`); return; }
    if (!spec) { err(`${at}: unknown type "${a.type}"`); return; }
    for (const k of spec.required || []) if (a[k] === undefined) err(`${at} (${a.type}): missing required "${k}"`);
    for (const group of spec.oneOf || []) if (!group.some((k) => a[k] !== undefined)) err(`${at} (${a.type}): needs one of ${group.join(' / ')}`);
    if (a.type === 'set_testcase_field' && a.set && typeof a.set === 'object' &&
        !['score', 'visible', 'explanation'].some((k) => a.set[k] !== undefined))
      err(`${at}: "set" must contain at least one of score / visible / explanation`);
    for (const k of ['position']) if (a[k] !== undefined && !Number.isInteger(a[k])) err(`${at}: "${k}" must be an integer`);
    // file existence
    for (const k of (spec.files || FILE_KEYS)) {
      if (a[k] !== undefined) {
        const p = path.isAbsolute(a[k]) ? a[k] : path.join(ROOT, a[k]);
        if (!fs.existsSync(p)) err(`${at}: file not found for "${k}": ${p}`);
      }
    }
  });
});

console.log(`\n${errors === 0 ? '✓ valid' : '✗ ' + errors + ' error(s)'}${warnings ? `, ${warnings} warning(s)` : ''}.`);
process.exit(errors ? 1 : 0);
