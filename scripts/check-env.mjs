/**
 * Checks production environment variables before a deployment; exits 1 when one would break the
 * app. Prints names and problems, never values.
 *
 *   node --env-file=.env.production.local scripts/check-env.mjs   (or: npm run env:check)
 */
import path from 'node:path';
import { runnerImport } from 'vite';

const root = path.resolve(import.meta.dirname, '..');
const { module } = await runnerImport(path.join(root, 'src/lib/env.ts'), {
  root,
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { '@': path.join(root, 'src') } },
});
const { errors, warnings } = module.checkEnv({ ...process.env, NODE_ENV: 'production' });
for (const warning of warnings) console.warn(`warning: ${warning}`);
for (const error of errors) console.error(`error: ${error}`);
if (errors.length > 0) process.exitCode = 1;
else console.log('Environment OK.');
