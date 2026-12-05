# Setting up WhatsApp, push and scheduled allotment alerts

IPOLENS sends allotment alerts on three channels: the bell (in-app), browser push and WhatsApp.
The bell needs nothing extra. Push and WhatsApp need the setup below, and all three need the
alert job to run on a schedule.

## 1. Run the alert job every 30 minutes (Vercel Hobby)

Vercel's free plan runs cron jobs at most once a day, so the frequent jobs, including the
allotment alerts every 30 minutes, run from GitHub Actions in `.github/workflows/scheduled-jobs.yml`.
`docs/operations.md` lists every scheduled job.

1. In Vercel: Project > Settings > Environment Variables, make sure `CRON_SECRET` is set
   (any long random string). Redeploy if you add it.
2. In GitHub: repo > Settings > Secrets and variables > Actions > New repository secret:
   - `APP_URL`: your deployed address, for example `https://ipolens.vercel.app`
   - `CRON_SECRET`: the same value as in Vercel
3. Actions tab > "Scheduled jobs" > Run workflow, and pick `allotment`. A green run whose log
   shows `HTTP 200` means it works. After that it runs on its own on the schedule
   (GitHub can start scheduled runs a few minutes late).

## 2. WhatsApp through Twilio

### Test today with the free sandbox

1. Sign up at twilio.com (free trial). Verify your own mobile number when asked.
2. Console > Messaging > Try it out > Send a WhatsApp message. Twilio shows a sandbox number
   (usually +1 415 523 8886) and a code like `join bright-tiger`.
3. From your phone, send that `join ...` message to the sandbox number on WhatsApp.
4. Console home page: copy the **Account SID** and **Auth Token**.
5. Add these lines to `.env.local` (and to Vercel's environment variables):

   ```
   TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   TWILIO_AUTH_TOKEN=your-auth-token
   TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
   ```

6. Send yourself a test: `npm run whatsapp:test -- 9876543210` (your number).
7. Restart `npm run dev` so the app picks up the new settings.

Sandbox limits: only phones that sent the `join` message receive messages, and the app sends
plain text, which WhatsApp only delivers within 24 hours of that phone last messaging the
sandbox. Good for testing, not for real users.

### Go live (real users)

1. Twilio Console > Messaging > Senders > WhatsApp senders: register your own number and
   connect a Meta (Facebook) Business account. Meta reviews the business; this can take days.
2. Content Template Builder: create four templates (category: Utility) and submit them for
   WhatsApp approval. The app fills these variables:

   | Env variable | Suggested text |
   |---|---|
   | `TWILIO_TEMPLATE_ALLOTMENT_OUT_SID` | Allotment results for {{1}} are due today. Check on {{2}}: {{3}} |
   | `TWILIO_TEMPLATE_LINK_LIVE_SID` | {{2}} has opened allotment results for {{1}}. Check here: {{3}} |
   | `TWILIO_TEMPLATE_ALLOTTED_SID` | {{1}} was allotted {{3}} shares of {{2}}. Refund due: Rs {{4}}. |
   | `TWILIO_TEMPLATE_NOT_ALLOTTED_SID` | {{1}} did not get an allotment in {{2}}. The blocked amount will be released. |

   Variables sent: alerts about an IPO use {{1}} company, {{2}} registrar, {{3}} registrar link;
   result alerts use {{1}} holder name, {{2}} company, {{3}} shares, {{4}} refund amount.
3. Put each approved template's `HX...` SID in the matching variable, and set
   `TWILIO_WHATSAPP_FROM=whatsapp:+91XXXXXXXXXX` (your approved sender). Update Vercel too.

Users turn WhatsApp on in Settings > Notifications, or Allotment Check > Alerts (mobile number and switch).

## 3. Browser push

The VAPID keys are already in `.env.local`. Copy the same three values
(`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) to Vercel if they
are not there. Then each user, signed in, opens Settings > Notifications (or Allotment Check > Alerts) and turns on push,
and allows notifications when the browser asks. On iPhone, push only works after adding the
site to the home screen.

## Checking it worked

Skipped and sent alerts are recorded in the `notification_log` table (one row per alert and
channel, with `status` SENT, SKIPPED or FAILED and the error text). An allotment-day alert
skipped because a channel was not set up is retried on later runs, until two days after the
allotment date.
