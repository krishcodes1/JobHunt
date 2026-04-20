# JobHunt Phase 3b — Gmail + Google Calendar Integration

- **Date:** 2026-04-20
- **Status:** Draft (awaiting user approval)
- **Builds on:** [Phase 3a pipeline states](#) (`jobs.pipeline_state` + transitions)
- **Follows:** [Account handling](2026-04-20-jobhunt-account-handling.md)

---

## Overview

Phase 3a gave JobHunt a pipeline (`applied → confirmation → phone_screen → interview_onsite → offer / rejected`) and a log of manual transitions. Phase 3b automates those transitions by reading the user's Gmail inbox. JobHunt scans incoming messages, scores each against the list of active applications, asks Claude to classify the relevant ones (`confirmation | rejection | phone_screen_invite | onsite_invite | offer | recruiter_outreach`), auto-advances the pipeline with per-kind user permission, and drafts Google Calendar events for interview invites. Email bodies never leave the user's machine — classification runs through the local `claude` CLI, same as every other Claude call in JobHunt.

## Goals

1. Surface a per-job "Inbox" view of recent relevant Gmail messages with a classification pill on each one — the user sees at a glance which applications got a reply.
2. Auto-transition the pipeline for high-confidence classifications when the user has opted into that kind (v1.5). Every transition is logged and reversible.
3. Auto-create draft Google Calendar events for interview invites; user confirms before the event is written (v1.5).
4. Preserve the JobHunt privacy contract: read-only Gmail scope, local-only processing, tokens encrypted at rest, explicit opt-in consent for every capability.

## Non-goals (v1)

- Outlook / Microsoft 365, Fastmail, ProtonMail, or any non-Google inbox.
- Calendly, Cal.com, or any scheduling-platform integration.
- Sending email on the user's behalf. JobHunt is read-only on Gmail — no compose, no reply, no modify, no delete, no label changes.
- SMS / iMessage / LinkedIn message ingestion.
- Auto-reply suggestions or drafting outgoing messages.
- Full mailbox history backfill on first connect — scan starts from `now - 30 days` to avoid a huge initial classify burst.

## Privacy posture

This is the most invasive integration in JobHunt. The guardrails below are the product, not polish:

1. **Read-only Gmail scope.** `gmail.readonly` only. No `gmail.modify`, no `gmail.send`, no `gmail.labels`. The app cannot silently alter the user's inbox even if a bug or compromise tried to.
2. **Google's official desktop-app OAuth flow.** Loopback redirect (`http://127.0.0.1:<random-port>`) as documented for installed apps. The system browser handles the Google consent screen; JobHunt never sees the user's Google password.
3. **Tokens in Electron safeStorage.** Refresh tokens are encrypted at rest via `safeStorage.encryptString`, same mechanism used for site credentials in the account-handling phase. The SQLite `oauth_credentials` row references the encrypted blob by id; the token itself never lands in SQLite.
4. **User can revoke at any time.** Settings → Connected accounts → Disconnect wipes the local token, deletes cached `email_matches`, and reminds the user to revoke via `myaccount.google.com` if they want to invalidate the grant server-side.
5. **No email content leaves the user's machine.** Classification prompts run through the local `claude` CLI. No telemetry, no error reporting, no crash uploader touches message bodies.
6. **Explicit opt-in consent screen on first setup.** Before the OAuth dance starts, a full-screen modal shows exactly what JobHunt will read (Gmail metadata + bodies of messages matching active jobs), what it will NOT do (send, modify, delete, scan non-job mail beyond matching), and what it will write (Calendar events, only with confirmation). User must check "I understand" boxes per capability before proceeding.
7. **Per-kind opt-in for auto-transitions.** Scanning + classification is v1; auto-transitions and Calendar writes are v1.5 and default OFF. Opt-in is per-kind in Settings.

## OAuth flow

Uses Google's [installed-app flow](https://developers.google.com/identity/protocols/oauth2/native-app) with a loopback redirect. Not the deprecated "out-of-band" flow.

1. User clicks "Connect Gmail" (or "Connect Calendar") in Settings.
2. JobHunt picks a random free port `P`, starts a tiny HTTP listener on `127.0.0.1:P`.
3. Electron `shell.openExternal(url)` opens the Google consent URL in the user's default browser, with `redirect_uri=http://127.0.0.1:P`.
4. User approves scopes in Google's UI.
5. Google redirects to `http://127.0.0.1:P/?code=...`. The local listener captures the code, returns a "You can close this tab" HTML page, and shuts down.
6. Server exchanges the code for an access token + refresh token.
7. Refresh token is encrypted via safeStorage and stored; access token is kept in-memory and refreshed as needed.

**Scopes requested separately.** Gmail and Calendar are two different capabilities — the consent screen is opened once per scope (or per the user's choice) so the user can grant just one if they prefer Gmail scanning without Calendar writes, or vice versa.

## Gmail scope

Exactly one scope: `https://www.googleapis.com/auth/gmail.readonly`.

NOT requested — by design, even if it would simplify something:
- `gmail.modify` — would let us mark messages read/unread, add labels. We don't.
- `gmail.send` — would let us reply. We don't.
- `gmail.compose` — same.
- `gmail.labels` — would let us add a "JobHunt" label to matched messages. Skipped intentionally; label management belongs to the user.

## Calendar scope

Exactly one scope: `https://www.googleapis.com/auth/calendar.events`.

This scope only lets JobHunt create/read/update/delete events it created. It cannot see, modify, or delete events created by other apps or by the user manually — which is the correct blast radius for a job-tracking tool.

NOT requested:
- `calendar.readonly` or `calendar` — would expose the user's full calendar. We don't need that; we write events, we don't read the user's schedule.

## Scanning strategy

A scheduled poller inside the Fastify server (Phase 1c refactor) hits the Gmail API on a cadence:

- **Cadence:** user-configurable, default **15 minutes**. Settings slider: 5 / 15 / 30 / 60. Below 5 risks quota and drains battery on a laptop.
- **Label filter:** `q=label:INBOX -category:promotions -category:social` — narrows to the user's primary inbox, excludes promo noise.
- **Since filter:** `after:<ts>` where `ts` is the max `internalDate` we've processed so far (stored in `oauth_credentials.last_scanned_at`). First scan starts at `now - 30 days`.
- **Two-phase fetch to save quota:**
  1. **Phase A — metadata.** `users.messages.list` (1 unit) + `users.messages.get(format=metadata)` (5 units) pulls headers + snippet only. Cheap enough to check every new message.
  2. **Phase B — full body.** Only when Phase A scoring clears the candidate threshold, call `users.messages.get(format=full)` (5 units) for the body. Keeps quota usage bounded even on a noisy inbox.
- **Offline-safe.** If the Gmail call fails (network, token expired), the scan logs the error and tries again next tick. Already-cached `email_matches` stay visible in the UI.

## Candidate matching

Phase A scores each new message against the user's active applications (`jobs.pipeline_state NOT IN ('rejected', 'withdrawn', 'archived')`) using cheap signals:

| Signal | Weight | Example |
|---|---|---|
| Company name in `From` domain | high | `noreply@stripe.com` → strong match for Stripe jobs |
| Company name in `From` display | high | `"Recruiting @ Stripe" <…>` |
| Company name in `Subject` | medium | `"Your Stripe application"` |
| Job title tokens in Subject | medium | `"Software Engineer Intern"` tokens |
| Job URL (or its host) in body snippet | medium | links back to the posting |
| Known ATS sender domains (`@greenhouse-mail.io`, `@hire.lever.co`, `@myworkday.com`) | low (boost) | generic enough not to match alone |
| Keywords (`thank you for applying`, `next steps`, `interview`, `unfortunately`, `offer`) | low | only as a boost |

A weighted sum gives a confidence score `0..1`. Above a **candidate threshold** (default `0.5`), we fetch the full body and queue for Claude classification. Below, we drop the message and cache the Gmail id so we don't rescore next tick.

## Email classification

New Claude agent tool:

```ts
classifyJobEmail({
  subject: string,
  body_excerpt: string,            // trimmed to ~4000 chars
  from: string,
  known_job_list: Array<{
    job_id: number,
    company: string,
    title: string,
    url: string,
    applied_at: string,
  }>,
}): Promise<{
  job_id: number | null,
  kind: 'confirmation' | 'rejection' | 'phone_screen_invite' | 'onsite_invite'
      | 'offer' | 'recruiter_outreach' | 'newsletter' | 'other',
  confidence: number,              // 0..1
  suggested_action: 'auto_transition' | 'surface_only' | 'ignore',
  extracted?: {                    // only for *_invite kinds
    proposed_times?: string[],     // ISO strings as parsed from the body
    duration_minutes?: number,
    location?: string,             // "Zoom link: https://…" or "123 Main St"
    video_link?: string,
    interviewer_names?: string[],
  },
}>
```

Rules baked into the prompt:

- Prefer `other` over a wrong label when signals are weak. Confidence < 0.7 always routes to `surface_only`.
- Never assume time zones — pass through as-written and let the UI confirm with the user.
- Recruiter outreach (`"We came across your profile…"`) is explicitly separated from confirmation so it doesn't trigger a false phase transition.

## Pipeline auto-transitions

Only fire when the user has opted into the specific kind in Settings and confidence ≥ 0.85.

| Kind | Default behavior | If user opts in |
|---|---|---|
| `confirmation` | no pipeline change (already at `applied` typically) | stamp `confirmed_at`, still no state change |
| `rejection` | surface only | transition to `rejected` |
| `phone_screen_invite` | surface only | transition to `phone_screen` |
| `onsite_invite` | surface only | transition to `interview_onsite` |
| `offer` | surface only | transition to `offer` |
| `recruiter_outreach` | surface only (new inbound, not tied to an active job) | (no transition option) |

Every auto-transition writes a row in `job_events` with `source='gmail_auto'` and the Gmail message id. On the job detail page, an "Auto-transitioned from email on Apr 20" affordance lets the user revert in one click — the revert also writes a `job_events` row with `source='user_revert'`.

## Calendar auto-create

For `phone_screen_invite` / `onsite_invite` kinds, once Claude's `extracted` block is populated:

1. JobHunt builds a `CalendarEventDraft` with title `"Interview — {company} — {title}"`, the extracted time / duration, and description containing the Gmail message link + video link if present.
2. **v1:** the draft appears as a card on the Inbox view. User clicks "Add to Calendar" → JobHunt calls `events.insert`.
3. **v1.5:** if the user opts into "Auto-add interview events," drafts are written directly but flagged as `auto_created: true` — still revertible (delete-own-event via the same scope).
4. **Never creates without confirmation in v1.** The Calendar scope permits it; the product policy forbids it. This is an explicit trust boundary.

## UI

New **Inbox** tab inside Applications:

- Grouped list: "Stripe — Software Engineer Intern" with 3 messages under it, each with a classification pill (`phone screen`, `rejection`, etc.) and a confidence bar.
- Per-message quick actions: **Accept** (apply the suggested transition), **Reject** (mark misclassified — becomes a training signal), **Irrelevant** (tells JobHunt to stop matching this sender against this job).
- Clicking a message opens a side panel with the full body (re-fetched live from Gmail — not stored locally) plus the Claude classification rationale.
- Unclassified bucket at the top ("Needs review: 2") so the user always sees the human-in-the-loop queue first.

Settings additions:

- **Connected accounts** — Gmail status (connected / not), Calendar status, per-account Disconnect buttons.
- **Poll interval** slider (5 / 15 / 30 / 60 min).
- **Auto-transitions** — per-kind toggles (default OFF for all).
- **Auto-add interview events** toggle (default OFF).
- **Clear email cache** button — nukes `email_matches` and `last_scanned_at` to rescan.

## Data storage

Everything local to SQLite, same file as the rest of the app.

```sql
-- schema v7
CREATE TABLE oauth_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 1,
  provider TEXT NOT NULL,              -- 'google_gmail' | 'google_calendar'
  scopes TEXT NOT NULL,                -- space-separated, stored verbatim
  connected_at INTEGER NOT NULL,
  last_scanned_at INTEGER,
  -- NO token columns here; the encrypted refresh token lives in
  -- userData/oauth-tokens.enc keyed by this row's id.
  UNIQUE(user_id, provider)
);

CREATE TABLE email_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL DEFAULT 1,
  gmail_id TEXT NOT NULL UNIQUE,       -- so we never reprocess a message
  job_id INTEGER REFERENCES jobs(id),  -- NULL if unmatched (recruiter_outreach)
  from_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  snippet TEXT NOT NULL,               -- Gmail's snippet; ≤ 200 chars, safe to cache
  kind TEXT,                           -- nullable until classified
  confidence REAL,
  seen_at INTEGER NOT NULL,            -- when JobHunt first saw it
  user_action TEXT,                    -- 'accepted' | 'rejected' | 'irrelevant' | NULL
  classified_at INTEGER
);
CREATE INDEX idx_email_matches_job ON email_matches(job_id);
CREATE INDEX idx_email_matches_kind ON email_matches(kind);

CREATE TABLE job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  kind TEXT NOT NULL,                  -- 'state_transition' | 'calendar_event_created'
                                       --  | 'email_matched' | 'auto_transition_reverted'
  source TEXT NOT NULL,                -- 'user' | 'gmail_auto' | 'user_revert' | 'system'
  created_at INTEGER NOT NULL,
  details_json TEXT                    -- e.g. { from_state, to_state, email_match_id }
);
CREATE INDEX idx_job_events_job ON job_events(job_id);
```

**Full email bodies are never stored.** When the user opens a message in the side panel, JobHunt re-fetches via `users.messages.get` on demand. Snippets (Gmail's own 200-char preview) are cached because they're small and already part of metadata.

## Failure modes

| Failure | Behavior |
|---|---|
| Gmail OAuth token expired / refresh failed | Status banner on Inbox: "Gmail disconnected — reconnect". Scan loop pauses. No auto-transitions fire while disconnected. |
| Calendar token expired but Gmail still works | Scan + classify continues. Calendar card shows "Connect Calendar to add this event." |
| Gmail API 429 / rate limit | Exponential backoff with jitter, surface "paused due to rate limit" in the banner. Resume at next window. |
| Claude classification timeout (> 30s) | Message stays in "Unclassified" bucket. User can manually trigger re-classify from the side panel. |
| Calendar `events.insert` fails (validation, 5xx) | Log to `job_events` with kind `calendar_event_failed`, show an inline error on the card. Doesn't block inbox scanning or other flows. |
| safeStorage unavailable (rare on macOS) | Degrade to session-only token — auth re-prompts next launch. Same fallback as the account-handling phase. |
| Network offline | Processing of already-cached messages keeps working (user can triage the Inbox offline). New scans resume when network returns. |

## Schema v7 migration

One migration bump. Only adds tables — no changes to existing columns.

```sql
-- see 'Data storage' section above for full DDL
CREATE TABLE oauth_credentials (...);
CREATE TABLE email_matches (...);
CREATE TABLE job_events (...);
```

The existing migration runner (`apps/server/src/db/migrate.ts` post-1c) handles the bump. On rollback (user disconnects Gmail), rows in `email_matches` / `oauth_credentials` for the disconnected provider are deleted; `job_events` are retained as an audit trail.

## Rate limiting

Gmail per-user quota: **250 quota units per second** (per Gmail API docs). Key costs:

- `messages.list` — 5 units
- `messages.get(metadata)` — 5 units
- `messages.get(full)` — 5 units
- `messages.get(raw)` — 5 units (not used)

Budget per 15-minute scan tick (worst case, 200 new messages, 10% candidates):
- 1 × list + 200 × metadata + 20 × full = `1×5 + 200×5 + 20×5 = 1105` units
- Pace with a 100ms inter-request delay → 11 req/s ≪ 50 req/s headroom.

Calendar API quota is higher (1,000,000/day per project) and essentially unreachable for this workload.

## Testing

- **Unit — classifier prompt.** Fixture emails covering every kind (confirmation, rejection, phone screen, onsite, offer, recruiter outreach, newsletter, random personal mail). FakeAgentSession returns canned Claude responses; assert we route the right suggested_action.
- **Unit — signal scoring.** Table-driven tests for candidate matching with synthetic `From` / `Subject` / `body` combos. No network, no Claude call.
- **Unit — OAuth port handler.** Spin up the loopback listener, hit it with a mock code query-string, assert it captures + shuts down + returns the canned HTML.
- **Unit — token storage round-trip.** Encrypt, persist, read, decrypt. Mock safeStorage.
- **Integration — Gmail client.** Mocked `googleapis` transport returning pre-recorded responses (`fixtures/gmail/*.json`). Drive a full scan → classify → surface-in-UI loop end-to-end.
- **Integration — Calendar client.** Mocked transport asserting the event payload JobHunt builds for a typical onsite invite.
- **No live credential tests.** All integration tests use mocks; nothing ever authenticates against real Google in CI.

## Risks

1. **Privacy perception.** Even with every guardrail, "an app that reads your email" is a big ask. Mitigations: clear consent UX, read-only scope, local-only processing, per-kind opt-ins, one-click disconnect that purges local cache.
2. **Misclassification → wrong auto-transition.** Claude could call a rejection "newsletter" or vice versa. Mitigations: auto-transitions require confidence ≥ 0.85 AND user opt-in for that kind, every transition is logged with the source message id, every transition is one-click revertible.
3. **Over-matching recruiter spam to a real application.** A cold outreach that happens to mention "Software Engineer" could get tagged as a confirmation. Mitigations: recruiter_outreach is its own kind and explicitly never triggers a transition; user can mark "irrelevant" per sender to suppress future matches.
4. **Google API client dependencies.** Use the official `googleapis` npm package. It's modular — we import only `google.gmail('v1')` and `google.calendar('v3')` subclients, which keeps the install small.
5. **Token theft.** If an attacker has filesystem access to `userData/`, they can grab the encrypted token blob. safeStorage ties encryption to the OS user session, so copying the file to another machine yields nothing decryptable. Scope is read-only Gmail + create-own-event Calendar, which limits blast radius.
6. **OAuth app verification.** Google may require verification for apps requesting sensitive scopes used by > 100 users. Noted for when JobHunt moves beyond local friends-and-family; unblocking not needed for v1.

## Scope for v1 vs v1.5

**v1 (this phase, shippable):**
- Gmail OAuth + Calendar OAuth.
- 15-min scan loop, two-phase fetch, candidate scoring.
- Claude classification with the full kind taxonomy.
- **Inbox view** with messages grouped by job + classification pills + Accept/Reject/Irrelevant actions.
- Calendar drafts surface in the Inbox as cards with a "Add to Calendar" button (user-confirmed insert).
- `job_events` audit trail.
- Settings: connect/disconnect, poll interval, clear cache.

**v1.5 (follow-up):**
- Per-kind auto-transition toggles (default OFF).
- Auto-add interview events toggle (default OFF).
- Per-sender "irrelevant" memory for candidate matching.
- Training signal: use Accept/Reject votes to tune the candidate threshold per-user.

## Open questions

1. **Access-from-anywhere interplay with Phase 1c.** If the user is on Tailscale and the server is binding `0.0.0.0`, the OAuth loopback happens on the host Mac — which is correct, but the "open consent URL" call needs to target the user's *viewing* browser, not the host's. For v1 we assume user is at the host machine when connecting accounts; reconnecting while remote prints a QR code / URL the user opens on the host.
2. **Do we want per-kind confidence thresholds?** A rejection might be safer at 0.9, a phone screen invite at 0.8. Defer to v1.5 once we have real-world classification data.
3. **Gmail "push" notifications via Pub/Sub.** More responsive than polling, but requires a GCP project and a public webhook — incompatible with the local-only architecture. Stick with polling.
