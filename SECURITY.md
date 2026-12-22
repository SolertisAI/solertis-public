# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Solertis**, please report it **privately** using **GitHub Private Vulnerability Reporting** on this repository:

1. Go to the **Security** tab of this repository.
2. Click **Report a vulnerability**.
3. Provide a clear description, reproduction steps, and potential impact.

**Please do NOT open public issues, pull requests, or discussions for security vulnerabilities.**

## What to Expect

- We will acknowledge receipt as soon as possible.
- We will investigate, validate the impact, and coordinate a fix before public disclosure.
- Please avoid accessing, modifying, or deleting data that does not belong to you while testing.

## Scope Notes

- Never commit real API keys, service-role tokens, database passwords, or `.env` files.
- Always configure secrets exclusively through environment variables using `backend/.env.example` and `frontend/.env.example` as templates.
