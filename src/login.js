// One-time login helper (dedicated profile — independent of your main Chrome).
// Opens a Chrome window, you sign in to HackerEarth (full SSO), and it
// AUTO-DETECTS success by watching for the HackerEarth session cookie, then
// saves the session and closes itself. No guessing about when to close.
//
//   npm run login

const { chromium } = require('playwright');
const config = require('./config');

function hasSession(cookies) {
  return cookies.some(
    (c) =>
      /hackerearth\.com$/.test(c.domain || '') &&
      /session/i.test(c.name || '') &&
      c.value &&
      c.value.length > 10
  );
}

(async () => {
  const launchOpts = { headless: false };
  if (config.channel) launchOpts.channel = config.channel;
  if (config.profileDirectory) launchOpts.args = [`--profile-directory=${config.profileDirectory}`];

  console.log('Opening Chrome with profile:', config.userDataDir);
  const context = await chromium.launchPersistentContext(config.userDataDir, launchOpts);
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(`${config.baseOrigin}/login/?next=/setter/dashboard/${config.workspace}/`).catch(() => {});

  console.log('\n=> Sign in to HackerEarth in the window (complete the full Google/SSO flow).');
  console.log('=> You do NOT need to close the window — it saves and closes itself once sign-in is detected.\n');

  const deadline = Date.now() + 10 * 60 * 1000; // up to 10 minutes
  let detected = false;
  while (Date.now() < deadline) {
    // If the user closes the window themselves, stop waiting.
    if (context.pages().length === 0) break;
    const cookies = await context.cookies().catch(() => []);
    if (hasSession(cookies)) { detected = true; break; }
    await new Promise((r) => setTimeout(r, 3000));
  }

  if (detected) {
    console.log('✅ LOGIN DETECTED — HackerEarth session found. Saving...');
    await new Promise((r) => setTimeout(r, 2500)); // let cookies flush to disk
    await context.close();
    console.log('Session saved. You can now run: npm run update -- <file>');
    process.exit(0);
  } else {
    console.log('⚠️  No HackerEarth session detected (timed out or window closed early).');
    await context.close().catch(() => {});
    process.exit(2);
  }
})();
