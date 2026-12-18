// SPDX-FileCopyrightText: 2026 Maurizio Napolitano <maurizio.napolitano@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  formatUrlSize,
  looksLikeVideoUrl,
  probeVideoUrl,
  validateVideoUrl,
} from './openUrl';

function mockFetch(
  handler: (url: string, init?: { method?: string }) => Promise<unknown>,
) {
  return handler as never;
}

function response(
  status: number,
  headers: Record<string, string> = {},
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    body: { cancel: async () => undefined },
  };
}

describe('validateVideoUrl', () => {
  it('accepts the maintainer URL and derives the file name', () => {
    const result = validateVideoUrl(
      ' https://napo.github.io/volleyreplay3d/rallies1.mp4 ',
    );
    expect(result).toEqual({
      ok: true,
      url: 'https://napo.github.io/volleyreplay3d/rallies1.mp4',
      name: 'rallies1.mp4',
      host: 'napo.github.io',
    });
  });

  it('decodes percent-encoded names and keeps query strings', () => {
    const result = validateVideoUrl('https://example.com/a%20b/match%201.webm?token=x');
    expect(result.ok && result.name).toBe('match 1.webm');
  });

  it('rejects empty, invalid and non-http(s) input distinctly', () => {
    expect(validateVideoUrl('  ')).toEqual({ ok: false, reason: 'empty' });
    expect(validateVideoUrl('not a url')).toEqual({ ok: false, reason: 'invalid' });
    expect(validateVideoUrl('file:///home/napo/match.mp4')).toEqual({
      ok: false, reason: 'scheme',
    });
    expect(validateVideoUrl('javascript:alert(1)')).toEqual({
      ok: false, reason: 'scheme',
    });
  });

  it('recognizes video extensions case-insensitively', () => {
    expect(looksLikeVideoUrl('https://x.test/A.MP4')).toBe(true);
    expect(looksLikeVideoUrl('https://x.test/watch?v=1')).toBe(false);
  });
});

describe('probeVideoUrl', () => {
  it('CORS-open video (the volleyreplay3d headers): ok, ranges, size', async () => {
    const result = await probeVideoUrl(
      'https://napo.github.io/volleyreplay3d/rallies1.mp4',
      mockFetch(async () => response(200, {
        'content-type': 'video/mp4',
        'access-control-allow-origin': '*',
        'accept-ranges': 'bytes',
        'content-length': '52428800',
      })),
    );
    expect(result).toEqual({
      ok: true,
      cors: true,
      contentType: 'video/mp4',
      contentLength: 52428800,
      acceptRanges: true,
    });
  });

  it('falls back to a 1-byte range GET when HEAD is rejected', async () => {
    const methods: string[] = [];
    const result = await probeVideoUrl(
      'https://x.test/v.mp4',
      mockFetch(async (_url, init) => {
        methods.push(init?.method ?? 'GET');
        return init?.method === 'HEAD'
          ? response(405)
          : response(206, {
              'content-type': 'video/mp4',
              'content-range': 'bytes 0-0/1048576',
            });
      }),
    );
    expect(methods).toEqual(['HEAD', 'GET']);
    expect(result.ok && result.contentLength).toBe(1048576);
    expect(result.ok && result.acceptRanges).toBe(true);
  });

  it('HTTP errors are classified with their status', async () => {
    const result = await probeVideoUrl(
      'https://x.test/missing.mp4',
      mockFetch(async () => response(404, { 'content-type': 'text/html' })),
    );
    expect(result).toMatchObject({ ok: false, code: 'http', httpStatus: 404 });
  });

  it('a rejected fetch is CORS-or-network, never guessed further', async () => {
    const result = await probeVideoUrl(
      'https://no-cors.test/v.mp4',
      mockFetch(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect(result).toEqual({
      ok: false, code: 'cors_or_network', httpStatus: null, contentType: null,
    });
  });

  it('an HTML share page is not a video, whatever the URL says', async () => {
    const result = await probeVideoUrl(
      'https://share.test/watch.mp4',
      mockFetch(async () => response(200, { 'content-type': 'text/html; charset=utf-8' })),
    );
    expect(result).toMatchObject({ ok: false, code: 'not_video' });
  });

  it('octet-stream downloads are accepted (servers mislabel often)', async () => {
    const result = await probeVideoUrl(
      'https://x.test/v.mp4',
      mockFetch(async () => response(200, {
        'content-type': 'application/octet-stream',
        'content-length': '2048',
      })),
    );
    expect(result.ok).toBe(true);
  });
});

describe('formatUrlSize', () => {
  it('formats and stays null-safe', () => {
    expect(formatUrlSize(null)).toBeNull();
    expect(formatUrlSize(2048)).toBe('2 KB');
    expect(formatUrlSize(52_428_800)).toBe('50.0 MB');
    expect(formatUrlSize(2 * 1024 ** 3)).toBe('2.0 GB');
  });
});
