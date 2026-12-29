import { expect, test } from 'bun:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { wasmAsset } from '../demo/wasm-response.ts';

const bytes = await Bun.file(new URL('../wasm/ghostty-vt.wasm', import.meta.url)).bytes();
const { path, respond } = wasmAsset(bytes);
function request(encoding?: string, method = 'GET') {
  return respond(new Request('http://localhost/ghostty-vt.wasm', {
    method, headers: encoding === undefined ? {} : { 'Accept-Encoding': encoding },
  }));
}

test('the demo negotiates a decodable signed module and varies caches by encoding', async () => {
  for (const coding of ['identity', 'gzip', 'br']) {
    const response = request(coding);
    expect(response.headers.get('content-type')).toBe('application/wasm');
    expect(response.headers.get('vary')).toBe('Accept-Encoding');
    expect(response.headers.get('content-encoding')).toBe(coding === 'identity' ? null : coding);
    const body = await response.bytes();
    if (coding !== 'identity') expect(body.length).toBeLessThan(bytes.length);
    expect(Number(response.headers.get('content-length'))).toBe(body.length);
    const decoded = coding === 'br' ? brotliDecompressSync(body) : coding === 'gzip' ? gunzipSync(body) : body;
    expect(Buffer.from(decoded).equals(bytes)).toBe(true);
    const head = request(coding, 'HEAD');
    expect(head.headers.get('content-length')).toBe(String(body.length));
    expect(head.body).toBeNull();
  }
});

test('the demo honors q=0, explicit preferences and wildcards', () => {
  for (const [field, selected] of [
    [undefined, null], ['', null], ['br;q=0', null], ['bravo, zstd', null],
    ['br;q=0.4, gzip;q=0.9', 'gzip'], ['gzip, BR, zstd', 'br'],
    ['identity;q=1, br;q=0.5', null], ['br;q=0, *;q=0.5', 'gzip'],
    ['*;q=0, identity;q=1', null], ['identity;q=0, gzip', 'gzip'],
  ] as const) {
    const response = request(field);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-encoding')).toBe(selected);
  }
  expect(request('identity;q=0, br;q=0, gzip;q=0').status).toBe(406);
  expect(request('*;q=0').status).toBe(406);
});

test('only the byte-addressed URL has a long cache lifetime', async () => {
  expect(path).toBe(`/ghostty-vt.${Bun.SHA256.hash(bytes, 'hex')}.wasm`);
  const pinned = respond(new Request('http://localhost' + path));
  expect(pinned.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  expect(request('br').headers.get('cache-control')).toBe('no-cache');
  expect(respond(new Request('http://localhost/ghostty-vt.wasm?' + path)).headers.get('cache-control')).toBe('no-cache');
  const input = new Uint8Array([1, 2, 3]);
  const asset = wasmAsset(input);
  input[0] = 4;
  expect(asset.path).not.toBe(wasmAsset(input).path);
  const original = asset.respond(new Request('http://localhost' + asset.path, { headers: { 'Accept-Encoding': 'identity' } }));
  expect([...await original.bytes()]).toEqual([1, 2, 3]);
});

test('revalidation matches the chosen representation and preserves cache metadata', () => {
  const tags = new Set<string>();
  for (const coding of ['br', 'gzip', 'identity']) {
    const original = request(coding);
    const etag = original.headers.get('etag')!;
    tags.add(etag);
    for (const method of ['GET', 'HEAD']) {
      for (const validator of [etag, `"else", W/${etag}`, '*']) {
        const cached = respond(new Request('http://localhost/ghostty-vt.wasm', {
          method, headers: { 'Accept-Encoding': coding, 'If-None-Match': validator },
        }));
        expect(cached.status).toBe(304);
        expect(cached.body).toBeNull();
        for (const header of ['etag', 'vary', 'cache-control']) {
          expect(cached.headers.get(header)).toBe(original.headers.get(header));
        }
      }
    }
  }
  expect(tags.size).toBe(3);
  const etag = request('br').headers.get('etag')!;
  for (const [coding, status] of [['gzip', 200], ['identity', 200], ['*;q=0', 406]] as const) {
    const response = respond(new Request('http://localhost/ghostty-vt.wasm', {
      headers: { 'Accept-Encoding': coding, 'If-None-Match': etag },
    }));
    expect(response.status).toBe(status);
  }
  expect(request('br', 'POST').status).toBe(405);
});
