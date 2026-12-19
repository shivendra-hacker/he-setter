# Deploying the he-setter UI on an internal server

This runs the console on a shared Linux server so the whole team can reach it at
`http://<server>:4178`, instead of each person running it locally.

> **Keep it internal.** The server drives a logged-in HackerEarth session and shows
> internal question content, so expose it only on a trusted internal network / VPN,
> and set a shared token (`HE_UI_TOKEN`). Never put it on the public internet.

## Why a plain web host won't do

The UI is a front-end for a backend that runs Node **and drives a real Chrome**
(HackerEarth returns HTTP 403 to headless browsers). So it needs a machine with
Node + Chrome + a one-time HackerEarth login — not static hosting (GitHub Pages,
S3) and not a serverless platform.

## Prerequisites (Ubuntu/Debian server)

```bash
# Node 18+ and tools
sudo apt update && sudo apt install -y nodejs npm git xvfb

# Google Chrome (the runner uses channel "chrome")
wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb
sudo apt install -y ./google-chrome-stable_current_amd64.deb
```

`xvfb` provides a virtual display so the **headful** Chrome can run on a server
with no monitor.

## Install the app

```bash
sudo mkdir -p /opt/he-setter && sudo chown "$USER" /opt/he-setter
git clone https://github.com/shivendra-hacker/he-setter.git /opt/he-setter
cd /opt/he-setter
npm install
# Playwright's system libraries (if Chrome complains about missing libs):
npx playwright install-deps chromium
```

## One-time HackerEarth login (the tricky part)

The server must have a logged-in session in its `.chrome-profile/`. SSO login needs
a browser you can click through once. Two options:

**A. Copy an already-authenticated profile (simplest).**
On a machine with a screen (e.g. your laptop) run `node cli.js login` and complete
the SSO. Then copy the resulting profile to the server:

```bash
# from your laptop, in the project dir:
tar czf chrome-profile.tgz .chrome-profile
scp chrome-profile.tgz user@server:/opt/he-setter/
# on the server:
cd /opt/he-setter && tar xzf chrome-profile.tgz && rm chrome-profile.tgz
```

**B. Log in on the server over a virtual display + VNC.**
Run `xvfb-run node cli.js login` on the server and attach with a VNC viewer to
complete the SSO once.

> The SSO session expires periodically. When runs start failing with a login page,
> refresh the profile (repeat A, or re-run login).

## Run it as a service

```bash
# create a service account that owns the app
sudo useradd -r -s /usr/sbin/nologin hesetter 2>/dev/null || true
sudo chown -R hesetter /opt/he-setter

# edit deploy/he-setter-ui.service: set a real HE_UI_TOKEN, then:
sudo cp deploy/he-setter-ui.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now he-setter-ui
sudo systemctl status he-setter-ui       # should be "active (running)"
journalctl -u he-setter-ui -f            # live logs
```

The team opens **`http://<server-ip>:4178/?token=<your-token>`**.

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `HE_UI_HOST` | `127.0.0.1` | Bind address. Use `0.0.0.0` to reach it over the network. |
| `HE_UI_PORT` | `4178` | Port. |
| `HE_UI_TOKEN` | *(none)* | If set, `/api/*` requires it; team opens `…/?token=…`. |
| `HE_HEADLESS` | `0` | Keep `0` — headless is blocked by HackerEarth. |
| `HE_BATCH_FILE` | *(auto)* | Pin which instruction file RUN executes. |

## Updating

```bash
cd /opt/he-setter && git pull && npm install
sudo systemctl restart he-setter-ui
```

## Hardening (recommended)

- Set a long random `HE_UI_TOKEN`.
- Keep the port reachable only from the internal network/VPN (firewall / security group).
- Optionally front it with nginx for TLS + its own auth:
  `proxy_pass http://127.0.0.1:4178;` (then bind the app back to `127.0.0.1`).
