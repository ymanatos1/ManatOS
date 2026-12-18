/** Lower-level packages never build or import higher-level runtime packages. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const contents = (name) => readFileSync(join(root, name), 'utf8');
function sourceFiles(directory) {
  return readdirSync(join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const name = `${directory}/${entry.name}`;
    return entry.isDirectory() ? sourceFiles(name) : /\.[cm]?[jt]sx?$/.test(name) ? [name] : [];
  });
}

for (const [workspace, forbidden] of [
  ['shared', /(?:@manatos\/shared-ui|shared\.UI(?:\.EJS|\.NG)?|ui\.(?:EJS1|NG1))/],
  ['shared.UI', /(?:@manatos\/shared-ui-(?:ejs|ng)|shared\.UI\.(?:EJS|NG)|ui\.(?:EJS1|NG1))/],
]) {
  test(`${workspace} scripts and production imports never depend on higher packages`, () => {
    const pkg = JSON.parse(contents(`${workspace}/package.json`));
    assert.doesNotMatch(JSON.stringify(pkg.scripts), forbidden, `${workspace} scripts`);
    assert.doesNotMatch(
      JSON.stringify({ ...pkg.dependencies, ...pkg.devDependencies }),
      forbidden,
      `${workspace} package dependencies`,
    );
    for (const name of sourceFiles(`${workspace}/src`)) {
      const code = contents(name);
      const imports = [
        ...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(|\bimport\s*)['"]([^'"]+)['"]/g),
      ];
      for (const match of imports) assert.doesNotMatch(match[1], forbidden, name);
    }
  });
}

test('shared tests never import or build higher-level workspaces', () => {
  const pkg = JSON.parse(contents('shared/package.json'));
  assert.doesNotMatch(JSON.stringify(pkg.scripts), /(?:shared\.UI|@manatos\/shared-ui)/);
  for (const name of sourceFiles('shared/test')) {
    const text = contents(name);
    assert.doesNotMatch(text, /(?:['"]@manatos\/shared-ui|['"]\.\.\/\.\.\/shared\.UI)/, name);
  }
});
