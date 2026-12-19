# he-setter — HackerEarth setter audit-fix tool

A command-line tool that opens each setter problem by its **setter ID**, applies a
list of fixes, clicks **Save changes**, and moves to the next question — one
question end-to-end before the next.

```
https://app.hackerearth.com/setter/problemform/<workspace>/<template>/<SETTER_ID>/
```

Everything is run with commands. Claude is only needed to turn an audit report's
prose fixes into concrete actions (and to generate new content like test cases);
the mechanical steps — reading the report, dumping a question, applying fixes,
saving — are all scripted.

## Install (once)

```bash
npm install          # Playwright + xlsx (Chrome itself is reused, not downloaded)
node cli.js login    # opens a visible Chrome; sign in once, the session is saved
```

## Commands

```
node cli.js <command> [args]

  login                                  Sign in once (saves the session).
  audit <report.xlsx> [--out f.json]     Parse an audit report: print each
                             [--all]      question's issues/fix and scaffold an
                                          instruction file.
  dump  <setterId>                        Read-only: dump a question's content to
                                          data/<id>/dump.json.
  fetch <setterId>                        Read-only: download a question's test
                                          files to data/<id>/current/.
  validate <questions.json>               Browser-free pre-flight: check shape,
                                          action fields and referenced files.
  run   <questions.json> [--apply]        Apply fixes. DRY-RUN unless --apply.
              [--only <id>] [--force]      Per-question timing -> metrics/run-metrics.csv.
  ui                                      Launch the local web console (upload a
                                          report, run a file, watch live progress).
  help
```

`npm run <command> -- <args>` works too (e.g. `npm run dump -- 66331`).

## Workflow for a new report

```bash
node cli.js audit report.xlsx --out q.json     # 1. see fixes + get a scaffold
#   2. fill in each question's "actions" in q.json.
#      Mechanical find/replace you can write yourself; for fixes that need
#      judgement or new test content, ask Claude to author the actions.
node cli.js validate q.json                     # 3. pre-flight (no browser)
node cli.js run q.json                          # 4. DRY-RUN: validates every edit,
#                                                     counts find/replace matches,
#                                                     checks files exist
node cli.js run q.json --apply                  # 5. apply + save, one question at a time
```

Each `run` appends a per-question timing row to `metrics/run-metrics.csv`
(`claude_tokens` / `claude_minutes` columns are left blank for you to fill from
Claude Code's own usage — the script cannot observe Claude's token spend).

The scaffold's `_issues` / `_fix` / `_flagged` fields are notes for you — the
runner ignores any key starting with `_`.

## Web console (UI)

A terminal-themed local console for demos and day-to-day runs:

```bash
node cli.js ui          # http://127.0.0.1:4178  (localhost only)
```

Upload the audit report (it is parsed and the questions listed), pick an
instruction file, and hit **RUN**. The live panel shows the current question's
name and count (`[3 / 10]`), a progress bar, a per-question status table, and a
streaming console. It defaults to **DRY-RUN** (safe, drives Chrome read-only);
**APPLY** is a deliberate, confirmed toggle.

The UI *executes* an authored instruction file — it does not author fixes. Turning
a report's prose into actions (and generating new test cases) is still done in
Claude Code; the console runs the result and shows progress.

### Running it for the whole team (internal server)

To host the console on a shared internal server instead of each person running it
locally, see **[deploy/DEPLOY.md](deploy/DEPLOY.md)** (systemd unit + Xvfb for the
headful browser + one-time login). Key env vars: `HE_UI_HOST=0.0.0.0` to bind to
the network, and `HE_UI_TOKEN` to require a shared access token. Keep it on a
trusted internal network — it drives a logged-in HackerEarth session, so it must
not be exposed publicly.

## Instruction file format

An array of questions; each has a `setter_id`, a `question_name` (checked against
the live title before anything is touched), and ordered `actions`:

```json
[
  { "setter_id": "57803", "question_name": "Coin Step Puzzle",
    "actions": [
      { "type": "replace_in_statement", "find": "\\min(", "replace": "min(" }
    ] }
]
```

See `questions.example.json` for every action type, and `fixes/` for real,
applied batches.

### Action types

| Action | What it does |
|---|---|
| `set_statement` / `set_sample_explanation` / `set_summary` / `set_editorial` / `set_richtext` | Replace a rich-text (CKEditor) field wholesale (`set_richtext` takes `field`). |
| `replace_in_statement` / `replace_in_richtext` | Find/replace inside a rich-text field (dry-run counts matches). |
| `replace_sample_input` / `replace_sample_output` | Find/replace in the sample I/O boxes. |
| `set_question_name` | Rename the question. |
| `set_boilerplate` / `replace_in_boilerplate` | Set or find/replace a language's snippet (`language`, `section`: body/head/tail). |
| `set_testcase_field` | Set `score` / `visibility` / `explanation` on test case #N. |
| `add_testcase` | Upload `input_file` + `output_file` as a new test; set `score` / `visible` / `explanation`. |
| `delete_testcase` | Delete test case #N. |

## Safety model

- **Dry-run by default.** Nothing is written without `--apply`.
- **Name guard.** Each question's live title is compared to `question_name`;
  `--apply` skips a mismatch unless you pass `--force`.
- **Irreversible actions.** Adding and deleting test cases are immediate AJAX
  operations on HackerEarth — they happen the moment `--apply` runs, before the
  Save. Always dry-run first.
- **Visible Chrome only.** HackerEarth returns HTTP 403 to headless browsers, so
  the tool always runs a real, visible window. It uses a dedicated profile
  (`.chrome-profile/`) so your main Chrome stays usable alongside it.

## Repo layout

```
cli.js                      Command dispatcher
src/
  config.js                 URLs, profile dir, timeouts (env-overridable)
  login.js                  One-time sign-in
  parse_audit.js            audit: xlsx -> report + scaffold
  dump_question.js          dump: question content
  fetch_testfiles.js        fetch: test files
  update_questions.js       run: the applier
questions.example.json      Template with every action type
fixes/<date>/               Applied batches (instruction files + generated assets)
data/<id>/                  Dumps & downloads (git-ignored, transient)
```
