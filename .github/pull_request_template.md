## What and why

<!-- What changes for users, and why. Link the issue or plan phase. -->

## How it was checked

- [ ] `npx tsc --noEmit` and `npm test` pass
- [ ] `npm run build` passes
- [ ] `npm run test:e2e` passes (or not affected)
- [ ] Checked in the browser (pages, mobile width) when the UI changed

## Risk checklist

- [ ] New API routes call `getAuthenticatedUser` / `requireAdmin` / `isCronRequest` as needed and are listed in `tests/routeAccessMatrix.test.ts`
- [ ] Inputs are validated (zod) and user-owned data is scoped to the signed-in user
- [ ] No secrets, PANs or personal data in code, logs, fixtures or screenshots
- [ ] New tables: migration in `drizzle/` with row-level security on and no `anon`/`authenticated` access
- [ ] New environment variables added to `.env.example` and the README table
- [ ] Numbers shown to users come from a real source with a time, or are labelled as estimates

## Deployment notes

<!-- Migrations to apply, environment variables to set, cron or provider changes. Write "None" if none. -->
