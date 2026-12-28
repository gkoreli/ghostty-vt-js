import { readFileSync } from "node:fs";
import { profiles } from "./profiles.mjs";
const files = ["client.mjs", "fixtures.mjs", "profiles.mjs", "../canvas-workloads.mjs"];
const sources = new Map(
  files.map((name) => [
    new URL(name, "http://localhost/peers/").pathname,
    readFileSync(new URL(name, import.meta.url)),
  ]),
);

function terminalPage(id, build, embedder) {
  if (!profiles[id]) throw Error("Unknown terminal");
  const js = "text/javascript";
  const html = `<!doctype html><meta charset=utf-8><link rel="icon" href="data:,">
    ${build.files["terminal.css"] ? '<link rel="stylesheet" href="terminal.css">' : ""}
    <style>
      html,body{background:#111;color:white;margin:0}*{box-sizing:border-box}
      #terminal{width:720px;height:352px}
      #panes{position:absolute;top:372px;left:0;display:grid;grid-template-columns:repeat(3,320px);grid-auto-rows:180px}
      .small{width:315px;height:170px}
      #terminal.wterm,.small.wterm{padding:0;border-radius:0}
    </style><div id=terminal></div><div id=panes></div>
    <script type=module src="peers/client.mjs"></script>`;
  const requests = [];
  return {
    requests,
    fetch(path) {
      if (path === "/") {
        const doc = response(html, "text/html");
        if (embedder) {
          // Only the output-only document opts into embedding by the corresponding loopback page.
          doc.headers.set("Cross-Origin-Resource-Policy", "cross-origin");
          doc.headers.set("Content-Security-Policy", "frame-ancestors " + embedder);
        }
        return doc;
      }
      if (sources.has(path)) return response(sources.get(path), js);
      const filename = path.slice(1);
      if (!Object.hasOwn(build.files, filename)) return new Response(null, { status: 404 });
      requests.push(filename);
      return response(
        build.files[filename],
        filename.endsWith("wasm") ? "application/wasm" : filename.endsWith("css") ? "text/css" : js,
      );
    },
  };
}

function response(body, type) {
  return new Response(body, {
    headers: {
      "Content-Type": type,
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  });
}

function listen(pages, pty, container, localhost = false) {
  const native = container && Array.from(pages.keys()).find((id) => profiles[id]?.pkg === "vt118");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      const url = new URL(req.url);
      if (url.host !== endpoint.host) return new Response(null, { status: 400 });
      if (container && url.pathname === "/") return response(container, "text/html");
      // The VT.js package root loads its signed engine at the origin root even in a nested page.
      if (native && url.pathname === "/ghostty-vt.wasm") return pages.get(native).fetch(url.pathname);
      const key = container ? url.pathname.split("/")[1] : "";
      const page = pages.get(key);
      if (!page) return new Response(null, { status: 404 });
      const path = container ? url.pathname.slice(key.length + 1) : url.pathname;
      if (path === "/pty" && pty && req.headers.get("origin") === endpoint.origin && server.upgrade(req, { data: key }))
        return;
      return page.fetch(path);
    },
    ...(pty ? { websocket: pty } : {}),
  });
  // Both addresses stay on loopback. A different port alone does not create a different site.
  const endpoint = new URL(server.url);
  if (localhost) endpoint.hostname = "localhost";
  return { url: endpoint.href, close: () => server.stop(true) };
}

export function serve(id, build, pty, { localhost = false, embedder } = {}) {
  const page = terminalPage(id, build, embedder);
  const server = listen(new Map([["", page]]), pty, undefined, localhost);
  return { ...server, url: server.url + "?profile=" + id + (pty ? "&socket" : ""), requests: page.requests };
}

/** Four same-origin documents can share one renderer thread without sharing globals or style rules. */
export function serveTogether(ids, builds, pty, { width, height }) {
  const pages = new Map(ids.map((id) => [id, terminalPage(id, builds[id])]));
  const container = `<!doctype html><meta charset=utf-8><link rel="icon" href="data:,">
    <style>body{margin:0;display:grid;grid-template-columns:repeat(2,${width}px)}iframe{display:block;border:none}</style>
    <body tabindex="-1">${ids.map((id) => `<iframe name="${id}" width="${width}" height="${height}" src="/${id}/?profile=${id}&amp;socket"></iframe>`).join("")}`;
  return { ...listen(pages, pty, container), pages };
}
