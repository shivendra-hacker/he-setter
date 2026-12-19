#!/usr/bin/env node
/*
 * Read-only inspector: dumps a question's editable content so fixes can be
 * authored accurately. Writes data/<setter_id>/dump.json and prints a summary.
 * Changes nothing on the page.
 *
 *   node src/dump_question.js <setter_id>
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const config = require('./config');

const setterId = process.argv[2];
if (!setterId) { console.error('Usage: node src/dump_question.js <setter_id>'); process.exit(1); }

const LANG_TOKENS = ['BASH','C','CPP14','CPP17','CLOJURE','CSHARP','D','ERLANG','FSHARP','GO','GO1_26','GROOVY','HASKELL','JAVA8','JAVA14','JAVA17','JAVASCRIPT_NODE','JULIA','KOTLIN','LISP_SBCL','LUA','OBJECTIVEC','OCAML','OCTAVE','PASCAL','PERL','PHP','PYTHON','PYTHON3','PYTHON3_8','R','RACKET','RUBY','RUST','SCALA','SWIFT','TYPESCRIPT','VB'];

(async () => {
  const launchOpts = { headless: config.headless };
  if (config.channel) launchOpts.channel = config.channel;
  if (config.profileDirectory) launchOpts.args = [`--profile-directory=${config.profileDirectory}`];
  const context = await chromium.launchPersistentContext(config.userDataDir, launchOpts);
  const page = context.pages()[0] || (await context.newPage());

  await page.goto(config.buildUrl(setterId), { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
  await page.waitForSelector('#id_title', { timeout: config.actionTimeoutMs });
  await page.waitForFunction(() => typeof CKEDITOR !== 'undefined' && Object.keys(CKEDITOR.instances).length > 0,
    null, { timeout: config.actionTimeoutMs });

  const data = await page.evaluate((LANG_TOKENS) => {
    const ck = {};
    Object.values(CKEDITOR.instances).forEach((i) => {
      const n = i.element && i.element.$ && i.element.$.name; if (n) ck[n] = i.getData();
    });
    // Boilerplates present on the page
    const snippets = {};
    LANG_TOKENS.forEach((L) => {
      const enabled = document.getElementById('id_' + L);
      const body = document.getElementById('id_' + L + '_snippet');
      if (!body) return; // language not on this form
      snippets[L] = {
        enabled: enabled ? enabled.checked : null,
        body: body.value,
        head: (document.getElementById('id_' + L + '_snippet_head') || {}).value || '',
        tail: (document.getElementById('id_' + L + '_snippet_tail') || {}).value || '',
      };
    });
    // Test cases
    const tcs = [...document.querySelectorAll('a.delete-item-ajax')].map((a, idx) => {
      const id = (a.getAttribute('target') || '').replace('testcase', '');
      return {
        position: idx + 1, id,
        score: (document.querySelector('input[name="score' + id + '"]') || {}).value,
        visible: (document.querySelector('input[name="visibility' + id + '"]') || {}).checked,
        explanation: (document.querySelector('input[name="explanation' + id + '"]') || {}).value,
      };
    });
    // Links to solution / reference files (names only, not signed urls)
    const fileLinks = [...document.querySelectorAll('a')]
      .map((a) => a.textContent.trim())
      .filter((t) => /\.(cpp|c|java|py|js|go|kt|cs|txt)$/i.test(t));
    return {
      title: (document.querySelector('#id_title') || {}).value,
      richtext: ck,
      boilerplates: snippets,
      testcases: tcs,
      fileLinks: [...new Set(fileLinks)],
    };
  }, LANG_TOKENS);

  const outDir = path.join(__dirname, '..', 'data', String(setterId));
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'dump.json');
  fs.writeFileSync(outFile, JSON.stringify(data, null, 2));

  console.log(`Title: ${data.title}`);
  console.log(`Rich-text fields: ${Object.keys(data.richtext).join(', ')}`);
  console.log(`Boilerplate languages: ${Object.keys(data.boilerplates).join(', ')}`);
  console.log(`Test cases: ${data.testcases.length}`);
  console.log(`File links seen: ${data.fileLinks.join(', ') || '(none)'}`);
  console.log(`\nFull dump written to: ${outFile}`);

  await context.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
