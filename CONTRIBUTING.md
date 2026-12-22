# Contributing to Solertis

Thank you for your interest in contributing to **Solertis**.

## Local Setup

1. Fork and clone the repository.
2. Copy the environment templates (never commit real `.env` files):
   ```bash
   cp backend/.env.example backend/.env
   cp frontend/.env.example frontend/.env.local
   ```
3. Install dependencies and start both services:
   ```bash
   # Terminal 1 — Backend
   cd backend && npm install && npm run dev

   # Terminal 2 — Frontend
   cd frontend && npm install && npm run dev
   ```

## Before Opening a Pull Request

Make sure the following checks pass:

```bash
# Backend unit tests (Jest)
cd backend && npm test

# Frontend typecheck
cd frontend && npx tsc --noEmit
```

## Commit Convention

We follow [Conventional Commits](https://www.conventionalcommits.org/):
- `feat(<scope>): ...` — new feature
- `fix(<scope>): ...` — bug fix
- `refactor(<scope>): ...` — code change without behavior change
- `chore(<scope>): ...` — maintenance, configs, dependencies
- `docs(<scope>): ...` — documentation only
- `test(<scope>): ...` — adding or updating tests

## Pull Request Workflow

1. Create a branch from `main` (e.g., `feat/my-change`).
2. Keep PRs focused and small; include tests for new behavior or bug fixes.
3. Never include real credentials, personal paths, or production identifiers.
4. Reference the related issue or architecture doc under `docs/general/` when applicable.
