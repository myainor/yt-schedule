import test from 'node:test';
import assert from 'node:assert/strict';
import { run, checkStatus } from '../src/run.js';
import { YouTubeError } from '../src/youtube.js';
import { parseSchedule } from '../src/schedule.js';

const NOW = Date.parse('2026-12-01T00:00:00Z');
const sched = () => parseSchedule({
  schedule: { start: '2026-12-04T13:00:00Z', everyHours: 24 },
  videos: ['a', 'b', 'c', 'd'].map((k) => ({ file: `${k}.mp4`, title: `Video ${k}` })),
});

function fakeYt({ onChannel = {}, failAt = null, reason = 'uploadLimitExceeded' } = {}) {
  const calls = [];
  return {
    calls,
    uploadedTitles: async () => new Map(Object.entries(onChannel)),
    upload: async ({ snippet, status }) => {
      if (failAt && snippet.title === failAt) throw new YouTubeError('limit', { reason });
      calls.push(snippet.title);
      return { id: `id-${snippet.title}`, status: { privacyStatus: status.privacyStatus, publishAt: status.publishAt } };
    },
    setThumbnail: async () => {}, addToPlaylist: async () => {},
    videoStatus: async (ids) => new Map(ids.map((id) => [id, { privacyStatus: 'private', publishAt: '2026-12-04T13:00:00Z', uploadStatus: 'uploaded' }])),
  };
}

test('uploads in publish order and records each in state', async () => {
  const yt = fakeYt(); const state = { uploaded: {} };
  const r = await run({ yt, schedule: sched(), state, now: NOW });
  assert.deepEqual(yt.calls, ['Video a', 'Video b', 'Video c', 'Video d']);
  assert.equal(r.remaining, 0);
  assert.equal(Object.keys(state.uploaded).length, 4);
});

test('re-running uploads nothing new', async () => {
  const state = { uploaded: {} };
  await run({ yt: fakeYt(), schedule: sched(), state, now: NOW });
  const yt2 = fakeYt();
  const r = await run({ yt: yt2, schedule: sched(), state, now: NOW });
  assert.equal(yt2.calls.length, 0);
  assert.equal(r.uploaded.length, 0);
});

test('titles already on the channel are adopted, not uploaded again', async () => {
  const yt = fakeYt({ onChannel: { 'Video b': 'yt-b' } }); const state = { uploaded: {} };
  const r = await run({ yt, schedule: sched(), state, now: NOW });
  assert.deepEqual(r.adopted, [{ key: 'b', id: 'yt-b' }]);
  assert.ok(!yt.calls.includes('Video b'));
});

test('stops cleanly at the daily limit and reports what is left', async () => {
  const yt = fakeYt({ failAt: 'Video c' }); const state = { uploaded: {} };
  const r = await run({ yt, schedule: sched(), state, now: NOW });
  assert.equal(r.stoppedBy, 'uploadLimitExceeded');
  assert.equal(r.uploaded.length, 2);
  assert.equal(r.remaining, 2);
  assert.equal(r.error, undefined);
});

test('another error stops the run and is reported', async () => {
  const yt = fakeYt({ failAt: 'Video b', reason: 'forbidden' });
  const r = await run({ yt, schedule: sched(), state: { uploaded: {} }, now: NOW });
  assert.equal(r.stoppedBy, 'error');
  assert.equal(r.error, 'limit');
});

test('past publish times are skipped; --limit and dry-run are honoured', async () => {
  const late = Date.parse('2026-12-05T20:00:00Z'); // a and b are already past
  const yt = fakeYt();
  const r = await run({ yt, schedule: sched(), state: { uploaded: {} }, now: late, limit: 1 });
  assert.deepEqual(r.skipped.map((s) => s.key), ['a', 'b']);
  assert.deepEqual(yt.calls, ['Video c']);
  const dry = await run({ yt: fakeYt(), schedule: sched(), state: { uploaded: {} }, now: NOW, dryRun: true });
  assert.equal(dry.uploaded.length, 0);
  assert.equal(dry.remaining, 4);
});

test('onUploaded is called for each upload', async () => {
  const seen = [];
  await run({ yt: fakeYt(), schedule: sched(), state: { uploaded: {} }, now: NOW, limit: 2, onUploaded: (v, res) => seen.push([v.key, res.id]) });
  assert.deepEqual(seen, [['a', 'id-Video a'], ['b', 'id-Video b']]);
});

test('status finds videos by title when the state file is missing', async () => {
  const yt = fakeYt({ onChannel: { 'Video a': 'yt-a' } });
  const rows = await checkStatus({ yt, schedule: sched(), state: { uploaded: {} } });
  assert.deepEqual(rows.map((r) => r.id), ['yt-a']);
});

test('status flags videos that are private with no publish time', async () => {
  const yt = fakeYt(); const state = { uploaded: { a: { id: '1' }, b: { id: '2' } } };
  yt.videoStatus = async () => new Map([['1', { privacyStatus: 'private', publishAt: '2026-12-04T13:00:00Z' }], ['2', { privacyStatus: 'private' }]]);
  const rows = await checkStatus({ yt, schedule: sched(), state });
  assert.deepEqual(rows.map((r) => r.health), ['ok', 'problem']);
});
