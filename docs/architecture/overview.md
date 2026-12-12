# Architecture overview
Modular monolith (NestJS) with 20 logical modules (blueprint §28.1), PostgreSQL, Redis, BullMQ, Socket.IO,
S3-compatible storage, provider-independent AI gateway, payment gateway abstraction.

Competition pipeline (§30): Tournament config → competition type / game profile / ruleset resolvers →
format generator → fixtures & brackets → scheduling → match execution → game scoring engine →
result validation → (dispute | standings & rankings) → progression → history & analytics.

Key rule: formats do not dictate game rules; game rules do not dictate formats. Connected by versioned contracts
in `packages/shared-types`.
