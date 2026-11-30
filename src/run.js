// The upload loop. Idempotent: anything already uploaded (per the state file, or by title on the
// channel) is skipped, and the loop stops at the first YouTube daily limit instead of failing.

import { isLimitError } from './youtube.js';
import { toRequest } from './schedule.js';
import { saveState } from './state.js';

const MIN_LEAD_MS = 5 * 60_000; // YouTube needs the publish time to be in the future

/**
 * @param {object} o
 * @param {import('./youtube.js').YouTube} o.yt
 * @param {{videos: object[]}} o.schedule from parseSchedule
 * @param {{uploaded: Record<string, {id: string}>}} o.state
 * @param {string} [o.stateFile] saved after every upload when set
 * @param {number} [o.limit] upload at most this many videos
 * @param {boolean} [o.dryRun]
 * @param {number} [o.now]
 * @param {(video: object, result: {id: string, status: object}) => Promise<void>|void} [o.onUploaded]
 *   called after each upload, e.g. to record the id in your own database
 * @param {(line: string) => void} [o.log]
 */
export async function run({ yt, schedule, state, stateFile, limit = Infinity, dryRun = false, now = Date.now(), onUploaded, log = () => {} }) {
  const onChannel = await yt.uploadedTitles();
  const adopted = [];
  const pending = [];
  for (const v of schedule.videos) {
    if (state.uploaded[v.key]) continue;
    const existing = onChannel.get(v.title);
    if (existing) {
      state.uploaded[v.key] = { id: existing, adopted: true, publishAt: v.publishAt };
      adopted.push({ key: v.key, id: existing });
      continue;
    }
    pending.push(v);
  }
  if (adopted.length && stateFile && !dryRun) saveState(stateFile, state);
  pending.sort((a, b) => Date.parse(a.publishAt) - Date.parse(b.publishAt));

  const skipped = [];
  const queue = [];
  for (const v of pending) {
    if (Date.parse(v.publishAt) < now + MIN_LEAD_MS) skipped.push({ key: v.key, reason: 'its publish time has passed' });
    else queue.push(v);
  }

  const total = schedule.videos.length;
  log(`${total} in the schedule, ${total - pending.length} already on YouTube, ${queue.length} to upload${skipped.length ? `, ${skipped.length} skipped (past)` : ''}.`);
  const batch = queue.slice(0, limit);
  if (dryRun) {
    for (const v of batch) log(`  would upload ${v.key}  →  ${v.publishAt}`);
    return { uploaded: [], adopted, skipped, remaining: queue.length, stoppedBy: null, dryRun: true };
  }

  const uploaded = [];
  let stoppedBy = null;
  let error = null;
  for (const v of batch) {
    try {
      log(`uploading ${v.key} …`);
      const res = await yt.upload({ file: v.file, ...toRequest(v) });
      const scheduled = res.status?.privacyStatus === 'private' && !!res.status?.publishAt;
      state.uploaded[v.key] = { id: res.id, publishAt: v.publishAt, uploadedAt: new Date().toISOString() };
      if (stateFile) saveState(stateFile, state);
      uploaded.push({ key: v.key, id: res.id, scheduled });
      log(`  done: https://youtu.be/${res.id}  (${res.status?.privacyStatus}, ${scheduled ? `publishes ${res.status.publishAt}` : 'NOT scheduled, check it in YouTube Studio'})`);

      if (v.thumbnail) await yt.setThumbnail(res.id, v.thumbnail).catch((e) => log(`  thumbnail skipped: ${e.message}`));
      if (v.playlistId) await yt.addToPlaylist(res.id, v.playlistId).catch((e) => log(`  playlist skipped: ${e.message}`));
      if (onUploaded) await onUploaded(v, res);
    } catch (e) {
      error = e;
      stoppedBy = isLimitError(e) ? e.reason : 'error';
      log(isLimitError(e)
        ? `YouTube's daily limit is reached (${e.reason}). Run again after it resets.`
        : `Failed on ${v.key}: ${e.message}`);
      break;
    }
  }
  return { uploaded, adopted, skipped, remaining: queue.length - uploaded.length, stoppedBy, error: error && stoppedBy === 'error' ? error.message : undefined };
}

/** Compare what YouTube holds with what was asked for. */
export async function checkStatus({ yt, schedule, state }) {
  const onChannel = await yt.uploadedTitles();
  const idOf = (v) => state.uploaded[v.key]?.id || onChannel.get(v.title);
  const entries = schedule.videos.filter((v) => idOf(v));
  const status = await yt.videoStatus(entries.map(idOf));
  return entries.map((v) => {
    const id = idOf(v);
    const s = status.get(id);
    let health = 'ok';
    let note = '';
    if (!s) { health = 'missing'; note = 'not found on the channel (deleted?)'; }
    else if (s.uploadStatus === 'rejected' || s.uploadStatus === 'failed') { health = 'problem'; note = `${s.uploadStatus}: ${s.rejectionReason || s.failureReason || ''}`.trim(); }
    else if (s.privacyStatus === 'public') note = 'live';
    else if (s.privacyStatus === 'private' && s.publishAt) note = `scheduled for ${s.publishAt}`;
    else { health = 'problem'; note = `${s.privacyStatus} with no publish time, it will not release by itself`; }
    return { key: v.key, id, health, note, privacy: s?.privacyStatus, publishAt: s?.publishAt };
  });
}
