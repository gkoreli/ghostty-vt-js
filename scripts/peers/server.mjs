import { readFileSync } from "node:fs";
import { profiles } from "./profiles.mjs";
const files = ["client.mjs", "fixtures.mjs", "profiles.mjs", "../canvas-workloads.mjs"];
const sources = new Map(
  files.map((name) => [
    new URL(name, "http://localhost/peers/").pathname,
    readFileSync(new URL(name, import.meta.url)),
  ]),
);

export function serve(id, build, pty) {
  const js = "text/javascript";
  const html = `<!doctype html><meta charset=utf-8><link rel="icon" href="data:,">
    ${build.files["terminal.css"] ? '<link rel="stylesheet" href="/terminal.css">' : ""}
    <style>
      html,body{background:#111;color:white;margin:0}*{box-sizing:border-box}
      #terminal{width:720px;height:352px}
      #panes{position:absolute;top:372px;left:0;display:grid;grid-template-columns:repeat(3,320px);grid-auto-rows:180px}
      .small{width:315px;height:170px}
      #terminal.wterm,.small.wterm{padding:0;border-radius:0}
    </style><div id=terminal></div><div id=panes></div>
    <script type=module src="/peers/client.mjs"></script>`;
  const response = (body, type) =>
    new Response(body, {
      headers: {
        "Content-Type": type,
        "Cache-Control": "no-store",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      },
    });
  const requests = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.host !== server.url.host) return new Response(null, { status: 400 });
      const path = url.pathname;
      if (path === "/pty" && pty && req.headers.get("origin") === server.url.origin && server.upgrade(req)) return;
      if (path === "/") return response(html, "text/html");
      if (sources.has(path)) return response(sources.get(path), js);
      const filename = path.slice(1);
      if (Object.hasOwn(build.files, filename)) {
        requests.push(filename);
        return response(
          build.files[filename],
          filename.endsWith("wasm") ? "application/wasm" : filename.endsWith("css") ? "text/css" : js,
        );
      }
      return new Response(null, { status: 404 });
    },
    ...(pty ? { websocket: pty } : {}),
  });
  if (!profiles[id]) throw Error("Unknown terminal");
  return { url: server.url.href + "?profile=" + id + (pty ? "&socket" : ""), requests, close: () => server.stop(true) };
}
