// Reads and validates a schedule file, and works out the publish time of every video.

import fs from 'node:fs';
import path from 'node:path';

// An explicit UTC offset is required so a time can never be read in the wrong zone.
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

function isoOrThrow(value, where) {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${where}: "${value}" is not a date-time with a UTC offset, e.g. 2026-12-04T18:30:00+05:30 or 2026-12-04T13:00:00Z`);
  }
  return new Date(value).toISOString();
}

/**
 * @param {object} raw parsed schedule JSON
 * @param {{baseDir?: string}} opts relative file paths are resolved against baseDir
 */
export function parseSchedule(raw, { baseDir = process.cwd() } = {}) {
  if (!raw || !Array.isArray(raw.videos) || raw.videos.length === 0) throw new Error('The schedule needs a non-empty "videos" array.');
  const d = raw.defaults || {};
  const slots = raw.schedule;
  let slotStart = null;
  let slotEvery = null;
  if (slots) {
    slotStart = Date.parse(isoOrThrow(slots.start, 'schedule.start'));
    slotEvery = Number(slots.everyHours);
    if (!(slotEvery > 0)) throw new Error('schedule.everyHours must be a number above 0.');
  }

  const seen = new Set();
  let auto = 0;
  const videos = raw.videos.map((v, i) => {
    const where = `videos[${i}]`;
    if (!v.file) throw new Error(`${where}: "file" is required.`);
    const title = String(v.title ?? '').trim();
    if (!title) throw new Error(`${where}: "title" is required.`);
    if (title.length > 100) throw new Error(`${where}: the title is ${title.length} characters, YouTube allows 100.`);
    if (/[<>]/.test(title)) throw new Error(`${where}: YouTube titles cannot contain < or >.`);
    const description = String(v.description ?? d.description ?? '');
    if (Buffer.byteLength(description) > 5000) throw new Error(`${where}: the description is over YouTube's 5000 byte limit.`);

    let publishAt;
    if (v.publishAt) publishAt = isoOrThrow(v.publishAt, `${where}.publishAt`);
    else if (slotStart !== null) publishAt = new Date(slotStart + auto++ * slotEvery * 3_600_000).toISOString();
    else throw new Error(`${where}: set "publishAt", or add a top-level "schedule": { "start": ..., "everyHours": ... } to space videos out for you.`);

    const key = String(v.id ?? path.basename(v.file, path.extname(v.file)));
    if (seen.has(key)) throw new Error(`${where}: the id "${key}" is used twice. Give each video a unique "id".`);
    seen.add(key);

    return {
      key,
      file: path.resolve(baseDir, v.file),
      title,
      description,
      tags: v.tags ?? d.tags ?? [],
      categoryId: String(v.categoryId ?? d.categoryId ?? '22'),
      language: v.language ?? d.language,
      madeForKids: v.madeForKids ?? d.madeForKids ?? false,
      embeddable: v.embeddable ?? d.embeddable ?? true,
      publicStats: v.publicStats ?? d.publicStats ?? true,
      thumbnail: v.thumbnail ? path.resolve(baseDir, v.thumbnail) : undefined,
      playlistId: v.playlistId ?? d.playlistId,
      publishAt,
    };
  });
  return { videos };
}

export function loadSchedule(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`Could not read ${file}: ${e.message}`); }
  return parseSchedule(raw, { baseDir: path.dirname(path.resolve(file)) });
}

/** Problems that need the file system: missing videos and thumbnails. */
export function checkFiles(schedule) {
  const problems = [];
  for (const v of schedule.videos) {
    if (!fs.existsSync(v.file)) problems.push(`${v.key}: video file not found: ${v.file}`);
    if (v.thumbnail && !fs.existsSync(v.thumbnail)) problems.push(`${v.key}: thumbnail not found: ${v.thumbnail}`);
  }
  return problems;
}

/** The body YouTube expects for videos.insert. */
export function toRequest(v) {
  const snippet = { title: v.title, description: v.description, categoryId: v.categoryId };
  if (v.tags.length) snippet.tags = v.tags;
  if (v.language) { snippet.defaultLanguage = v.language; snippet.defaultAudioLanguage = v.language; }
  return {
    snippet,
    status: {
      privacyStatus: 'private', // a scheduled video is private until publishAt
      publishAt: v.publishAt,
      selfDeclaredMadeForKids: v.madeForKids,
      embeddable: v.embeddable,
      publicStatsViewable: v.publicStats,
    },
  };
}
