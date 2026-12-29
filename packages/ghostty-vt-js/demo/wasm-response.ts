/** HTTP content negotiation for the demo's one immutable WASM payload (RFC 9110 §12.5.3). */
import { brotliCompressSync, constants } from 'node:zlib';

function encoding(header: string | null) {
  if (!header) return 'identity';
  const weights = new Map<string, number>();
  for (const item of header.toLowerCase().split(',')) {
    const [name, ...parameters] = item.trim().split(/\s*;\s*/);
    if (!name) continue;
    const match = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(parameters.join(';'));
    weights.set(name, !parameters.length ? 1 : match ? Number(match[1]) : 0);
  }
  const wildcard = weights.get('*') ?? 0;
  const br = weights.get('br') ?? wildcard;
  const gzip = weights.get('gzip') ?? wildcard;
  const identity = weights.get('identity');
  if (identity !== undefined && identity > Math.max(br, gzip)) return 'identity';
  if (br > 0 && br >= gzip) return 'br';
  if (gzip > 0) return 'gzip';
  return identity === 0 || (identity === undefined && weights.get('*') === 0) ? undefined : 'identity';
}

// Each encoding has a different byte representation and needs its own strong tag (RFC 9110 §8.8.3.3).
function representation(bytes: Uint8Array<ArrayBuffer>) {
  const hash = Bun.SHA256.hash(bytes, 'hex');
  return { body: new Blob([bytes]), hash, etag: `"${hash}"` };
}

/** Prepare once. Use Brotli 9 for hot reload and 11 when preparing a static deployment. */
export function wasmAsset(bytes: Uint8Array<ArrayBuffer>, quality: 9 | 11 = 9) {
  const variants = {
    identity: representation(bytes),
    br: representation(brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } })),
    gzip: representation(Bun.gzipSync(bytes, { level: 9 })),
  };
  const path = `/ghostty-vt.${variants.identity.hash}.wasm`;

  function respond(request: Request): Response {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const coding = encoding(request.headers.get('accept-encoding'));
    const headers = new Headers({ Vary: 'Accept-Encoding' });
    if (!coding) return new Response(null, { status: 406, headers });
    const { body, etag } = variants[coding];
    headers.set('Cache-Control', new URL(request.url).pathname === path
      ? 'public, max-age=31536000, immutable' : 'no-cache');
    headers.set('ETag', etag);

    // A cache validating a GET or HEAD uses weak comparison (RFC 9110 §13.1.2).
    const previous = request.headers.get('if-none-match');
    if (previous === '*' || previous?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) {
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Type', 'application/wasm');
    headers.set('Content-Length', String(body.size));
    if (coding !== 'identity') headers.set('Content-Encoding', coding);
    return new Response(request.method === 'HEAD' ? null : body, { headers });
  }
  return { path, respond };
}
