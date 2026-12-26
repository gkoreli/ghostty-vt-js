import { expect, test } from "bun:test";
import { $ } from "bun";
import { basename } from "node:path";

const paths = (await $`git ls-files --cached --others --exclude-standard -z`.text()).split("\0").filter(Boolean);
const root = await Bun.file("package.json").json();
const version = root.packageManager.split("@")[1];
const retired =
  /^(?:@biomejs\/biome|@eslint\/.*|@typescript-eslint\/.*|typescript-eslint|eslint(?:-.*)?|prettier(?:-.*)?|oxfmt|oxlint(?:-.*)?|stylelint(?:-.*)?|tsup)$/;
const config =
  /^(?:\.(?:prettier|eslint|stylelint|oxlint|oxfmt)(?:rc|ignore)(?:\..*)?|(?:prettier|eslint|oxlint|oxfmt|stylelint|tsup)\.config\..+|biome\.jsonc?)$/;

function checkCommands(text, path) {
  for (const command of text.replace(/\\\r?\n/g, " ").split(/[\n;&|]/)) {
    expect(command, path).not.toMatch(
      /(?:^|[\s/"'`])(?:eslint|prettier|oxlint|oxfmt|stylelint|biome|tsup)(?=$|[\s"'`@])/,
    );
    if (/\bbun\s+lint\b/.test(command)) {
      expect(command, path).toMatch(/\s--no-script\b/);
      expect(command.match(/--(?:threads|concurrency)(?:=|\s+)\S+/g), path).toEqual(["--threads=4"]);
    }
  }
}

function checkSetup(step) {
  expect(step.uses).toMatch(/^oven-sh\/setup-bun@[0-9a-f]{40}$/);
  expect(step.with?.["bun-version-file"]).toBe("package.json");
  expect(step.with?.["bun-version"]).toBeUndefined();
  expect(step.with?.["bun-download-url"]).toBeUndefined();
}

test("mise, workspace, installed Bun and Bun types agree", async () => {
  expect(root.packageManager).toMatch(/^bun@\d+\.\d+\.\d+$/);
  expect(Bun.semver.order(version, "1.5.0")).toBeGreaterThanOrEqual(0);
  expect(Bun.version).toBe(version);
  const mise = Bun.TOML.parse(await Bun.file(".mise.toml").text());
  expect(mise.tools.bun).toBe(version);
  expect((await Bun.file("packages/ghostty-vt-js/package.json").json()).devDependencies["@types/bun"]).toBe(version);
  for (const task of Object.values(mise.tasks)) checkCommands(task.run, ".mise.toml");
});

test("all Bun jobs install the pinned toolchain before use", async () => {
  for (const path of paths.filter((p) => /^\.github\/workflows\/.*\.ya?ml$/.test(p))) {
    const { jobs } = Bun.YAML.parse(await Bun.file(path).text());
    for (const job of Object.values(jobs)) {
      let installed = false;
      for (const step of job.steps ?? []) {
        if (/^oven-sh\/setup-bun@/i.test(step.uses ?? "")) {
          checkSetup(step);
          installed = true;
        }
        if (!step.run) continue;
        if (/\bbun\s/.test(step.run)) expect(installed, path).toBe(true);
        checkCommands(step.run, path);
      }
    }
  }
});

test("only Bun owns formatting and linting", async () => {
  expect(root.scripts.lint).toBe("bun lint --no-script --threads=4");
  for (const name of ["lint", "format:check", "test:contracts"])
    expect(root.scripts.check).toContain("bun run " + name);
  for (const path of paths) {
    const name = basename(path);
    expect(config.test(name), path).toBe(false);
    if (name === "package.json") {
      const pkg = await Bun.file(path).json();
      for (const key of ["eslintConfig", "eslintIgnore", "prettier", "stylelint", "biome", "oxlint", "oxfmt"])
        expect(pkg, path).not.toHaveProperty(key);
      for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        for (const dep of Object.keys(pkg[field] ?? {})) expect(retired.test(dep), path + " " + dep).toBe(false);
      }
      for (const script of Object.values(pkg.scripts ?? {})) checkCommands(script, path);
    }
    if (path !== "scripts/toolchain.test.mjs" && /(^|\/)(scripts|\.husky|\.githooks|hooks)\//.test(path)) {
      checkCommands(await Bun.file(path).text(), path);
    }
  }
});

test("isolated lint still checks every JS and TS file", async () => {
  const { lint } = Bun.TOML.parse(await Bun.file("bunfig.toml").text());
  expect(lint.configLookup).toBe(false);
  expect(lint.maxWarnings).toBe(0);
  expect(lint.reportUnusedDisableDirectives).toBe("error");
  const files = new Set((await $`bun lint --no-script --threads=4 --list-files`.text()).trim().split("\n"));
  for (const path of paths.filter((p) => /\.[cm]?[jt]sx?$/.test(p)))
    expect(files.has(process.cwd() + "/" + path), path).toBe(true);
  const doctor = await $`bun lint --no-script --threads=4 --doctor`.text();
  expect(doctor).toContain("97 rules run natively");
  expect(doctor).toContain("0 rules run in JavaScript");
});
