// Central configuration for the HackerEarth setter auto-update harness.
// Edit values here, or override with environment variables.

const path = require('path');

module.exports = {
  // ---- URL building -------------------------------------------------------
  // The setter form URL looks like:
  //   https://app.hackerearth.com/setter/problemform/<WORKSPACE>/<TEMPLATE>/<SETTER_ID>/
  // Only the SETTER_ID changes between questions; workspace + template stay
  // constant for a batch. Override per-batch here if a different workspace is
  // used.
  workspace: process.env.HE_WORKSPACE || 'saikiran',
  template: process.env.HE_TEMPLATE || 'algorithm-template',
  baseOrigin: process.env.HE_ORIGIN || 'https://app.hackerearth.com',

  buildUrl(setterId) {
    return `${this.baseOrigin}/setter/problemform/${this.workspace}/${this.template}/${setterId}/`;
  },

  // ---- Browser session ----------------------------------------------------
  // We reuse a logged-in Chrome session via a *persistent* profile directory.
  //
  // DEFAULT (recommended): a dedicated profile folder inside this project.
  //   Run `npm run login` once, sign in to HackerEarth in the window that
  //   opens, then close it. The session persists and every later run reuses it.
  //   This avoids the "profile is locked" error you'd hit by pointing at the
  //   profile your everyday Chrome has open.
  //
  // ALTERNATIVE: point at your real Chrome profile to reuse an existing login.
  //   Set HE_USER_DATA_DIR to e.g. /home/<you>/.config/google-chrome and
  //   HE_PROFILE_DIRECTORY to e.g. "Default". You MUST fully quit Chrome first,
  //   otherwise Playwright cannot open the locked profile.
  userDataDir: process.env.HE_USER_DATA_DIR || path.join(__dirname, '..', '.chrome-profile'),
  profileDirectory: process.env.HE_PROFILE_DIRECTORY || null, // e.g. "Default"

  // Use the real Chrome build (not bundled Chromium) so your login/extensions
  // environment matches. Set HE_CHANNEL="" to use Playwright's Chromium.
  channel: process.env.HE_CHANNEL === '' ? undefined : (process.env.HE_CHANNEL || 'chrome'),

  headless: process.env.HE_HEADLESS === '1',

  // ---- Timing -------------------------------------------------------------
  navTimeoutMs: 60000,
  actionTimeoutMs: 20000,
  // Pause (ms) after each question when running --apply, so you can watch /
  // intervene. Set 0 for unattended runs.
  pauseBetweenQuestionsMs: Number(process.env.HE_PAUSE_MS || 1500),
};
