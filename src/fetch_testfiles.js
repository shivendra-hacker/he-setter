#!/usr/bin/env node
// Read-only: downloads a question's test input/output files (and sample I/O)
// to data/<setter_id>/current/ so fixes can be authored against real data.
//   node src/fetch_testfiles.js <setter_id>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const config = require('./config');

const setterId = process.argv[2];
if (!setterId) { console.error('Usage: node src/fetch_testfiles.js <setter_id>'); process.exit(1); }

(async () => {
  const opts = { headless: config.headless };
  if (config.channel) opts.channel = config.channel;
  if (config.profileDirectory) opts.args = [`--profile-directory=${config.profileDirectory}`];
  const ctx = await chromium.launchPersistentContext(config.userDataDir, opts);
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto(config.buildUrl(setterId), { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
  await page.waitForSelector('#id_title', { timeout: config.actionTimeoutMs });

  // Collect links whose text looks like a test file, with their (signed) hrefs.
  const links = await page.evaluate(() =>
    [...document.querySelectorAll('a')]
      .filter((a) => /^(input|output)\d+\.txt$|sample/i.test(a.textContent.trim()))
      .map((a) => ({ name: a.textContent.trim(), href: a.href }))
  );

  const outDir = path.join(__dirname, '..', 'data', String(setterId), 'current');
  fs.mkdirSync(outDir, { recursive: true });
  let n = 0;
  for (const l of links) {
    if (!/^https?:/.test(l.href)) continue;
    try {
      const res = await page.request.get(l.href);
      const body = await res.body();
      const safeName = l.name.replace(/[^\w.\-]/g, '_');
      fs.writeFileSync(path.join(outDir, safeName), body);
      n++;
    } catch (e) { console.error('skip', l.name, e.message); }
  }
  console.log(`Downloaded ${n} file(s) to ${outDir}`);
  await ctx.close();
  process.exit(0);
})().catch((e) => { console.error('FATAL:', e.message); process.exit(1); });
