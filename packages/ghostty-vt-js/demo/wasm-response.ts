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

/**
 * Prepare once before serving. Level 9 keeps hot reload fast. Static deployments can precompress
 * the same file at quality 11 during the build. Never compress per request.
 */
export function wasmRoute(bytes: Uint8Array<ArrayBuffer>) {
  const variants = {
    identity: bytes,
    br: brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }),
    gzip: Bun.gzipSync(bytes, { level: 9 }),
  };
  return (request: Request) => {
    const coding = encoding(request.headers.get('accept-encoding'));
    const headers = new Headers({ Vary: 'Accept-Encoding' });
    if (!coding) return new Response(null, { status: 406, headers });
    const body = variants[coding];
    headers.set('Content-Type', 'application/wasm');
    headers.set('Content-Length', String(body.byteLength));
    if (coding !== 'identity') headers.set('Content-Encoding', coding);
    return new Response(request.method === 'HEAD' ? null : body, { headers });
  };
}
