# ApexCare Final Technical Audit Report

> Status: completed repository audit. Automated backend checks pass after minimal fixes. Pilot readiness is **NO-GO** because required live, operational, clinical, and browser gates remain unverified or blocked.

## Phase A — Repository baseline

### Repository state

- Root: `C:\Users\lenovo\Desktop\project`
- Branch: `main`, tracking `orgin/main`, two commits ahead at baseline.
- Baseline commit: `4ffc9dbfee9993b7f3e83c0455d98819e9ecee31`.
- The working tree was already dirty before this audit. Existing modifications include backend `.env.example`, app/config/models, notifications/outbox/communication/review code, route files, queue and reminder worker, backend tests/config, frontend review/patient pages, coordinator enrollment, API client/types, and new WhatsApp webhook/service/test/documentation files. These changes were preserved and are not attributed to this audit.
- No source files were modified during Phase A. Baseline builds created only ignored build output; the E2E attempt could not start its local web server.

### Architecture inventory

- `backend/`: TypeScript, Express 5, Mongoose, BullMQ/Redis, MongoDB, AWS S3 adapters, AI integrations, HTTP routes, models, domain services, worker startup, and 29 Vitest test files.
- `frontend/`: Next.js 16 / React 19 clinic, coordinator, ApexCare, patient, and platform-admin routes; API/auth clients; one Playwright E2E spec.
- `services/paddleocr/`: FastAPI/PaddleOCR container service.
- `backup/`: separate older backend/frontend snapshots; not the active package targets used for the baseline.
- `docs/`: existing workflow/dataflow/audit notes. There is no root workspace package manifest; backend and frontend are independently installed packages.
- Main request flow: `backend/app.ts` registers security/CORS, raw WhatsApp webhook before JSON parsing, JSON parser, request logging, health/readiness, rate limits, public routes, then authenticated protected routes. `backend/routes.ts` imports feature route modules and nests platform routes.
- Background flow: `backend/queues.ts` defines Redis-backed reminder, AI care-plan, prescription-analysis, operational, and lab-processing queues. `backend/workers/reminder.worker.ts` starts the reminder, operational, AI, prescription, and lab workers and an outbox dispatcher.
- Storage flow: `backend/storage.ts` selects local or S3 adapters; prescription images and lab PDFs have provider-aware save/read/delete functions. Current runtime selection and AWS behavior still require domain-level verification.
- OCR flow: `services/paddleocr/main.py` is the separate OCR service; its deployment and request contract require domain-level verification.

### Package scripts discovered

Backend (`backend/package.json`): `npm run dev`, `npm run build`, `npm start`, `npm run seed`, `npm run seed:demo-reset`, `npm run typecheck`, `npm run worker`, `npm test`, `npm run test:watch`. The demo reset seeder is a data-modifying script and was not executed.

Frontend (`frontend/package.json`): `npm run dev`, `npm run build`, `npm run test:e2e`, `npm start`. No standalone lint or unit-test script is defined. `frontend/playwright.config.ts` starts Next.js on `127.0.0.1:3000` and runs the single spec in `frontend/e2e/`.

### Environment inventory

Environment variable names were read from example/config files and local env files without printing values. The active backend `.env.example` documents database/auth, CORS, Redis, email, AI/OCR/medical-document structuring, appointment, OPD triage, and WhatsApp. It includes `WHATSAPP_ENABLED`, Graph API version, Phone Number ID, WABA ID, access token, App Secret, verify token, test-recipient allow-list, and six event/language template names. At baseline it only had a commented `DOCUMENT_STORAGE_PROVIDER=s3` selector; it did not document the required S3 endpoint, bucket, region, or key names. Frontend `.env.local` contains `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_USE_MOCK_DATA`. Credential values were not inspected or included here.

### Baseline checks

| Command | Result | Evidence / limitation |
| --- | --- | --- |
| `cd backend; npm test` | PASS | 29 test files, 210 tests passed; 426.33 seconds. Tests run with Vitest setup that forces WhatsApp disabled and local test storage. |
| `cd backend; npm run typecheck` | PASS | `tsc --noEmit`, exit code 0. |
| `cd backend; npm run build` | PASS | `tsc -p tsconfig.json`, exit code 0. |
| `cd frontend; npm run build` | PASS | Next.js production build; route generation completed for 35 pages. |
| `cd frontend; npm run test:e2e` | BLOCKED | Playwright could not start its configured web server: `listen EACCES: permission denied 127.0.0.1:3000`. No E2E scenario ran. |

