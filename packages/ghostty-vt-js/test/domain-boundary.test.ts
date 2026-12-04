// src/domain/ holds values and the rules over them (ADR-033 decision 1, ADR-034 tenet 2): a module there imports
// nothing but another module there, so a headless build or a test takes it without the engine, the DOM or Node.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const domain = join(import.meta.dir, '../src/domain');

test('a domain module imports only other domain modules', () => {
  const outside = readdirSync(domain)
    .filter((file) => file.endsWith('.ts'))
    .flatMap((file) =>
      [...readFileSync(join(domain, file), 'utf8').matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+['"]([^'"]+)['"]/gm)]
        .map((match) => match[1])
        .filter((specifier) => !/^\.\/[\w-]+\.ts$/.test(specifier))
        .map((specifier) => `${file}: ${specifier}`),
    );
  expect(outside).toEqual([]);
});
