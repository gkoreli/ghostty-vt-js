// bun scripts/check-peers.mjs [archive] [--json]
// Check a partial recording with --only chromium,firefox or --smoke.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { identity } from "./benchmark-packages.mjs";
import { archive, collect, verifiedReport } from "./peers/summarize.mjs";
import { readStudy } from "./peers/verify.mjs";
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: "boolean" },
    smoke: { type: "boolean" },
    only: { type: "string" },
    peer: { type: "string" },
    candidate: { type: "string" },
    "include-offscreen": { type: "boolean" },
  },
});
assert(!values["include-offscreen"] || values.candidate, "--include-offscreen requires --candidate");
const dir = positionals[0] ?? archive;
if (values.peer || values.smoke || values.only || values.candidate || values["include-offscreen"]) {
  const candidate = values.candidate ? identity(values.candidate) : undefined;
  const study = readStudy(dir, {
    smoke: Boolean(values.smoke),
    only: values.only?.split(","),
    candidate,
    includeOffscreen: values["include-offscreen"],
    peer: values.peer,
  });
  if (values.json) console.log(JSON.stringify(collect(study).tables, null, 2));
  else console.log("Verified browser records", Object.keys(study.records).join(", "));
} else {
  const { publicData, host, study } = verifiedReport(dir);
  if (values.json) console.log(JSON.stringify(publicData, null, 2));
  else {
    console.log("Verified terminal comparison", publicData.date, publicData.cpu);
    console.table(
      Object.fromEntries(
        Object.entries(study.records).map(([key, rows]) => [
          key,
          {
            pages: rows.length,
            samples: rows.reduce((s, r) => s + r.samples.length, 0),
          },
        ]),
      ),
    );
    console.log(
      "Headless blocks",
      host.short.blocks.length,
      "Sustained timing blocks",
      host.steady.timingBlocks.length,
    );
    console.table(publicData.reuse);
    console.table(publicData.hold);
  }
}
