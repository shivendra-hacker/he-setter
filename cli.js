#!/usr/bin/env node
/*
 * he-setter — command-line tool to apply HackerEarth audit fixes.
 *
 * Usage:
 *   node cli.js <command> [args]
 *
 * Commands:
 *   login                                  One-time: sign in (saves the session).
 *   audit <report.xlsx> [--out f.json]     Parse an audit report; print fixes and
 *                              [--all]      scaffold an instruction file.
 *   dump  <setterId>                        Read-only: dump a question's content to
 *                                           data/<id>/dump.json.
 *   fetch <setterId>                        Read-only: download a question's test
 *                                           files to data/<id>/current/.
 *   validate <questions.json>              Browser-free pre-flight: check the
 *                                          instruction file's shape, action
 *                                          fields and referenced files.
 *   run   <questions.json> [--apply]        Apply fixes. DRY-RUN unless --apply.
 *               [--only <id>] [--force]      Per-question timing -> metrics CSV.
 *   ui                                      Launch the local web console
 *                                          (http://127.0.0.1:4178): upload a
 *                                          report, run a file, watch live.
 *   help                                    Show this help.
 *
 * Typical flow for a new report:
 *   node cli.js login                       # once
 *   node cli.js audit report.xlsx --out q.json
 *   # fill in q.json actions (mechanical fixes; Claude only where judgement needed)
 *   node cli.js run q.json                  # dry-run: validates every edit
 *   node cli.js run q.json --apply          # apply + save, one question at a time
 *
 * Notes: runs a visible Chrome (headless is blocked with 403). Test-case add and
 * delete are immediate and irreversible — always dry-run first.
 */
const path = require('path');
const { spawnSync } = require('child_process');

const SRC = path.join(__dirname, 'src');
const [cmd, ...rest] = process.argv.slice(2);

const SCRIPTS = {
  login: 'login.js',
  audit: 'parse_audit.js',
  validate: 'validate_questions.js',
  dump: 'dump_question.js',
  fetch: 'fetch_testfiles.js',
  run: 'update_questions.js',
  ui: 'server.js',
};

function help() {
  const header = require('fs').readFileSync(__filename, 'utf8');
  console.log(header.slice(header.indexOf('/*') + 2, header.indexOf('*/')).replace(/^ \* ?/gm, ''));
}

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { help(); process.exit(0); }

const script = SCRIPTS[cmd];
if (!script) { console.error(`Unknown command: ${cmd}\n`); help(); process.exit(1); }

const res = spawnSync('node', [path.join(SRC, script), ...rest], { stdio: 'inherit' });
process.exit(res.status == null ? 1 : res.status);
