// Fails if a CI action or container image is not pinned to an exact hash. A tag can be moved to
// point at different code; a hash cannot.

import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILES = ['.github/**/*.{yml,yaml}', 'infrastructure/**/*.{yml,yaml}'];

const REFERENCE = /^\s*(?:-\s+)?(uses|image|container):\s*['"]?([^\s'"#]+)/;
const COMMIT = /@[0-9a-f]{40}$/;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** Returns every action and image in a YAML file that is not pinned, with its line number. */
export function findUnpinned(yaml: string): { line: number; reference: string }[] {
  return yaml.split('\n').flatMap((text, index) => {
    const [, key, reference] = REFERENCE.exec(text) ?? [];
    if (reference === undefined || reference.startsWith('./')) return [];

    const isImage = key !== 'uses' || reference.startsWith('docker://');
    return (isImage ? DIGEST : COMMIT).test(reference) ? [] : [{ line: index + 1, reference }];
  });
}

function main(): void {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = globSync(FILES, { cwd: root });
  if (files.length === 0) throw new Error('Found no files to check');

  const problems: string[] = [];
  for (const file of files) {
    for (const { line, reference } of findUnpinned(readFileSync(join(root, file), 'utf8'))) {
      problems.push(`${file}:${String(line)} ${reference} is not pinned to a hash`);
    }
  }

  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
    return;
  }
  console.log(`Every action and image in ${String(files.length)} files is pinned to a hash.`);
}

if (import.meta.main) main();
