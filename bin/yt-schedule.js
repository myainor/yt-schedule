#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  authorize, loadYouTube, loadSchedule, checkFiles, run, checkStatus, loadState, stateFileFor, credentialsPath,
} from '../src/index.js';

const HELP = `yt-schedule: upload videos to YouTube as scheduled releases

Usage
  yt-schedule auth <client_secret.json>        sign in once (opens your browser)
  yt-schedule whoami                           show which channel you are signed in to
  yt-schedule validate <schedule.json>         check the schedule and the files, upload nothing
  yt-schedule upload <schedule.json> [options] upload what is not on YouTube yet
  yt-schedule status <schedule.json>           confirm YouTube still has each video scheduled

Upload options
  --limit <n>    upload at most n videos this run
  --dry-run      show what would be uploaded

Credentials can also come from YT_SCHEDULE_CLIENT_ID, YT_SCHEDULE_CLIENT_SECRET and
YT_SCHEDULE_REFRESH_TOKEN (for servers and CI). Saved credentials live at ${credentialsPath()}.
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { limit: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
});
const [cmd, arg] = positionals;

function need(what) { if (!arg) { console.error(`Missing ${what}.\n\n${HELP}`); process.exit(2); } }

try {
  if (!cmd || values.help || cmd === 'help') { console.log(HELP); }
  else if (cmd === 'auth') {
    need('the path to your client_secret.json');
    const file = await authorize({ clientFile: arg });
    console.log(`Saved credentials to ${file}`);
    const ch = await loadYouTube({ file }).channel();
    console.log(`Signed in to "${ch.title}" (${ch.videoCount} videos).`);
  }
  else if (cmd === 'whoami') {
    const ch = await loadYouTube().channel();
    console.log(`${ch.title} (${ch.id}), ${ch.videoCount} videos`);
  }
  else if (cmd === 'validate') {
    need('the path to a schedule file');
    const s = loadSchedule(arg);
    const problems = checkFiles(s);
    if (problems.length) { problems.forEach((p) => console.error(`  ${p}`)); process.exit(1); }
    const times = s.videos.map((v) => v.publishAt).sort();
    console.log(`OK: ${s.videos.length} videos, publishing ${times[0]} to ${times.at(-1)}.`);
  }
  else if (cmd === 'upload') {
    need('the path to a schedule file');
    const s = loadSchedule(arg);
    const problems = checkFiles(s);
    if (problems.length) { problems.forEach((p) => console.error(`  ${p}`)); process.exit(1); }
    const stateFile = stateFileFor(arg);
    const limit = values.limit ? Number(values.limit) : Infinity;
    if (!(limit > 0)) { console.error('--limit must be a number above 0.'); process.exit(2); }
    const r = await run({ yt: loadYouTube(), schedule: s, state: loadState(stateFile), stateFile, limit, dryRun: values['dry-run'], log: console.log });
    console.log(`${r.dryRun ? 'Would upload' : 'Uploaded'} ${r.dryRun ? Math.min(limit, r.remaining) : r.uploaded.length}, ${r.remaining} still to go.`);
    if (r.stoppedBy === 'error') process.exit(1);
  }
  else if (cmd === 'status') {
    need('the path to a schedule file');
    const s = loadSchedule(arg);
    const rows = await checkStatus({ yt: loadYouTube(), schedule: s, state: loadState(stateFileFor(arg)) });
    for (const r of rows) console.log(`${r.health === 'ok' ? 'ok     ' : 'PROBLEM'} ${r.key.padEnd(32)} ${r.id}  ${r.note}`);
    if (!rows.length) console.log('Nothing uploaded yet.');
    if (rows.some((r) => r.health !== 'ok')) process.exit(1);
  }
  else { console.error(`Unknown command "${cmd}".\n\n${HELP}`); process.exit(2); }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
