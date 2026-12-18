/**
 * Isolated Round 5 proof. The disposable checkout changes only its owning
 * subsystem's metadata; the production catalogue is never modified.
 * Run from an installed repository: node test/round5/run-proof.mjs
 */
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const stage = await mkdtemp(join(root, '.round5-proof-'));
const targetRel = 'shared/src/metadata/subsystems/platforms/protocrm/applications-objects.ts';
const fixtureRel = 'shared/src/metadata/subsystems/platforms/protocrm/round5-proof-object.ts';

function run(program, args) {
  const child = spawnSync(program, args, {
    cwd: stage,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`Round 5 proof failed: ${program} ${args.join(' ')}`);
  }
}

try {
  // Existing dependency packages resolve from the original repository root.
  for (const folder of ['shared', 'shared.UI', 'api', 'test/round5']) {
    await mkdir(dirname(join(stage, folder)), { recursive: true });
    await cp(join(root, folder), join(stage, folder), {
      recursive: true,
      filter: (path) => !['dist', 'node_modules'].includes(basename(path)),
    });
  }
  await cp(join(root, 'package.json'), join(stage, 'package.json'));

  await mkdir(join(stage, 'node_modules', '@manatos'), { recursive: true });
  await symlink(
    join(stage, 'shared'),
    join(stage, 'node_modules', '@manatos', 'shared'),
    'junction',
  );
  await symlink(
    join(stage, 'shared.UI'),
    join(stage, 'node_modules', '@manatos', 'shared-ui'),
    'junction',
  );

  const file = join(stage, targetRel);
  const original = await readFile(file, 'utf8');
  const anchor =
    "import { sysBOApplicationsUIMetadata } from '../../../ui/platforms/protocrm/applications/ui-applications.js';";
  const row =
    "  { kind: 'entity' as const, metadata: sysBOApplicationsMetadata, uiMetadata: sysBOApplicationsUIMetadata },";
  if (original.split(anchor).length !== 2 || original.split(row).length !== 2) {
    throw new Error('Round 5 fixture insertion no longer matches canonical metadata.');
  }
  const changed = original
    .replace(
      anchor,
      `${anchor}\nimport { round5ProofMetadata, round5ProofUIMetadata } from './round5-proof-object.js';`,
    )
    .replace(
      row,
      `${row}\n  { kind: 'entity' as const, metadata: round5ProofMetadata, uiMetadata: round5ProofUIMetadata },`,
    );
  await writeFile(file, changed);
  await cp(join(stage, 'test/round5/fixture/round5-proof-object.ts'), join(stage, fixtureRel));

  const compiler = join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
  );
  const tsc = existsSync(compiler) ? compiler : 'tsc';
  for (const folder of ['shared', 'shared.UI', 'api']) {
    run(tsc, ['-p', `${folder}/tsconfig.json`, '--pretty', 'false']);
  }
  run(process.execPath, ['--test', 'test/round5/metadata-only.contract.mjs']);
} finally {
  await rm(stage, { recursive: true, force: true });
}