No live MongoDB/Redis, external AI, S3, or Meta API was used for these baseline commands. No patient documents, production records, or outbound messages were touched.

## Phase B/C — Confirmed findings and gates

Findings below are based on the current checkout. External environment facts are not treated as verified solely from local variable presence.

### Confirmed defects

#### AC-01 — Milestone worker can materialize tasks from a different care-plan draft

- **Severity:** Medium; care-plan execution integrity.
- **Evidence:** `backend/milestone-orchestrator.ts:102-109` selects the latest approved draft for the same organization, patient, and condition, then uses its tasks for the current milestone. The active `CarePlan` stores its exact `sourceDraftId` (`backend/models.ts:1521`); approval sets it (`backend/ai-care-plan.ts:1204`) and amendments replace it (`backend/ai-care-plan.ts:1370`). The milestone query does not use that linkage.
- **Impact:** If an older approved plan is still being executed after a newer draft is approved, a retry or delayed milestone can materialize task titles/types/timing from the newer draft into the older plan's execution.
- **Reproduction:** Create two approved drafts for the same patient/condition with different tasks; set the active care plan's `sourceDraftId` to the older draft; process a due milestone. Current query chooses by approval time, not plan source.
- **Minimal remediation:** Resolve only the approved draft referenced by the current care plan's `sourceDraftId` and add a regression case for multiple approved drafts.
- **Fix authorization:** Safe, targeted code fix; no migration required.

#### AC-02 — HTTP access logs include patient/resource identifiers and user-controlled file metadata

- **Severity:** Medium; privacy/logging exposure.
- **Evidence:** `backend/app.ts:31` uses the default `pino-http` request serializer and redacts credentials/passwords but not `req.url`, query, route params, or `X-File-Name`. The default request log emitted request URLs containing 24-character resource IDs in this audit's synthetic test traffic. The lab upload reads `X-File-Name` (`backend/routes/patient-records.routes.ts:1012`), which can contain names or other user-supplied details.
- **Impact:** Production access logs can retain linkable patient/resource IDs, query values, and a user-controlled document filename beyond the clinical database's access controls.
- **Minimal remediation:** Keep operational method/status/request-id logging while replacing URL/query/params with a safe route template or redacted values, and redact `X-File-Name`.
- **Fix authorization:** Safe, targeted logging change with a regression test. No patient data or credentials belong in the test.

#### AC-03 — S3 deployment settings are missing from the backend environment example

- **Severity:** Medium; deployment/configuration risk.
- **Evidence:** `backend/config.ts:36-45` supports S3 and requires endpoint, bucket, access key, and secret key when the S3 adapter is constructed. `backend/.env.example:28` only comments the provider selector; the S3 settings and `PRESCRIPTION_STORAGE_PROVIDER` are absent. `backend/README.md:201,207` still describes production object storage as future work even though `backend/storage.ts` implements S3. The local backend environment selects S3, but no secret values were printed. The baseline tests force local storage, so they do not verify this S3 path.
- **Impact:** A deployment configured from the example silently defaults to local storage and can fail persistence expectations or lose uploads on ephemeral hosts.
- **Minimal remediation:** Document the S3 selection and required non-secret setting names in `.env.example`; update the stale storage statements in the active README. Keep secret values blank/placeholders and retain local storage as the test default.
- **Fix authorization:** Documentation/config-example patch only; do not change production configuration or run uploads.

### Risks and verification gaps (not counted as confirmed defects)

- **Storage/S3:** The runtime environment selects S3 and contains the required setting names, but no live S3 upload, retrieval, failure, or delete test was run. Automated storage tests set local mode; S3/provider behavior is **Not Verified**.
- **WhatsApp:** The mocked/unit suite covers signature, consent, recipient validation, template payload, `wamid`, status webhook, and opt-out behavior. No live Meta API call was made in this audit. Provider template approval, configured WABA ownership, live delivery callback, and the current test-recipient configuration are **Not Verified**. No message was sent.
- **MongoDB/Redis/BullMQ:** Backend tests use isolated `MongoMemoryServer` and mocked queue helpers. A real worker, Redis recovery, duplicate/retry semantics under a live broker, and backup/restore are **Not Verified**.
- **Clinical governance:** Software loads a versioned India hypertension protocol and gates the separate OPD triage draft behind its approval reference. Qualified clinical sign-off of the active care-plan and OPD protocols was not evidenced in this repository audit; this remains a required external gate.
- **Production operations:** Stable production webhook/domain, secret-manager setup, monitoring, network isolation, and backup/restore evidence remain **Blocked / Not Verified**. `backend/SECURITY_AND_WORKFLOW.md` has a pre-production checklist but no tested backup/restore procedure.
- **Frontend E2E:** The configured Playwright web server could not bind in this sandbox (`EACCES` on `127.0.0.1:3000`); no browser workflow was exercised.

