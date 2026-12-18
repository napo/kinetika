// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Open-by-URL core: validation, display-name derivation and a
 * CORS/range probe with precise failure classification.
 *
 * Why this exists: Kinetika originally opened only local files, so
 * a perfectly streamable URL (verified 2026-12-18:
 * https://napo.github.io/volleyreplay3d/rallies1.mp4 — 200,
 * video/mp4, Access-Control-Allow-Origin: *, Accept-Ranges: bytes)
 * simply had no entry point. A remote video plays in the media
 * element either way; CORS decides whether frame capture
 * (tracking, detection, thumbnails, exports) can read pixels:
 * - CORS-open server: streaming + capture both work.
 * - No CORS: playback works, canvas capture is tainted/blocked.
 *   The UI says so before opening and offers streaming anyway on
 *   web, or download-to-cache on desktop (Rust, no CORS).
 *
 * Pure module: fetch is injected, so tests mock every header case.
 */

export type UrlValidation =
  | { ok: true; url: string; name: string; host: string }
  | { ok: false; reason: 'empty' | 'invalid' | 'scheme' };

const VIDEO_EXTENSIONS = [
  'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mpg', 'mpeg', 'ts', 'mts', 'm2ts', 'wmv',
];

/** Validate user input as an http(s) video URL; derive a display name. */
export function validateVideoUrl(input: string): UrlValidation {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'scheme' };
  }
  const segments = parsed.pathname.split('/').filter(Boolean);
  const last = segments[segments.length - 1];
  let name = parsed.hostname;
  if (last) {
    try {
      name = decodeURIComponent(last);
    } catch {
      name = last;
    }
  }
  if (!name.includes('.')) name = `${name}.mp4`;
  return { ok: true, url: parsed.toString(), name, host: parsed.hostname };
}

export function looksLikeVideoUrl(url: string): boolean {
  try {
    const ext = new URL(url).pathname.split('.').pop()?.toLowerCase() ?? '';
    return VIDEO_EXTENSIONS.includes(ext);
  } catch {
    return false;
  }
}

export type UrlProbeResult =
  | {
      ok: true;
      /** Server allows cross-origin reads: capture will work. */
      cors: boolean;
      contentType: string | null;
      contentLength: number | null;
      acceptRanges: boolean;
    }
  | {
      ok: false;
      code: 'http' | 'cors_or_network' | 'not_video';
      httpStatus: number | null;
      contentType: string | null;
    };

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body?: { cancel(): Promise<void> } | null;
}>;

/**
 * Probe a video URL without downloading it: HEAD first, then a
 * 1-byte range GET for servers that reject HEAD. A rejected fetch
 * in the browser means CORS-blocked or network-down — the two are
 * indistinguishable by design, and the UI wording says exactly
 * that instead of guessing.
 */
export async function probeVideoUrl(
  url: string,
  fetchFn: FetchLike = fetch as unknown as FetchLike,
): Promise<UrlProbeResult> {
  const attempt = async (
    method: string,
    headers?: Record<string, string>,
  ): Promise<Awaited<ReturnType<FetchLike>>> => fetchFn(url, { method, headers });

  let response: Awaited<ReturnType<FetchLike>>;
  try {
    response = await attempt('HEAD');
    if (response.status === 405 || response.status === 501) {
      response = await attempt('GET', { Range: 'bytes=0-0' });
    }
  } catch {
    return { ok: false, code: 'cors_or_network', httpStatus: null, contentType: null };
  }
  const contentType = response.headers.get('content-type');
  if (!response.ok && response.status !== 206) {
    return { ok: false, code: 'http', httpStatus: response.status, contentType };
  }
  // An HTML page (share page, login wall) is not a video file,
  // however friendly its URL looks.
  if (contentType && /text\/html|application\/json/i.test(contentType)) {
    return { ok: false, code: 'not_video', httpStatus: response.status, contentType };
  }
  const lengthHeader = response.headers.get('content-length');
  const rangeHeader = response.headers.get('content-range');
  let contentLength: number | null = lengthHeader ? Number(lengthHeader) : null;
  if (rangeHeader) {
    const total = rangeHeader.split('/')[1];
    if (total && total !== '*') contentLength = Number(total);
  }
  if (contentLength !== null && !Number.isFinite(contentLength)) contentLength = null;
  // A readable response in the browser already proves CORS allows
  // this origin; the header check covers non-browser fetch mocks.
  const allowOrigin = response.headers.get('access-control-allow-origin');
  await response.body?.cancel().catch(() => undefined);
  return {
    ok: true,
    cors: allowOrigin === null ? true : allowOrigin.length > 0,
    contentType,
    contentLength,
    acceptRanges:
      response.status === 206 ||
      (response.headers.get('accept-ranges') ?? '').toLowerCase().includes('bytes'),
  };
}

/** Human size for the dialog/diagnostics, null-safe. */
export function formatUrlSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return null;
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
