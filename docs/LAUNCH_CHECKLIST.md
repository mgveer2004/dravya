# Dravya — Pre-Launch Checklist (Deferred Items)

## Backend & Database (Resolve in Stage 5 / Stage 6 Before Pilot)
- [ ] **Employee DPDP Consent Audit (`Stage 5/6`):** Add `user_consents` table + `POST /api/me/consent` endpoint and sync `apps/mobile/src/session/dpdp-notice.ts` (`TODO(stage-4/5)`) to the server.
  - Enable + `FORCE ROW LEVEL SECURITY` on `user_consents` and re-run `pnpm --filter @dravya/api db:audit` so all tables maintain 100% RLS compliance.
- [ ] **Manager/Admin Password Reset (`Stage 5`):** Add `POST /api/users/:id/reset-password` (setting `must_change_password = true` and issuing a new temporary password) and wire it to the Web Dashboard Users page + Mobile "Forgot password?" guidance.
  - Enforce higher-rank authority rules and return `temporary_password` in the API response only when reset email delivery fails.
- [ ] **Chemist Visit 1–9 Seeds & Admin Data Quality Monitor (`Stage 6`):** Apply 4 Doctor question wording refinements, seed unified Chemist Visit 1–9 questions into `question_bank`, and build `GET /api/reports/data-quality` (read-only for CEO/Admin).

## Native Mobile Verification (Resolve Before Field Rollout)
- [ ] **Android Custom Dev Build:** Run `npx expo prebuild --platform android` and verify `FLAG_SECURE` (screenshot blocked), SQLCipher active, Always-On Location, and OEM Battery Settings intent on a physical Android phone.
- [ ] **iOS Custom Dev Build (EAS):** Run an EAS development build for iOS and verify `dravya-backup-exclusion` (`NSURLIsExcludedFromBackupKey`), screenshot DLP alert, and App Switcher blur overlay on a physical iPhone.
- [ ] **Full Monorepo Security Audit 2 (`Stage 6`):** Run `docs/SECURITY_AUDIT_PROMPT.md` across `@apps/api`, `@apps/web`, `@apps/mobile`, `@packages/shared`, and migrations.