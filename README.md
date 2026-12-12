# Tourna — Global Arena

Unified sports, gaming, tournament, training and community competition ecosystem.
Initial market: Uganda and East Africa; designed for international scale.

> Working product name: **Global Arena** (subject to branding research).

## Status
**Stage 0 — Research and development foundation** (see `docs/product/STATUS.md`).

## Principles (from Master Blueprint v1.0)
1. Three layers: AI intelligence / deterministic competition engine / verification & governance.
2. AI never changes a confirmed score, invents an official result, or bypasses rules.
3. Games are data (profile + ruleset + scoring config), never hard-coded into tournaments.
4. Modular monolith first; extract services later.
5. Build tournament engine + scoring before social/AI/animation.
6. First release: Football, Chess, Dream League Soccer.

## Layout
See blueprint Part S; `docs/architecture/overview.md` explains each top-level folder.

## Getting started
```bash
cp .env.example .env
docker compose -f infrastructure/docker/docker-compose.yml up -d   # PostgreSQL + Redis
corepack enable && pnpm install
pnpm test
```
