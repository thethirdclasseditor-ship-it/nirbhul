# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability, data leak, XSS issue, or authentication bypass, please do **not** open a public GitHub issue.

Email us directly with reproduction steps at **security@yourdomain.com** (update once your permanent domain is live). We will acknowledge reports within 48 hours and prioritize critical fixes.

## Architecture Security Guarantees
- Zero client-side admin PINs; all administrative operations enforce Supabase JWT RBAC + PostgreSQL Row Level Security (RLS).
- Zero client-trusted XP, coin, streak, or 1v1 battle score writes.
- Privacy-by-minimization aligned with Bangladesh Personal Data Protection Act, 2026 (no NID, phone number, or sensitive student PII collected).
