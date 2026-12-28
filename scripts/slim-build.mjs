/**
 * Runs after `next build` (npm's postbuild) and does something only on Render, which uploads the whole
 * project folder and downloads it again every time a sleeping free service wakes up. Removes what
 * `next start` does not need: development packages, the build cache and native binaries for musl
 * (Alpine) Linux, which Render does not use. Render runs `npm ci` before each build, so nothing is lost.
 */
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

if (process.env.RENDER === 'true') {
  execSync('npm prune --omit=dev --no-audit --no-fund', { stdio: 'inherit' });
  rmSync('.next/cache', { recursive: true, force: true });
  for (const scope of ['node_modules/@next', 'node_modules/@img']) {
    if (!existsSync(scope)) continue;
    const names = readdirSync(scope);
    for (const name of names.filter((n) => n.includes('musl'))) {
      const glibc = name.replace('linuxmusl', 'linux').replace('-musl', '-gnu');
      if (names.includes(glibc)) rmSync(join(scope, name), { recursive: true, force: true });
    }
  }
  console.log('Removed development packages, build cache and unused native binaries.');
}
