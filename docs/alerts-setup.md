# Setting up push and scheduled allotment alerts

IPOLENS sends allotment alerts on two channels: the bell (in-app) and browser push.
The bell needs nothing extra. Push needs the setup below, and both need the alert job to run
on a schedule.

## 1. Run the alert job every 30 minutes

The allotment alerts run from GitHub Actions in `.github/workflows/scheduled-jobs.yml`.
`docs/operations.md` lists every scheduled job.

1. In Render: ipolens > Environment, make sure `CRON_SECRET` is set (any long random string).
2. In GitHub: repo > Settings > Secrets and variables > Actions, add the repository secret
   `CRON_SECRET` with the same value. The site's address is `APP_URL` at the top of the workflow file.
3. Actions tab > "Scheduled jobs" > Run workflow, and pick `allotment`. A green run whose log
   shows `HTTP 200` means it works. After that it runs on its own on the schedule
   (GitHub can start scheduled runs a few minutes late).

## 2. Browser push

The VAPID keys are already in `.env.local`. Copy the same three values
(`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) to Render if they
are not there. Then each user, signed in, opens Settings > Notifications (or Allotment Check > Alerts) and turns on push,
and allows notifications when the browser asks. On iPhone, push only works after adding the
site to the home screen.

## Checking it worked

Skipped and sent alerts are recorded in the `notification_log` table (one row per alert and
channel, with `status` SENT, SKIPPED or FAILED and the error text). An allotment-day alert
skipped because a channel was not set up is retried on later runs, until two days after the
allotment date.
