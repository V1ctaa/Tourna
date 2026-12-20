# Privacy and data protection notes (Uganda first)

**Not legal advice.** This is an engineering inventory and a checklist built from the Data Protection and Privacy Act, 2019 (Uganda) and general good practice. Have a Ugandan data-protection lawyer review it before launch. The Act is administered by the Personal Data Protection Office (PDPO) at NITA-U.

## What the platform stores about a person
| Data | Why | Where | Visible to others? | Removed on account deletion |
|---|---|---|---|---|
| Email, password hash (scrypt) | sign-in, verification | users | no (admins see email) | email replaced, hash replaced |
| Display name, username, bio, city, country | profile | user_profiles | per the person's visibility setting (private by default) | erased / replaced |
| Date of birth, guardian email | age-appropriate protections, guardian consent | users | no | erased |
| Roles, organisation memberships | permissions | user_roles, organisation_members | members/organisers of the same organisation | ended |
| Sessions (device text, times), two-factor secret (encrypted), recovery codes (hashed) | security | user_sessions, user_mfa | no | erased |
| Activity/audit log (user id, action, time; email and IP only as hashes) | security, tamper-evidence, accountability | audit_events | administrators only | **kept**, pseudonymous |
| Tournament and match records the person took part in | competition history | tournament_participants, matches | per tournament | **kept**, no longer names the person |

## Rights and how the product supports them
- **Access / portability:** Privacy page, "Download my data" (JSON).
- **Erasure:** Privacy page, "Delete my account": identity erased, records kept pseudonymously, audit trail kept (needed for security and integrity). A person who is the only organiser or the only administrator must hand over first.
- **Correction:** Profile page.
- **Children (under 18):** a parent or guardian email is required; the account stays limited (private profile, no organiser roles, cannot create organisations) until the guardian approves by emailed link; a decline closes the account. The age of 18 and this approach are the author's decision, **to be confirmed by counsel** (the Act has specific rules on children's data).
- **Security:** encryption of two-factor secrets, hashed tokens, hash-chained audit log, rate limiting, mandatory two-factor for administrators.
- **Retention:** `npm run maintenance:cleanup` removes expired tokens, challenges, idempotency keys, old sessions and delivered mail on a schedule (run daily).

## Things the organisation (you) must still do
1. **Register with the PDPO** if the Act requires it for your activities, and appoint a data-protection officer if required. (Check whether registration applies to you as a processor of Ugandan residents' data, including if hosted abroad.)
2. **Publish a privacy notice and terms** (purpose, lawful basis, retention, rights, contact). None is written yet.
3. **Breach response:** be ready to notify the PDPO and affected people without undue delay (the Act sets the duty; confirm the exact timing with counsel). The audit log and `admin` tools help to scope an incident, but there is no incident runbook yet.
4. **Cross-border processing:** hosting, email and any analytics outside Uganda need a lawful transfer basis; decide the hosting region deliberately.
5. **Consent for marketing:** none is sent today (only transactional email); do not add marketing without a consent mechanism.
6. **Backups:** erased data may persist in backups until they expire; set a backup retention period and document it.
7. **Payments (Stage 11):** card/mobile-money data needs its own review; never store card numbers.
