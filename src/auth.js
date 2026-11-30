// One-time Google authorisation (installed-app flow: loopback redirect + PKCE), and credential loading.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { YouTube } from './youtube.js';

export const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',   // upload and schedule
  'https://www.googleapis.com/auth/youtube.readonly', // list the channel, check video status
];

export function credentialsPath() {
  return process.env.YT_SCHEDULE_CREDENTIALS || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'yt-schedule', 'credentials.json');
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url.replace(/&/g, '^&')]]
    : ['xdg-open', [url]];
  execFile(cmd, args, () => {});
}

/** Run the consent flow and save a refresh token. The secret and token are never printed. */
export async function authorize({ clientFile, file = credentialsPath(), log = console.log, open = openBrowser, timeoutMs = 5 * 60_000 }) {
  const raw = JSON.parse(fs.readFileSync(clientFile, 'utf8'));
  const c = raw.installed || raw.web;
  if (!c) throw new Error('That is not a Google OAuth client file. Create an OAuth client of type "Desktop app" and download its JSON.');

  const state = crypto.randomBytes(16).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

  const server = http.createServer();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const redirect = `http://127.0.0.1:${server.address().port}`;
  const url = `${c.auth_uri}?${new URLSearchParams({
    client_id: c.client_id, redirect_uri: redirect, response_type: 'code', scope: SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256',
  })}`;
  log(`Opening Google's consent page. If nothing opens, visit:\n${url}\n`);
  log('Keep this command running until you have clicked Allow.');
  open(url);

  let code;
  try {
    code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for consent.')), timeoutMs);
      server.on('request', (req, res) => {
        const u = new URL(req.url, redirect);
        if (u.pathname !== '/') { res.writeHead(404).end(); return; }
        const err = u.searchParams.get('error');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<p style="font:16px system-ui;padding:2rem">${err ? 'Authorisation failed.' : 'Done. You can close this tab.'}</p>`);
        clearTimeout(timer);
        if (err) reject(new Error(`Google returned: ${err}`));
        else if (u.searchParams.get('state') !== state) reject(new Error('State mismatch.'));
        else resolve(u.searchParams.get('code'));
      });
    });
  } finally {
    server.close();
  }

  const res = await fetch(c.token_uri, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: c.client_id, client_secret: c.client_secret, redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier }),
  });
  const tok = await res.json();
  if (!res.ok || !tok.refresh_token) throw new Error(`Token exchange failed: ${tok.error_description || tok.error || 'no refresh token returned'}`);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    client_id: c.client_id, client_secret: c.client_secret, token_uri: c.token_uri, refresh_token: tok.refresh_token, scope: tok.scope, obtained_at: new Date().toISOString(),
  }, null, 2), { mode: 0o600 });
  return file;
}

/** Environment variables win (handy for servers and CI); otherwise the saved credentials file. */
export function loadYouTube({ file = credentialsPath(), env = process.env } = {}) {
  if (env.YT_SCHEDULE_CLIENT_ID && env.YT_SCHEDULE_CLIENT_SECRET && env.YT_SCHEDULE_REFRESH_TOKEN) {
    return new YouTube({ clientId: env.YT_SCHEDULE_CLIENT_ID, clientSecret: env.YT_SCHEDULE_CLIENT_SECRET, refreshToken: env.YT_SCHEDULE_REFRESH_TOKEN });
  }
  if (!fs.existsSync(file)) throw new Error('Not signed in. Run `yt-schedule auth <client_secret.json>` first.');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  return new YouTube({ clientId: c.client_id, clientSecret: c.client_secret, refreshToken: c.refresh_token, tokenUri: c.token_uri });
}
