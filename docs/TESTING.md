# How to test everything built so far

There are three ways, from easiest to most thorough. You do not need to do all three.

## 1. Let GitHub run the automatic tests for you (easiest, nothing to install)
1. Commit and push the repository (as you have been doing).
2. Open the repository on github.com and click the **Actions** tab, then the newest run called **ci**.
3. You should see three jobs, and a green tick on each:
   - **unit**: checks the data files and runs the fast tests.
   - **database**: runs the database, API, email, idempotency, rate-limit (with Redis) and local-tooling tests.
   - **web**: type-checks the web app and runs the browser-style web tests.
4. A red cross means something failed. Click the job, then the red step, and **copy the last 30 lines to me**. This is the most useful thing you can send.

Be aware: this CI file has never been run on GitHub before. If the very first run fails on something that looks like set-up (not a test), that is a mistake in my CI file, not in your code. Send me the log and I will fix it.

## 2. Run the automatic tests on your own computer
These scripts are written for Linux/macOS (bash). **On Windows, use WSL2 (Ubuntu)**: open "Ubuntu" from the Start menu, and work inside it.

One-time setup on Ubuntu/WSL:
```
sudo apt-get update
sudo apt-get install -y postgresql postgresql-contrib redis-server
sudo service postgresql start
sudo service redis-server start
sudo -u postgres createuser -s $USER          # lets your login create test databases
```
(You also need Node 22.18+: see nodejs.org, or `nvm install 22`.)

Then, in the repository folder:
```
npm install
npm run web:install
npm run check          # data/research/roadmap checks
npm test               # fast tests
npm run test:db        # database, API, email, idempotency, Redis, local tooling
npm run test:web       # web app end-to-end tests
```
What a good result looks like:
| Command | You should see |
|---|---|
| `npm run check` | `catalogue OK`, `knowledge OK`, `profiles OK`, `roadmap data OK` (the "ORDER NOTES" lines about waivers are expected until you approve them) |
| `npm test` | `# fail 0`. About 106 pass; **13 skipped is normal** (those run inside `test:db`) |
| `npm run test:db` | several `ALL ... PASSED` lines and `# fail 0` for each part; the API part shows about 76 tests |
| `npm run test:web` | `# tests 31`, `# fail 0` |

If a command prints `# fail` followed by a number above 0, or the word `FAIL`, copy that part of the output to me.

## 3. Try it yourself like a user (no coding)
Follow **`docs/REVIEW-WEB.md`** (about 10 minutes to start, then a checklist). It covers registration, email verification, two-factor sign-in, profile, organisations and members, the menu, phone layout, zoom, keyboard use and dark mode.

Extra things you can try beyond the web pages:

**See real emails without paying for a provider.** Run MailHog (a fake mailbox): `docker run -p 1025:1025 -p 8025:8025 mailhog/mailhog`. Then in a terminal:
```
ARENA_SMTP_HOST=localhost ARENA_SMTP_PORT=1025 ARENA_MAIL_FROM="Global Arena <no-reply@arena.test>" npm run mail:worker -- --once
```
Register an account in the web app first, run the command, and open http://localhost:8025: the verification email is there.
(Windows PowerShell: set each variable with `$env:NAME="value"` on its own line first.)

**Check that the rate limit works across two servers** (needs Redis from `docker compose -f infrastructure/docker/docker-compose.yml up -d`): start two API servers with the same Redis,
`ARENA_REDIS_URL=redis://localhost:6379 PORT=3000 npm run start:api` and, in another terminal, `... PORT=3002 npm run start:api`.
Then try 5 wrong passwords against `/api/v1/auth/login`, some on port 3000 and some on 3002; the next attempt on either returns "Too many attempts" (HTTP 429).

**Talk to the API directly** (with `npm run dev` running):
```
curl -s localhost:3000/api/v1/auth/login -H "content-type: application/json" -d '{"email":"demo@example.com","password":"Demo-Password-123"}'
```
This returns a token. Use it with `-H "authorization: Bearer <token>"` on `localhost:3000/api/v1/users/me`.

## What the tests do NOT prove (so you know what is still unchecked)
- **How the pages look and feel.** No browser was available to me. Only you can judge layout, mobile, contrast and keyboard use.
- **Real email delivery.** Tests use a fake SMTP server. A real provider, sender-domain records and spam placement are untested.
- **Independent review.** Everything was written and tested by me. The blueprint requires a second reviewer before any stage counts as verified.
- **Real-world load and security testing.** No penetration test, load test or legal review (for example Uganda's data-protection rules).
- **Most game rules.** Only football, chess and DLS were researched, and only partly.

## Sending me results
For a failing test: the command you ran, the last 30 lines of output, your operating system. For a problem in the web app: the page address, what you did, what you expected, what happened, and a screenshot if you can.
