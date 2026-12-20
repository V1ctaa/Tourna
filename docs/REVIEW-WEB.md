# How to review the web app on your own computer

You do not need to understand the code to review this. You need to run it, click through it like a user, and tell me what is wrong,
confusing or ugly. I could not look at the pages myself (no browser in my environment), so your eyes matter.

## What you need
- **Node.js 22.18 or newer.** Check with `node -v`. If it is older, install the LTS from nodejs.org.
- **A PostgreSQL database.** The easiest way is **Docker Desktop** (docker.com). If you cannot use Docker, see "Without Docker" below.
- This repository with all the zips applied (the same folder you have been committing to).

## One-time setup (about 10 minutes)
Open a terminal in the repository folder, then:

1. `npm install`
2. Start the database: `docker compose -f infrastructure/docker/docker-compose.yml up -d`  (wait about 10 seconds)
3. Create the tables and demo accounts: `npm run dev:setup`
   You should see lines like `applied 0001_identity.sql` and then the list of demo accounts.

## Start the app (every time)
`npm run dev`

The first start takes up to a minute (it installs the web packages and builds). When you see
`Open http://localhost:3001 in your browser`, open that address.
Stop everything with **Ctrl+C** in the terminal.

## Demo accounts (password for all: `Demo-Password-123`)
| Email | What it is |
|---|---|
| demo@example.com | Organiser of "Demo Chess Club", email verified |
| player@example.com | Ordinary player, email verified |
| newcomer@example.com | Email NOT verified (to see the prompts) |
| admin@example.com | Platform administrator |

## Emails
No email service is connected yet, so nothing is really sent. To read the "verify your email" message:
open a **second terminal** in the same folder and run `npm run dev:mail`. It prints the link; paste it into your browser.

## Things to try (tick them off)
**Accounts**
- [ ] Register a new account (use a real-looking email). Do the form errors make sense? Try a short password and a username with spaces.
- [ ] Run `npm run dev:mail`, open the verification link, press the button. Does the dashboard confirm it?
- [ ] Sign out and sign in again. Try a wrong password. Is the message clear?

**Two-factor authentication** (needs an authenticator app on your phone: Google Authenticator, Microsoft Authenticator or Authy)
- [ ] Security → set up two-factor, scan the QR code, enter the 6-digit code.
- [ ] Write down or screenshot the recovery codes. They appear only once: reload the page and check they are gone.
- [ ] Sign out, sign in, and complete the code step. Then try signing in with a recovery code instead.
- [ ] Turn two-factor off again (needs your password and a code).

**Profile and organisations**
- [ ] Profile → change your display name, username, city, visibility. Does the dashboard update?
- [ ] Sign in as demo@example.com → Organisations → create a new organisation.
- [ ] Open "Demo Chess Club" → Manage members → add `demo_player` by username. Give the player a role, then remove the role, then remove the member.
- [ ] Try to remove yourself as the only organiser. Is the explanation clear?
- [ ] Sign in as player@example.com and try to open the members page of the Demo Chess Club. You should be told you cannot.

**Under-18 and guardian approval** (new)
- [ ] Register with a date of birth under 18 and a different guardian email. The dashboard shows "Waiting for your parent or guardian".
- [ ] `npm run dev:mail` now also lists the guardian's email. Open the link, check you see the young person's name, press Approve (or Decline in a second test account). Does the child's dashboard change?

**Privacy** (new)
- [ ] Privacy page: download your data (open the JSON file: is it understandable? any secrets?). Delete a test account: does sign-in stop working?

**Administrator tools** (new): sign in as `admin@example.com`; the first `npm run dev:setup` prints the admin's authenticator key and recovery codes once (use a recovery code at the code step, or add the key to your authenticator).
- [ ] Dashboard shows "Open administrator tools". Users: search, suspend a test user with a reason, see them blocked, reactivate.
- [ ] Organisations: verify one. Audit log: filter by `admin.suspend`.
- [ ] Sign in as `demo@example.com` and open /admin: you should be told you need to be an administrator.

**Menu**
- [ ] Are the 13 menu sections visible? The unbuilt ones should look greyed out and not be clickable. Is that obvious, or confusing?

## Look and feel checks
- [ ] **Phone size:** press F12, then Ctrl+Shift+M (Cmd+Shift+M on Mac) for the device toolbar. The menu should move to a bar at the bottom. Is it usable? Does anything overflow?
- [ ] **Zoom:** press Ctrl and + until 200%. Is everything still readable and reachable?
- [ ] **Keyboard only:** put the mouse away. Press Tab repeatedly. Can you reach every link and button? Is it always clear where you are? Does the first Tab offer "Skip to content"?
- [ ] **Dark mode:** switch your operating system to dark mode. Is all text readable?
- [ ] **Colours:** is any text hard to read (grey on white, buttons, error messages)?
- [ ] **Wording:** anything confusing, too technical, or just wrong?

## How to tell me what you found
For each problem, one short note is enough:
1. Which page (the address bar shows it)
2. What you did
3. What you expected
4. What happened (a screenshot helps a lot)
5. Your device and browser (for example "Windows 11, Chrome")

## Starting over / troubleshooting
- **Reset all data:** `npm run dev:reset` (deletes everything in the development database and recreates the demo accounts).
- **"Cannot connect to PostgreSQL":** the database is not running. Run the `docker compose ... up -d` command again and wait 10 seconds.
- **"Address already in use" (port 3000 or 3001):** something else is using it. Close it, or choose other ports.
  Mac/Linux: `API_PORT=3010 WEB_PORT=3011 npm run dev`   Windows PowerShell: `$env:API_PORT=3010; $env:WEB_PORT=3011; npm run dev`
  (then open the new web port).
- **A page shows an error or looks broken:** press Ctrl+Shift+R (hard refresh). The first visit to each page in development mode is slower because it compiles.
- **Code from the authenticator app is rejected:** your phone's clock must be right (set it to automatic time).
- **Two-factor key:** the first `npm run dev` creates a development-only key in `.env.local`. This file is not committed. Real deployments need their own key (see `docs/decisions/ADR-005-two-factor-authentication.md`).

## Without Docker
Install PostgreSQL 16 from postgresql.org, then in its SQL shell (psql):
`CREATE USER arena WITH SUPERUSER PASSWORD 'arena';`  and  `CREATE DATABASE arena OWNER arena;`
(`SUPERUSER` is acceptable for a throwaway development database; the migrations need to create two extensions.)
Then continue from "Create the tables and demo accounts" above.
