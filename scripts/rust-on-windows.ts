// Prepares a PC without Visual Studio for the backend. Run it once: node scripts/rust-on-windows.ts
//
// The Rust toolchain for such PCs lacks the link to some parts of Windows that the backend uses. The linker can take
// the files of Windows itself, but only if it finds nothing else next to them, so this copies just these. The setting
// that points there is not committed, because the path differs on every computer.

import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const folder = resolve(import.meta.dirname, '..', '.cargo');
const libraries = join(folder, 'windows');
const system = join(process.env['SystemRoot'] ?? 'C:/Windows', 'System32');

mkdirSync(libraries, { recursive: true });
for (const name of ['advapi32.dll', 'bcrypt.dll', 'crypt32.dll', 'ncrypt.dll', 'secur32.dll']) {
  copyFileSync(join(system, name), join(libraries, name));
}
writeFileSync(
  join(folder, 'config.toml'),
  `[target.x86_64-pc-windows-gnullvm]\nrustflags = ["-L", "native=${libraries.replaceAll('\\', '/')}"]\n`,
);
console.log(`Rust now finds what it needs in ${folder}`);
