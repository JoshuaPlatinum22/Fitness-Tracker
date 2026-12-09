# QuokkaFit

A free tracker for your weight, body measurements and workouts, with no ads and no tracking. You don't need an account: everything is saved in your own browser unless you choose to sync it with an account or a sync code.

## Features

- **Profiles**: everyone sharing a phone or computer gets their own profile, with a name and avatar. Each profile keeps its own weigh-ins, measurements, workouts, units and goal. Switch profiles from the button at the top. Adding sex and birth date to a profile shows an estimated resting calorie burn.
- **Weight log**: one entry per day, with optional notes. Charts show your raw weigh-ins plus a 7-day average, so day-to-day swings matter less.
- **Body measurements**: neck, shoulders, chest, waist, belly, hips, arms, forearm, thighs, calf and body-fat %. Fill in only what you measured.
- **Workouts**: mix strength and cardio in one session. Strength exercises take sets, reps and weight. Cardio (running, cycling, rowing and more) takes time, plus optional distance and calories, and pace is worked out for you. Exercise names autocomplete, and each exercise shows what you did last time. Leave the weight empty for bodyweight moves. **Repeat** loads a past workout so you only change the numbers.
- **Templates & weekly plan**: build a workout once and tap **💾 Save as template**. Next time, start it with one tap from **Start a workout**: exercises and set counts are filled in, and the weights come from the "when to go up" suggestions. Tap the days under a template (Mo–Su) to turn your templates into a weekly plan. On a planned day the Overview shows "Today: Push day" with a **Start** button.
- **When to go up in weight**: uses double progression. Each strength exercise has a rep range, 8–12 by default and changeable per exercise. Hit the top of the range on every set and the app suggests going up: +5 kg for squats and deadlifts, +2.5 kg for presses and rows, +2 kg for curls, raises and dumbbell moves (or 10/5/5 lb). Otherwise it suggests one more rep per set at the same weight. If you're under the range two sessions in a row, it suggests dropping about 10%. Suggestions show while logging, with a **Use** button that fills in the sets, on the exercise progress card, and on the Overview as "Ready to go up".
- **Rest timer**: tap ✓ next to a set when you finish it and a countdown starts at the bottom of the screen. Use ±15s to adjust it or Skip to end it. When rest is over it beeps and vibrates (vibration only works on Android phones). In Settings you can choose the default rest (30 s to 5 min), turn the sound or vibration off, and keep the screen on while resting. Phones pause web apps when the screen locks. The timer survives a page reload.
- **Personal records**: the app spots when you beat your own best (heaviest weight, best set, most reps, longest run, fastest pace). Saving a workout with a new best shows "🏆 New best: Bench press 70 kg × 8". Records are marked in your workout history too.
- **Streaks**: set a weekly workout goal (1–7 workouts) in Settings. Every week you hit it adds to your 🔥 streak, which shows on the Overview along with what's left this week.
- **Weekly summary**: the Overview compares this week with last week: average weight, workouts, total weight lifted, cardio minutes and records.
- **Reminders**: pick weigh-in and training days in Settings. On those days the Overview reminds you until you've logged. **Add reminders to my calendar** downloads a calendar file, so your phone's calendar alerts you even when the app is closed.
- **Exercise progress**: strength exercises chart the heaviest weight per session (or most reps for bodyweight moves) and show personal bests and an estimated one-rep max. Cardio charts distance or time per session and shows totals, your longest session and your best pace.
- **Overview**: current weight, total change, change over the last 30 days with a per-week rate, progress toward your goal, BMI and waist-to-height ratio.
- **Goals**: works for losing or gaining weight. Green always means "towards your goal".
- **Units**: kg or lb, cm or in. You can switch any time without losing precision, because values are stored in metric.
- **Backups**: download a `.json` backup of a profile. Restore it into a profile, or import it as a new profile on another device, or export your body stats and workouts as `.csv` files to open in Excel or Google Sheets.
- **Accounts** (optional, per profile): **Settings → Account** to create an account with email and password, or log in. Each person's data is saved to their account and syncs automatically to every phone or computer they log in on, with changes from several devices merged. Each profile on a shared device can log in to its own account. You can change your password, log out on all devices, or delete your account and its data. Password reset by email works once an email service is set up (see below). The app still works offline and without an account.
- **Sync codes** (the older way, used when the server has no database): a private 20-character code that syncs a profile end-to-end encrypted, without an account.
- **Works offline** and can be installed to your phone's home screen (PWA).

## How to use it

It's a plain static website: `index.html`, `styles.css` and `app.js`. There's no build step.

- **On a computer:** open `index.html` in your browser. For offline/install support, serve the folder instead, for example with `python3 -m http.server`, then open http://localhost:8000.
- **On your phone:** host the folder anywhere that serves static files. Free options include GitHub Pages, Netlify and Cloudflare Pages. Open the link, then choose **Add to Home Screen**. (Sync needs the small server below. Everything else works on any static host.)
- **With accounts:** run `npm install` and `npm start` (Node 18+). The server serves the app and the account API.

## Server setup

| Variable | What it does |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. Turns accounts on. Tables are created automatically. On Railway: `${{Postgres.DATABASE_URL}}`. |
| `RESEND_API_KEY`, `MAIL_FROM` | Optional. Turns on password reset by email via [Resend](https://resend.com), e.g. `MAIL_FROM="QuokkaFit <noreply@quokkafit.com>"`. |
| `PUBLIC_URL` | Optional. The app's address, used in reset emails. Defaults to the Railway domain. |
| `DATA_DIR` | Where sync-code data and visit totals are kept (defaults to the Railway volume, or `.data/`). |
| `LEGAL_NAME`, `LEGAL_EMAIL`, `LEGAL_COUNTRY` | Who runs the site, shown on the legal pages (privacy policy, terms, etc.). Until set, those pages show a highlighted "not set yet" placeholder. |
| `LEGAL_ADDRESS` | Optional. Postal address for the Legal & contact page (required for businesses in some countries, e.g. Germany). |
| `STATS_KEY` | Optional, at least 16 characters. Lets the owner read daily visit totals: `curl -H "Authorization: Bearer $STATS_KEY" https://…/api/visits`. |

How accounts are protected: passwords are hashed with scrypt, sessions are random tokens of which only a hash is stored, login and sign-up are rate limited, error messages don't reveal whether an email has an account, and changing or resetting a password logs out other devices. The account data itself is stored readable on the server, so the server owner can see it (sync codes, by contrast, are end-to-end encrypted).

## Legal pages & privacy

The server serves `/privacy`, `/terms`, `/cookies`, `/refunds`, `/accessibility` and `/legal` from `legal/` (a shared layout plus one body file each), filling in the `LEGAL_*` variables. They are templates written for this app: have them checked by a lawyer for your country before relying on them.

- **No cookies.** Data is kept in local storage (listed in the cookie policy).
- **Privacy banner** with equally weighted Accept / Decline. Accept turns on an anonymous once-a-day visit count (no IP, ID or cookie is stored: the server only keeps a daily total). Global Privacy Control is treated as Decline. Changeable in Settings → Privacy & legal.
- **Consent on sign-up.** Creating an account needs a ticked box agreeing to the Terms and Privacy Policy and giving explicit consent to store health data (GDPR art. 9). The time and policy version are recorded. When the policy version (`CONSENT_VERSION` in `accounts.js`) changes, existing accounts are asked to agree again, and syncing pauses until they do.

> Your data lives in the browser you use. Clearing that browser's site data deletes it, so use **Settings → Download backup** now and then.
