import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSchedule, toRequest } from '../src/schedule.js';

const v = (o = {}) => ({ file: 'a.mp4', title: 'A', ...o });

test('slots space out videos without a publishAt, in order', () => {
  const s = parseSchedule({ schedule: { start: '2026-12-04T18:30:00+05:30', everyHours: 24 }, videos: [v({ file: 'a.mp4' }), v({ file: 'b.mp4', title: 'B' }), v({ file: 'c.mp4', title: 'C', publishAt: '2026-12-20T00:00:00Z' })] }, { baseDir: '/x' });
  assert.deepEqual(s.videos.map((x) => x.publishAt), ['2026-12-04T13:00:00.000Z', '2026-12-05T13:00:00.000Z', '2026-12-20T00:00:00.000Z']);
  assert.equal(s.videos[0].file, '/x/a.mp4');
});

test('a date-time without a UTC offset is rejected', () => {
  assert.throws(() => parseSchedule({ videos: [v({ publishAt: '2026-12-04T18:30:00' })] }), /UTC offset/);
});

test('a video with no time and no schedule block is rejected', () => {
  assert.throws(() => parseSchedule({ videos: [v()] }), /publishAt/);
});

test('titles are validated like YouTube does', () => {
  const t = (title) => () => parseSchedule({ videos: [v({ title, publishAt: '2026-12-04T00:00:00Z' })] });
  assert.throws(t('x'.repeat(101)), /100/);
  assert.throws(t('a <b> c'), /cannot contain/);
  assert.throws(t('  '), /required/);
});

test('duplicate ids are rejected', () => {
  assert.throws(() => parseSchedule({ schedule: { start: '2026-12-04T00:00:00Z', everyHours: 1 }, videos: [v(), v({ title: 'B' })] }), /used twice/);
});

test('request is private with a publish time and per-video values override defaults', () => {
  const s = parseSchedule({ defaults: { language: 'hi', tags: ['a'] }, videos: [v({ publishAt: '2026-12-04T00:00:00Z', language: 'en' })] });
  const r = toRequest(s.videos[0]);
  assert.equal(r.status.privacyStatus, 'private');
  assert.equal(r.status.publishAt, '2026-12-04T00:00:00.000Z');
  assert.equal(r.snippet.defaultLanguage, 'en');
  assert.deepEqual(r.snippet.tags, ['a']);
  assert.equal(r.status.selfDeclaredMadeForKids, false);
});
