import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { YouTube, isLimitError } from '../src/youtube.js';

test('upload streams the file in a resumable session', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yts-')), 'v.mp4');
  fs.writeFileSync(file, Buffer.alloc(2048, 1));
  const log = [];
  const fetch = async (url, init = {}) => {
    log.push({ url: String(url), method: init.method });
    if (String(url).includes('oauth')) return Response.json({ access_token: 't' });
    if (String(url).includes('uploadType=resumable')) {
      assert.equal(init.headers['x-upload-content-length'], '2048');
      return new Response('{}', { status: 200, headers: { location: 'https://upload.example/session' } });
    }
    let n = 0; for await (const c of init.body) n += c.length;
    assert.equal(n, 2048);
    return Response.json({ id: 'abc', status: { privacyStatus: 'private', publishAt: 'x' } });
  };
  const yt = new YouTube({ clientId: 'i', clientSecret: 's', refreshToken: 'r', fetch });
  const res = await yt.upload({ file, snippet: { title: 't' }, status: { privacyStatus: 'private' } });
  assert.equal(res.id, 'abc');
  assert.equal(log.filter((l) => l.url.includes('oauth')).length, 1);
});

test('limit errors are recognised and carry the YouTube reason', async () => {
  const fetch = async (url) => String(url).includes('oauth')
    ? Response.json({ access_token: 't' })
    : Response.json({ error: { message: 'too many', errors: [{ reason: 'uploadLimitExceeded' }] } }, { status: 400 });
  const yt = new YouTube({ clientId: 'i', clientSecret: 's', refreshToken: 'r', fetch });
  const f = path.join(os.tmpdir(), 'yts-x.mp4'); fs.writeFileSync(f, 'x');
  await assert.rejects(yt.upload({ file: f, snippet: {}, status: {} }), (e) => isLimitError(e) && e.reason === 'uploadLimitExceeded');
});

test('an expired refresh token explains the 7 day Testing-mode rule', async () => {
  const fetch = async () => Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, { status: 400 });
  const yt = new YouTube({ clientId: 'i', clientSecret: 's', refreshToken: 'r', fetch });
  await assert.rejects(yt.token(), /7 days/);
});
