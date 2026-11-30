// A small YouTube Data API v3 client: just what a scheduled upload needs, no dependencies.
// Auth is a refresh token (see auth.js); access tokens are fetched and cached on demand.

import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3';
const TOKEN_URI = 'https://oauth2.googleapis.com/token';

const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo' };

export class YouTubeError extends Error {
  constructor(message, { status, reason } = {}) {
    super(message);
    this.name = 'YouTubeError';
    this.status = status;
    this.reason = reason;
  }
}

/** YouTube refuses more uploads today. Stop and try again after the limit resets. */
export function isLimitError(err) {
  return ['quotaExceeded', 'uploadLimitExceeded', 'dailyLimitExceeded'].includes(err?.reason);
}

async function errorFrom(res, fallback) {
  const body = await res.json().catch(() => ({}));
  return new YouTubeError(body.error?.message || `${fallback} (HTTP ${res.status})`, {
    status: res.status,
    reason: body.error?.errors?.[0]?.reason,
  });
}

export class YouTube {
  /**
   * @param {{clientId: string, clientSecret: string, refreshToken: string, tokenUri?: string, fetch?: typeof fetch}} opts
   */
  constructor({ clientId, clientSecret, refreshToken, tokenUri = TOKEN_URI, fetch: fetchImpl = globalThis.fetch }) {
    if (!clientId || !clientSecret || !refreshToken) throw new Error('clientId, clientSecret and refreshToken are required');
    Object.assign(this, { clientId, clientSecret, refreshToken, tokenUri, fetch: fetchImpl });
    this._access = null;
    this._accessAt = 0;
  }

  async token() {
    if (this._access && Date.now() - this._accessAt < 45 * 60_000) return this._access;
    const res = await this.fetch(this.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId, client_secret: this.clientSecret,
        refresh_token: this.refreshToken, grant_type: 'refresh_token',
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!body.access_token) {
      const hint = body.error === 'invalid_grant'
        ? ' The authorisation was revoked or has expired. If your Google Cloud consent screen is still in "Testing", refresh tokens expire after 7 days: run `yt-schedule auth` again, or publish the consent screen.'
        : '';
      throw new YouTubeError(`Could not refresh the access token: ${body.error_description || body.error || res.status}.${hint}`, { status: res.status, reason: body.error });
    }
    this._access = body.access_token;
    this._accessAt = Date.now();
    return this._access;
  }

  async request(url, init = {}) {
    return this.fetch(url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${await this.token()}` } });
  }

  async json(url) {
    const res = await this.request(url);
    if (!res.ok) throw await errorFrom(res, 'YouTube request failed');
    return res.json();
  }

  /** The signed-in channel and its uploads playlist. */
  async channel() {
    const r = await this.json(`${API}/channels?part=snippet,statistics,contentDetails&mine=true`);
    const c = r.items?.[0];
    if (!c) throw new YouTubeError('This Google account has no YouTube channel. Pick the channel account when you authorise.');
    return { id: c.id, title: c.snippet.title, videoCount: Number(c.statistics.videoCount), uploadsPlaylist: c.contentDetails.relatedPlaylists.uploads };
  }

  /** Every title on the channel (public, scheduled and private) mapped to its video id. */
  async uploadedTitles() {
    const { uploadsPlaylist } = await this.channel();
    const out = new Map();
    let pageToken = '';
    do {
      const r = await this.json(`${API}/playlistItems?part=snippet&maxResults=50&playlistId=${uploadsPlaylist}${pageToken ? `&pageToken=${pageToken}` : ''}`);
      for (const i of r.items || []) out.set(i.snippet.title.trim(), i.snippet.resourceId.videoId);
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  /** privacy, publishAt and processing state for up to 50 videos per call. */
  async videoStatus(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.json(`${API}/videos?part=status&id=${ids.slice(i, i + 50).join(',')}`);
      for (const v of r.items || []) out.set(v.id, v.status);
    }
    return out;
  }

  /**
   * Resumable upload of one file. The file is streamed, never loaded into memory.
   * @returns the created video resource (id, status, ...)
   */
  async upload({ file, snippet, status }) {
    const size = fs.statSync(file).size;
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const init = await this.request(`${UPLOAD}/videos?uploadType=resumable&part=snippet,status`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': type },
      body: JSON.stringify({ snippet, status }),
    });
    if (!init.ok) throw await errorFrom(init, 'Could not start the upload');
    const location = init.headers.get('location');
    if (!location) throw new YouTubeError('YouTube did not return an upload URL');
    const put = await this.request(location, {
      method: 'PUT',
      headers: { 'content-type': type, 'content-length': String(size) },
      body: Readable.toWeb(fs.createReadStream(file)),
      duplex: 'half',
    });
    if (!put.ok) throw await errorFrom(put, 'Upload failed');
    return put.json();
  }

  async setThumbnail(videoId, file) {
    const type = path.extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
    const res = await this.request(`${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
      method: 'POST', headers: { 'content-type': type }, body: fs.readFileSync(file),
    });
    if (!res.ok) throw await errorFrom(res, 'Could not set the thumbnail');
  }

  async addToPlaylist(videoId, playlistId) {
    const res = await this.request(`${API}/playlistItems?part=snippet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } }),
    });
    if (!res.ok) throw await errorFrom(res, 'Could not add the video to the playlist');
  }
}
