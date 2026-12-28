// bun scripts/report-panes.mjs <recordings> --candidate <unpacked-package> [--archive <directory> --commit <sha>]
// The checked-in archive renders Markdown by default. Use --plot, --offscreen, --html, --rates or --readme for the other outputs.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { identity } from "./benchmark-packages.mjs";
import {
  paneRecordings,
  paneReport,
  paneSuites,
  recordingHashes,
  reportPanes,
  verifyPanePublication,
} from "./peers/pane-tables.mjs";
import { readStudy } from "./peers/verify.mjs";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    candidate: { type: "string" },
    archive: { type: "string" },
    commit: { type: "string" },
    plot: { type: "boolean" },
    offscreen: { type: "boolean" },
    readme: { type: "boolean" },
    rates: { type: "boolean" },
    html: { type: "boolean" },
  },
});
const outputs = ["readme", "rates", "plot", "offscreen", "html"].filter((key) => values[key]);
assert(outputs.length <= 1, "Choose one output");
const render = (report) =>
  process.stdout.write(
    values.readme ? report.highlights + "\n" : values.rates ? report.rates + "\n" : report[outputs[0] ?? "markdown"],
  );
if (process.argv.length === 2 || (process.argv.length === 3 && outputs.length)) {
  render(paneReport());
} else {
  assert(positionals.length === 1 && values.candidate, "Supply a recording directory and the unpacked candidate");
  const [dir] = positionals;
  const candidate = identity(values.candidate);
  const study = readStudy(dir, { only: paneSuites, candidate, includeOffscreen: true });
  const report = reportPanes(study, dir);
  if (values.archive) {
    assert.match(values.commit ?? "", /^[a-f0-9]{40}$/, "Identify the build by full Git commit");
    assert(study.info.latest, "Recheck peer releases with --latest");
    const { vt, canvas } = study.info.assets;
    const data = join(values.archive, "data");
    const save = (path, body) => writeFileSync(path, body, { flag: "wx" });
    mkdirSync(values.archive, { recursive: true });
    mkdirSync(data);
    save(join(data, "manifest.json"), readFileSync(join(dir, "manifest.json")));
    for (const name of paneRecordings) {
      const file = name + ".jsonl";
      const bytes = readFileSync(join(dir, file));
      save(join(data, file + ".gz"), gzipSync(bytes, { level: 9 }));
    }
    const build = {
      commit: values.commit,
      package: candidate,
      browsers: study.versions,
      assets: { vt, canvas },
      recordings: recordingHashes(data),
    };
    save(join(values.archive, "build.json"), JSON.stringify(build, null, 2) + "\n");
    save(join(values.archive, "results.md"), report.markdown);
    save(join(values.archive, "index.html"), report.html);
    save(join(values.archive, "paired.svg"), report.plot);
    save(join(values.archive, "offscreen.svg"), report.offscreen);
    verifyPanePublication(values.archive);
  } else {
    render(report);
  }
}
