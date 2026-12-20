# Tournament API — Stage 27

Base path: `/api/v1/tournaments`.

## Public endpoints
- `GET /api/v1/tournaments?search=&limit=50` — public, non-draft competitions.
- `GET /api/v1/tournaments/:id` — public tournaments; private tournaments require an authenticated actor with `tournament.view_private` in the owning organisation (or platform `user.manage`).

## Authenticated endpoints
- `GET /api/v1/tournaments/mine` — tournaments in organisations where the actor holds organiser or tournament-supervisor role, plus platform administrators.
- `POST /api/v1/tournaments` — create a draft; requires `tournament.create` in `organisationId` (or platform `user.manage`). Strict body fields are defined by `parseTournament`.
- `PATCH /api/v1/tournaments/:id` — replace draft configuration; requires `tournament.manage`; organisation, status and identity remain protected by the service/database.
- `POST /api/v1/tournaments/:id/status` — body `{ "status": "..." }`; transitions are constrained by the database lifecycle. Publishing additionally requires `tournament.publish`.
- `POST /api/v1/tournaments/:id/registrations` — self-registration for an active account; guardian consent must not be pending/denied; registration window, status and capacity are enforced.
- `DELETE /api/v1/tournaments/:id/registrations/me` — withdraw own registration without deleting the participant record.

## Lifecycle
`draft → published → registration_open → registration_closed → running → completed`.
Allowed side transitions are defined in `scripts/migration/0005_tournaments.sql`: cancellation from pre-completion states, suspension from running, and resume from suspended. Illegal transitions are rejected.

## Current scope limits
This release does not implement team registration, invitation links, payments, prizes, fixture generation, scheduling, referee allocation, game-specific scoring configuration, evidence uploads or live scoring. Tournament formats are accepted as configuration, but selecting a format does not itself generate fixtures. Do not advertise these capabilities as available.
