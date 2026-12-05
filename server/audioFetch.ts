import {
  assertPublicHost,
  isSafeFeedUrl,
  MAX_FEED_REDIRECTS,
  resolveHostWithDns,
  type ResolveHost,
} from './feedFetch.ts';

/**
 * Hardened bounded audio fetching for public broadcast podcast feeds (DLPT Listening).
 *
 * Security invariants:
 * - Only http(s) URLs without credentials to public hosts (`isSafeFeedUrl` + `assertPublicHost` on every hop).
 * - Manual redirect handling capped at MAX_FEED_REDIRECTS (3).
 * - Strict audio MIME validation (rejects HTML, JSON, SVG, executable payloads, etc.).
 * - Bounded opening byte slice (default 2.5 MB) via Range request + streaming byte cap so a 60-minute
 *   podcast episode can never exhaust server memory or bandwidth.
 * - Bounded in-memory LRU cache so multiple learners in a unit reuse the same fetched slice.
 */

export const MAX_AUDIO_SLICE_BYTES = 2_600_000;
export const AUDIO_FETCH_TIMEOUT_MS = 15_000;
export const AUDIO_SLICE_CACHE_MAX_ENTRIES = 20;
export const AUDIO_SLICE_CACHE_TTL_MS = 3 * 60 * 60 * 1000;

export class AudioFetchError extends Error {}

const AUDIO_MIME_MAP: Readonly<Record<string, string>> = {
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/ogg': 'audio/ogg',
  'audio/webm': 'audio/webm',
  'audio/aac': 'audio/aac',
  'audio/mp4': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/flac': 'audio/flac',
};

const EXT_MIME_MAP: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.webm': 'audio/webm',
  '.aac': 'audio/aac',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.flac': 'audio/flac',
};

/** Maps a Content-Type header (or fallback URL extension when octet-stream) to a canonical audio MIME, or null. */
export function resolveAudioMimeType(contentTypeHeader: string, urlString: string): string | null {
  const base = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
  if (base in AUDIO_MIME_MAP) return AUDIO_MIME_MAP[base];

  if (!base || base === 'application/octet-stream' || base === 'binary/octet-stream') {
    try {
      const pathname = new URL(urlString).pathname.toLowerCase();
      for (const [ext, mime] of Object.entries(EXT_MIME_MAP)) {
        if (pathname.endsWith(ext)) return mime;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export function mimeTypeForAudioExtension(filename: string): string | null {
  const lower = filename.trim().toLowerCase();
  for (const [ext, mime] of Object.entries(EXT_MIME_MAP)) {
    if (lower.endsWith(ext)) return mime;
  }
  return null;
}

export interface AudioFetchOptions {
  fetchImpl?: typeof fetch;
  resolveHost?: ResolveHost;
  maxBytes?: number;
  maxRedirects?: number;
  timeoutMs?: number;
}

export interface FetchedAudioSlice {
  buffer: Buffer;
  mimeType: string;
  truncated: boolean;
}

/** Reads at most `maxBytes` from a Response stream, stopping cleanly once the slice cap is reached. */
async function readBoundedSlice(res: Response, maxBytes: number): Promise<{buffer: Buffer; truncated: boolean}> {
  if (!res.body) return {buffer: Buffer.alloc(0), truncated: false};
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        const keep = maxBytes - total;
        if (keep > 0) {
          chunks.push(Buffer.from(value.subarray(0, keep)));
          total += keep;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(Buffer.from(value));
      total += value.byteLength;
      if (total >= maxBytes) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return {buffer: Buffer.concat(chunks, total), truncated};
}

/**
 * Fetches the opening slice (up to `maxBytes`) of an external broadcast audio URL with full SSRF protection.
 * Requests `Range: bytes=0-<maxBytes-1>` so CDNs avoid sending huge podcast files, and still enforces the cap
 * if the server replies with HTTP 200.
 */
export async function fetchBoundedAudio(startUrl: string, options: AudioFetchOptions = {}): Promise<FetchedAudioSlice> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const resolveHost = options.resolveHost ?? resolveHostWithDns;
  const maxBytes = Math.max(1024, Math.min(options.maxBytes ?? MAX_AUDIO_SLICE_BYTES, 10_000_000));
  const maxRedirects = options.maxRedirects ?? MAX_FEED_REDIRECTS;
  const signal = AbortSignal.timeout(options.timeoutMs ?? AUDIO_FETCH_TIMEOUT_MS);

  let url = startUrl;
  for (let hop = 0; ; hop++) {
    if (!isSafeFeedUrl(url)) {
      throw new AudioFetchError(`Unsafe audio URL blocked.`);
    }
    const parsed = new URL(url);
    await assertPublicHost(parsed, resolveHost);

    const res = await fetchImpl(parsed.href, {
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'LinguaForge/1.0 (Educational Audio Loader)',
        Accept: 'audio/mpeg, audio/mp4, audio/wav, audio/ogg, audio/*;q=0.9',
        Range: `bytes=0-${maxBytes - 1}`,
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location) throw new AudioFetchError('Audio redirect missing Location header.');
      if (hop >= maxRedirects) throw new AudioFetchError('Too many audio redirects.');
      url = new URL(location, parsed).href;
      continue;
    }

    if (res.status !== 200 && res.status !== 206) {
      await res.body?.cancel().catch(() => {});
      throw new AudioFetchError(`Audio host returned HTTP ${res.status}.`);
    }

    const mimeType = resolveAudioMimeType(res.headers.get('content-type') ?? '', parsed.href);
    if (!mimeType) {
      await res.body?.cancel().catch(() => {});
      throw new AudioFetchError('Audio URL did not return a supported audio MIME type.');
    }

    const {buffer, truncated} = await readBoundedSlice(res, maxBytes);
    if (buffer.length < 64) {
      throw new AudioFetchError('Audio response was empty.');
    }
    return {buffer, mimeType, truncated: truncated || res.status === 206};
  }
}

export interface ByteRange {
  start: number;
  end: number;
}

/**
 * Parses a single HTTP Range header (`bytes=start-end`, `bytes=start-`, `bytes=-suffix`) against `totalLength`.
 * Returns `null` if no Range header was sent, or `'invalid'` if the range is malformed or unsatisfiable.
 */
export function parseByteRangeHeader(
  rangeHeader: string | undefined,
  totalLength: number
): ByteRange | null | 'invalid' {
  if (!rangeHeader || !rangeHeader.trim()) return null;
  if (totalLength <= 0) return 'invalid';
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';

  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    const start = Math.max(0, totalLength - suffix);
    return {start, end: totalLength - 1};
  }

  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), totalLength - 1) : totalLength - 1;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalLength || end < start) {
    return 'invalid';
  }
  return {start, end};
}

/** Bounded LRU cache for fetched broadcast audio slices. */
export class AudioSliceCache {
  private readonly entries = new Map<string, {slice: FetchedAudioSlice; at: number}>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(
    maxEntries = AUDIO_SLICE_CACHE_MAX_ENTRIES,
    ttlMs = AUDIO_SLICE_CACHE_TTL_MS,
    now: () => number = Date.now
  ) {
    this.maxEntries = Math.max(1, maxEntries);
    this.ttlMs = ttlMs;
    this.now = now;
  }

  get(key: string): FetchedAudioSlice | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (this.now() - hit.at >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.slice;
  }

  set(key: string, slice: FetchedAudioSlice): void {
    this.entries.delete(key);
    this.entries.set(key, {slice, at: this.now()});
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}
