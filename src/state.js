// Remembers what has been uploaded, in a small JSON file next to the schedule.
// Losing it is harmless: titles already on the channel are detected and skipped.

import fs from 'node:fs';
import path from 'node:path';

export function stateFileFor(scheduleFile) {
  const p = path.resolve(scheduleFile);
  return path.join(path.dirname(p), `.${path.basename(p, path.extname(p))}.state.json`);
}

export function loadState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { uploaded: s.uploaded || {} };
  } catch {
    return { uploaded: {} };
  }
}

export function saveState(file, state) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
  fs.renameSync(tmp, file);
}
