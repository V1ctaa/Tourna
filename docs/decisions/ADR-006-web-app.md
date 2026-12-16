# ADR-006 Web application shell (Stage 1)
Status: ACCEPTED (author decision, awaiting owner review).

- **Stack:** Next.js 15 (App Router) + React 19 + TypeScript, as the blueprint recommends. It lives in `apps/web` with its own `package.json` (install with `npm run web:install`).
- **Backend-for-frontend:** the browser never talks to the API and never sees the session token. Forms POST to Next.js route handlers, which call the API server-side and store the token in an **httpOnly, SameSite=Lax** cookie (`Secure` and the `__Host-` prefix in production). Page JavaScript therefore cannot steal a session even if an XSS bug appears.
- **No JavaScript required:** every flow is a plain HTML form with a redirect (post/redirect/get), so it works without client-side scripts and is testable over HTTP.
- **CSRF:** `SameSite=Lax` cookies plus a strict `Origin` check on every state-changing route (a missing or foreign Origin is refused).
- **Open redirects:** post-login destinations must be same-site relative paths.
- **Email verification links** open a page that changes nothing; the address is verified only when the person presses a button (mail scanners follow links).
- **One-time secrets:** MFA setup data and recovery codes travel in short-lived, path-scoped httpOnly cookies and are rendered once per server process (a page cannot delete cookies). If you run several web instances, the "shown once" rule is best-effort until this moves to server-side storage.
- **Navigation:** all 13 blueprint sections are shown; sections whose stage is unbuilt are **visibly disabled** (not links) with "Planned for Stage N". Small screens get a bottom navigation bar (CSS).
- **Client address:** the API rate-limits by client IP, so the web app forwards the visitor's address in `X-Forwarded-For`. Run the API with `ARENA_TRUST_PROXY=1` **only** behind a reverse proxy that overwrites that header, otherwise visitors can spoof it.
- **CSP is pragmatic, not strict:** Next.js needs inline scripts, so `script-src` allows `'unsafe-inline'`. A nonce-based CSP is a hardening task. Other headers: `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`.
- **Not verified here (no browser available in the build environment):** visual layout, the mobile bottom bar, colour contrast, keyboard focus order, screen-reader behaviour, and any client-side behaviour. Tests check what the server sends, cookies and redirects. A real-browser accessibility and visual review is still required.
- **Not built:** profile editing page, organisation member management UI, administrator screens, localisation.