### Areas reviewed without a confirmed defect

- Authentication reloads active user and organization state from MongoDB on each request and verifies JWT issuer, audience, and HS256. Role and tenant boundaries are covered by backend security tests, which passed at baseline. This does not substitute for blocked browser/live deployment scenarios.
- The WhatsApp webhook route is mounted with `express.raw()` before global JSON parsing; signature checks use the original `Buffer` and `timingSafeEqual` after equal-length validation. GET verification uses the separate configured verify token.
- New document metadata stores `storageProvider`; read/delete adapters dispatch by provider and preserve explicit legacy `local` selection. New S3 objects use opaque generated keys and server-side encryption. Live AWS permissions/private-access behavior remains unverified.
- Care-plan generation includes the versioned protocol, medication summary, latest labs, nutrition input, and current plan/tasks for amendments. The provider prompt prohibits medication changes and requires clinician review; generated visit tasks are normalized to day 3 or later.

### Fixes applied and post-change verification

The baseline above was captured before edits. The pre-existing dirty tree was preserved; only the specific changes below are attributable to this audit.

- **AC-01 fixed:** milestone task materialization now resolves the approved draft referenced by the active plan's `sourceDraftId`, scoped to organization, patient, condition, and approved status. If the plan has no source draft, the worker does not borrow task definitions from another approved draft. Regression coverage creates a later unrelated approved draft and verifies the active plan still uses its own source.
- **AC-02 fixed:** added `backend/http-log.ts` and wired it into `backend/app.ts`. Request logs retain safe transport context and omit URL/path/query/params and user-controlled headers, including `X-File-Name`; no request body, patient details, or credentials are logged. A synthetic sentinel test verifies the omission.
- **AC-03 fixed:** documented local and S3 storage settings in `backend/.env.example` with blank placeholders, and corrected the active backend README to describe the existing local/S3 adapters and private-bucket expectations. No runtime deployment settings or credentials were changed.

Post-change checks:

| Command | Result | Evidence / limitation |
| --- | --- | --- |
| `cd backend; npm test` | PASS | 30 test files, 212 tests passed. Tests use isolated MongoMemoryServer/mocks and force WhatsApp off/local storage; they do not establish live infrastructure behavior. |
| `cd backend; npm run typecheck` | PASS | `tsc --noEmit`, exit code 0 after changes. |
| `cd backend; npm run build` | PASS | `tsc -p tsconfig.json`, exit code 0 after changes. |
| `cd frontend; npm run build` | PASS (baseline) | 35 pages generated before the backend-only audit fixes; no frontend source changes were made by this audit. Existing user frontend edits were present at baseline. |
| `cd frontend; npm run test:e2e` | BLOCKED | Playwright server could not bind `127.0.0.1:3000` (`EACCES`). No browser workflow ran. During the attempt, generated/tracked Playwright artifacts and `next-env.d.ts` were restored to their original baseline contents. |
| `git diff --check` | PASS | No whitespace errors. Git emitted only line-ending conversion warnings on existing and edited files. |

No live MongoDB, Redis, S3, AI, or Meta API was used; no message was sent; no patient record or document was read or changed. The current checkout still contains the user's pre-existing edits and new files. Do not treat the entire working tree as audit-authored changes.

### Pilot decision

**NO-GO / NOT PILOT-READY.** The backend regression/typecheck/build gates pass, but mandatory end-to-end and deployment gates do not. In particular, browser E2E is blocked by the execution environment; real MongoDB/Redis/BullMQ recovery, S3 lifecycle/permissions, WhatsApp template ownership and delivery, backup/restore, production security/monitoring, and qualified clinical sign-off remain unverified. The readiness checklist records each gate, owner/evidence expectation, and disposition. Re-run those gates in a controlled staging environment before reconsidering pilot approval.
