# JobHunt — Account Handling (Login / Signup / Verification Codes)

- **Date:** 2026-04-20
- **Status:** Approved
- **Follows:** [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md)

## Overview

Many ATS sites (Workday, Lever's "Candidate Portal", most company career sites) require the user to sign in or create an account before they can submit an application. Some then send a 6-digit email / SMS verification code. Today JobHunt hits these walls and gives up. This feature lets JobHunt classify what kind of page it's on, then drive login / signup / code-entry to completion — pausing for human input only where the user must supply something JobHunt cannot (a password the first time, or a code that was sent out-of-band).

## Goals

1. When `applyToJob` reaches a page that isn't an application form, detect it and route to the right handler.
2. **Login:** prompt the user for credentials via an in-app modal, fill + submit, store credentials in Keychain for next time on the same domain.
3. **Signup:** generate a strong password, fill the signup form, submit, store credentials in Keychain, show the user the new credentials after success.
4. **Verification code:** pause and emit a `needs_code` progress event; the renderer shows a modal where the user types the code; JobHunt types it and continues.
5. After any of the above, re-classify the resulting page and continue. Supports login → MFA code → application form chains.

## Non-goals (v1)

- Multi-account-per-domain support. One stored credential per domain.
- CAPTCHA solving. If a CAPTCHA appears, pause and surface the Playwright window (opt-in with `JOBHUNT_HEADFUL=1`) so the user can solve it, then the flow resumes.
- SSO with external providers (Google Sign-In / Apple Sign-In buttons) — if the page only offers SSO, JobHunt bails with a clear message.
- Password rotation or "forgot password" flows.

## Decisions (user-approved)

1. **Credential storage:** Always save in Electron `safeStorage` (macOS Keychain on Mac). Per domain. Transparent to the user.
2. **Signup password:** JobHunt generates a strong random password. After submit, the UI surfaces the credentials so the user can save to their password manager.
3. **Verification codes:** Pause the flow, emit `needs_code`, modal for user input, resume.

## User flow

### First time on example.com

1. User pastes URL → Apply.
2. Apply runs extract + tailor + PDF (as today).
3. Apply navigates to the form page. Classifier says: **login page**.
4. Progress event `needs_login` fires. UI shows "Sign in to example.com" modal.
5. User types email + password → submit.
6. JobHunt stores creds in safeStorage (keyed by domain + email).
7. JobHunt fills and clicks sign-in.
8. New page loads. Re-classify:
   - **Code page** → `needs_code` modal → user types code → continue.
   - **Form page** → normal fill_form flow.
   - **Login failed** → show error, re-prompt.
9. Eventually reach application form → fill_form → review panel (as today).

### Returning to example.com

1. Same URL, new job. Apply navigates, classifier says login page.
2. JobHunt reads creds from safeStorage, auto-fills, submits. No modal.
3. Continues through any code step or straight to form.

### Signup flow

1. Classifier sees a registration page (fields include "confirm password", URL has `/register` or `/signup`, button says "Create account").
2. JobHunt generates a 24-char random password.
3. UI shows "Create a new account on example.com" modal with the generated password pre-filled and read-only, email auto-filled from profile. User can edit the password if they want, clicks "Create".
4. JobHunt fills + submits. Stores creds. Shows a "Saved — here's your password" toast after success.
5. If a verification code step follows, `needs_code` modal.

## Architecture

```
apps/main/src/
├── agent/
│   ├── tools/
│   │   ├── classify-page.ts       # NEW — Claude-based page classifier
│   │   └── fill-form.ts           # existing; no change
│   └── json.ts                    # existing
├── flows/
│   ├── apply-to-job.ts            # MODIFY — insert a classify-and-dispatch loop
│   ├── handle-login.ts            # NEW
│   ├── handle-signup.ts           # NEW
│   └── handle-code.ts             # NEW
├── credentials/
│   ├── vault.ts                   # NEW — safeStorage-backed secret blob
│   └── repo.ts                    # NEW — domain lookup
└── db/repositories/
    └── credentials.ts             # NEW — table listing (email, created_at) per domain; passwords NOT stored in SQLite

apps/renderer/src/
└── components/
    └── CredentialModal.tsx        # NEW — login / signup / code modal
```

## Classifier (`classify_page`)

Given the page's URL + extracted form HTML, Claude returns:
```json
{
  "kind": "login" | "signup" | "verification_code" | "application" | "sso_only" | "unknown",
  "confidence": 0.0-1.0,
  "fields": {
    "email_selector": "...",      // for login/signup
    "password_selector": "...",   // for login/signup
    "confirm_password_selector": "...",  // for signup
    "code_selector": "...",       // for verification
    "submit_selector": "..."
  }
}
```

## Credential storage

- Encrypted blob written via `safeStorage.encryptString(JSON.stringify(creds))`. Stored in `userData/credentials.enc`.
- Decrypted in-memory only when needed. Never cached long-term.
- A SQLite table `site_credentials(id, domain, email, created_at)` tracks WHICH domains have stored creds — useful for UI ("stored credentials for N sites") and for picking the right entry when a domain has multiple emails (single-email for v1). Passwords NEVER land in SQLite.

## New progress events

Added to the existing apply progress stream:
- `needs_login` — `{ domain, email_hint? }`
- `needs_signup` — `{ domain, suggested_password, email }`
- `needs_code` — `{ domain, code_length, sent_to? }`
- `login_failed` / `signup_failed` — `{ domain, reason }`
- `account_saved` — `{ domain, email }`

The renderer listens for these on top of the existing stage events. Modals open on `needs_*`. User-entered values flow back via new IPC:
- `applyContinue:provideLogin({ application_id, email, password, remember })`
- `applyContinue:provideSignup({ application_id, email, password })`
- `applyContinue:provideCode({ application_id, code })`

## Classifier + handler loop in `applyToJob`

After the PDF render step, instead of immediately calling `fillForm`, enter a loop:

```
loop:
  classification = classify_page(page)
  case classification.kind:
    'application' → fillForm + screenshot + register pending + break
    'login'       → await handle_login(page, classification) → classify again
    'signup'      → await handle_signup(page, classification) → classify again
    'verification_code' → await handle_code(page, classification) → classify again
    'sso_only'    → emit 'failed' with reason 'sso_required' + break
    'unknown'     → give up (fill_form still tries its best) + break
  // Safety: cap the loop at 5 iterations to avoid infinite redirects
```

## Modals

One `CredentialModal` component with three modes (login / signup / code) driven by a prop. Rendered at the app level (inside App.tsx), listening for the progress events and opening when the right event fires.

- **Login mode:** Email (prefilled if profile has one) + Password + optional Remember toggle (checked by default per our decision). Buttons: Sign in / Cancel.
- **Signup mode:** Email (prefilled), Password (generated, revealable, editable). Buttons: Create account / Cancel.
- **Code mode:** Single code input (uses `inputmode="numeric"`). Shows `sent_to` hint if available. Buttons: Submit code / Cancel.

## Security

- Passwords in transit within the Electron app: string in memory only.
- On disk: `safeStorage` ciphertext in `userData/credentials.enc`. Nothing in SQLite.
- The renderer never sees the password after storage — future logins fill on the backend.
- First-run: if `safeStorage.isEncryptionAvailable()` is false (rare; macOS login keychain locked or the OS denies the app), fall back to session-only and warn the user.

## Out of scope for v1.1

- Multi-user per domain.
- Password rotation / forgot-password flow.
- CAPTCHAs beyond "show the browser and pause".
- External SSO (Google, Apple, Microsoft).
