// bun scripts/check-peers.mjs [archive] [--json]
// Check a partial recording with --only chromium,firefox or --smoke.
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
    candidate: { type: "string" },
  },
});
const dir = positionals[0] ?? archive;
if (values.smoke || values.only || values.candidate) {
  const candidate = values.candidate ? identity(values.candidate) : undefined;
  const study = readStudy(dir, { smoke: Boolean(values.smoke), only: values.only?.split(","), candidate });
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
