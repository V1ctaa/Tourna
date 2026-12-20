# ADR-009 Stage 1 completion decisions
Status: ACCEPTED (decided by the author under the owner's standing instruction to decide and proceed).

1. **Administrators need two-factor.** The `platform_admin` role is inert for anyone without confirmed two-factor (enforced inside the permission check, so no code path can forget it). The first administrator created by `npm run admin:create` has a verified email and enrols two-factor at first sign-in.
2. **Guardian consent for under-18s** (age of majority in Uganda is 18). Guardian email required at registration (must differ from the child's); emailed approve/decline link valid 7 days, single use; until approved the account is limited; declined = account suspended and cannot be reactivated by an administrator. Legal confirmation is OPEN (see docs/PRIVACY.md).
3. **Account deletion anonymises, it does not delete rows**: history stays coherent, the audit trail stays, personal fields and credentials are erased, the email and username become reusable. Blocked while the person is the only organiser of an organisation or the only administrator.
4. **Data export** is JSON, own data only, without secrets.
5. **Key rotation:** `ARENA_MFA_KEYS="v2:<new>,v1:<old>"`, then `npm run admin:rotate-mfa-key`; the script never prints secrets and reports unreadable rows.
6. **Retention** by a daily `maintenance:cleanup` job.
7. **Administrator screens** (users: search/suspend/reactivate with a mandatory reason, organisations: verify, audit log) are for platform administrators only; suspending revokes sessions immediately; nobody can suspend themselves.
