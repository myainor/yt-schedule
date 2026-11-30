# yt-schedule

Upload a folder of videos to YouTube as **scheduled releases**: each video is uploaded as private with a publish time, and YouTube makes it public at that moment.

- **Zero dependencies.** Node 20 or newer, nothing to install but this repo.
- **Safe to re-run.** Videos already on the channel are detected (state file, then title match) and skipped.
- **Stops cleanly at YouTube's daily limits** and tells you what is left, so a daily cron can finish a big batch over a few days.
- **Checks its own work.** `status` asks YouTube whether each video is really scheduled.
- Usable as a **CLI** or as a **library** with an `onUploaded` hook (to record IDs in your own database, post to Slack, and so on).

It was written to schedule 44 help-centre videos for [Freelysta](https://freelysta.com), one article a day.

## Quick start

```bash
npm install -g github:myainor/yt-schedule     # or clone the repo and run: node bin/yt-schedule.js ...

yt-schedule auth client_secret.json      # once, opens your browser
yt-schedule validate schedule.json       # check the file and the videos
yt-schedule upload schedule.json --dry-run
yt-schedule upload schedule.json         # upload what is not on YouTube yet
yt-schedule status schedule.json         # is everything still scheduled?
```

### 1. Get Google credentials (about 5 minutes)

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen and add your own Google account as a **test user**.
3. Create credentials, **OAuth client ID**, application type **Desktop app**. Download the JSON.
4. Run `yt-schedule auth <that file>`. Pick the Google account that owns the channel.

The client file and the token never leave your machine. Credentials are saved to `~/.config/yt-schedule/credentials.json` (mode 600). Keep `client_secret*.json` out of git (this repo's `.gitignore` already does).

### 2. Write a schedule

```json
{
  "defaults": { "language": "en", "categoryId": "22", "madeForKids": false },
  "schedule": { "start": "2026-12-04T18:30:00+05:30", "everyHours": 24 },
  "videos": [
    { "id": "getting-started", "file": "videos/getting-started.mp4", "title": "Getting started", "description": "A two minute tour." },
    { "id": "invoices", "file": "videos/invoices.mp4", "title": "Send your first invoice", "publishAt": "2026-12-10T09:00:00Z" }
  ]
}
```

- Give each video a `publishAt`, or add a `schedule` block and videos without one are spaced out for you, in file order.
- Times **must include a UTC offset** (`+05:30` or `Z`). A bare `2026-12-04T18:30:00` is rejected so a time is never read in the wrong zone.
- Per video you can also set `tags`, `thumbnail`, `playlistId`, `language`, `categoryId`, `madeForKids`, `embeddable`, `publicStats`. Anything in `defaults` applies to every video.
- File paths are relative to the schedule file.

See [`examples/schedule.example.json`](examples/schedule.example.json).

## Things YouTube does that you should know about

These are real limits, not bugs in this tool.

- **Quota.** The API gives 10,000 units a day by default and one upload costs 1,600, so roughly 6 uploads a day from quota alone.
- **Daily upload cap.** Separately from quota, a channel has an upload cap per day. When it is hit the API answers `uploadLimitExceeded`. `yt-schedule` stops and reports how many remain. Run it again the next day, or put it in a cron.
- **Consent screen in "Testing" expires tokens after 7 days.** If you see `invalid_grant`, run `yt-schedule auth` again, or publish the consent screen.
- **Unaudited API projects.** YouTube may force videos uploaded by API projects that have not passed its audit to stay private. That would defeat scheduling. After your first upload, run `yt-schedule status` and check that videos show `scheduled for ...`, and confirm the first one really goes public at its time. Apply for the [API compliance audit](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits) if it does not.
- **Publish times must be in the future.** Slots that have already passed are reported as skipped and never uploaded.

## Use it as a library

```js
import { loadYouTube, loadSchedule, loadState, stateFileFor, run } from 'yt-schedule';

const file = 'schedule.json';
const result = await run({
  yt: loadYouTube(),
  schedule: loadSchedule(file),
  state: loadState(stateFileFor(file)),
  stateFile: stateFileFor(file),
  limit: 12,
  log: console.log,
  onUploaded: async (video, { id }) => { await db.videos.insert({ key: video.key, youtubeId: id }); },
});
// { uploaded, adopted, skipped, remaining, stoppedBy: null | 'uploadLimitExceeded' | 'quotaExceeded' | 'error' }
```

For servers and CI, set `YT_SCHEDULE_CLIENT_ID`, `YT_SCHEDULE_CLIENT_SECRET` and `YT_SCHEDULE_REFRESH_TOKEN` instead of using the credentials file.

## Daily cron

```cron
0 14 * * *  cd /srv/videos && yt-schedule upload schedule.json --limit 10 >> upload.log 2>&1
```

The command exits 0 when it stops at YouTube's daily limit (that is expected) and 1 on a real error.

## Development

```bash
npm test      # node's built-in test runner, no network
```

Contributions are welcome. Please keep the package dependency-free.

## Licence

Apache-2.0. Not affiliated with YouTube or Google.
