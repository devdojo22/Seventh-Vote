import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiRequest, ApiError } from './http';

afterEach(() => vi.unstubAllGlobals());

async function failWith(response: Response): Promise<ApiError> {
  vi.stubGlobal('fetch', () => Promise.resolve(response));
  const error: unknown = await apiRequest('/x', { method: 'GET', schema: z.unknown() }).catch(
    (caught: unknown) => caught,
  );
  if (!(error instanceof ApiError)) throw new Error('expected an ApiError');
  return error;
}

describe('apiRequest error messages', () => {
  it('never shows the web server’s own error page or status text', async () => {
    const error = await failWith(
      new Response('<html>502 Bad Gateway</html>', { status: 502, statusText: 'Bad Gateway' }),
    );
    expect(error.status).toBe(502);
    expect(error.message).toBe('Something went wrong. Please try again in a moment.');
  });

  it('keeps the message and code our own services send', async () => {
    const error = await failWith(
      Response.json({ error: 'Changed since', code: 'version_conflict' }, { status: 409 }),
    );
    expect(error.message).toBe('Changed since');
    expect(error.code).toBe('version_conflict');
  });
});
