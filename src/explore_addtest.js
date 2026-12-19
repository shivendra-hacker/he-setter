#!/usr/bin/env node
// SAFE EXPLORATION (does NOT save): uploads one input/output to the test-case
// area and reports how the DOM changes, so the add_testcase handler can be
// made correct. Nothing persists because Save is never clicked.
//   node src/explore_addtest.js <setter_id> <input_file> <output_file>
const { chromium } = require('playwright');
const config = require('./config');

const [setterId, inFile, outFile] = process.argv.slice(2);
if (!setterId || !inFile || !outFile) {
  console.error('Usage: node src/explore_addtest.js <setter_id> <input_file> <output_file>');
  process.exit(1);
}

(async () => {
  const opts = { headless: config.headless };
  if (config.channel) opts.channel = config.channel;
  if (config.profileDirectory) opts.args = [`--profile-directory=${config.profileDirectory}`];
  const ctx = await chromium.launchPersistentContext(config.userDataDir, opts);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(config.buildUrl(setterId), { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
  await page.waitForSelector('#id_title', { timeout: config.actionTimeoutMs });

  const idsBefore = await page.evaluate(() =>
    [...document.querySelectorAll('a.delete-item-ajax')].map((a) => (a.getAttribute('target') || '').replace('testcase', '')));
  console.log('testcase ids BEFORE:', idsBefore.length, idsBefore.slice(-3));

  // Upload input then output
  await page.setInputFiles('#input-file', inFile).catch((e) => console.log('input set err', e.message));
  await page.waitForTimeout(1500);
  await page.setInputFiles('#output-file', outFile).catch((e) => console.log('output set err', e.message));
  await page.waitForTimeout(2500);

  const after = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('a.delete-item-ajax')].map((a) => (a.getAttribute('target') || '').replace('testcase', ''));
    // Any pending/new rows that aren't delete-able yet?
    const rows = [...document.querySelectorAll('tr')].map((tr) => tr.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
    // score inputs present
    const scoreNames = [...document.querySelectorAll('input[name^="score"]')].map((i) => i.name);
    // any new file-name labels shown near the add area
    return { ids, lastRows: rows.slice(-4), scoreNames: scoreNames.slice(-4) };
  });
  console.log('testcase ids AFTER:', after.ids.length, after.ids.slice(-3));
  console.log('new id(s):', after.ids.filter((x) => !idsBefore.includes(x)));
  console.log('last score input names:', after.scoreNames);
  console.log('last table rows:');
  after.lastRows.forEach((r) => console.log('   |', r.slice(0, 120)));

  console.log('\n(NOT saving — closing without persisting)');
  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
