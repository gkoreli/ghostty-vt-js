import { expect, test } from 'bun:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { wasmRoute } from '../demo/wasm-response.ts';

const bytes = await Bun.file(new URL('../wasm/ghostty-vt.wasm', import.meta.url)).bytes();
const respond = wasmRoute(bytes);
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
