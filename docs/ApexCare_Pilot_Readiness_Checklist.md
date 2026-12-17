# ApexCare Pilot Readiness Checklist

**Decision: NO-GO — NOT PILOT-READY**  
Assessment date: 15 December 2026  
Scope: repository audit and available sandbox checks. No real patient data, live provider calls, uploads, or outbound WhatsApp messages were used.

Status meanings: **PASS** = evidenced by the stated check; **BLOCKED** = could not be executed here; **NOT VERIFIED** = evidence is absent; **FAIL** = a required control is known to fail. A blocked or unverified mandatory gate prevents a GO decision.

## Mandatory gates

| Gate | Status | Evidence and remaining action |
| --- | --- | --- |
| Backend regression suite | PASS | 30 files / 212 tests pass. The test harness uses in-memory MongoDB/mocks, disables WhatsApp, and forces local storage. |
| Backend typecheck and production compile | PASS | `npm run typecheck` and `npm run build` pass after fixes. |
| Frontend production build | PASS (baseline) | Baseline `npm run build` generated 35 routes. No frontend source was edited by this audit. Re-run against the final merged tree before release. |
| Browser end-to-end workflows | BLOCKED | Playwright could not bind `127.0.0.1:3000` (`EACCES`); no scenario ran. Run the existing E2E suite in CI/staging and retain results. |
| Authentication, tenant and role isolation | PASS (automated scope) | Backend security and auth-refresh tests pass. Complete the browser login/role scenarios in staging; automated tests do not prove deployment identity configuration. |
| Onboarding and enrollment workflow | NOT VERIFIED end-to-end | Relevant API/security tests exist, but browser E2E could not run. Exercise enrollment, coordinator intake/history, clinician assignment and access boundaries using synthetic staging accounts. |
| Care-plan milestones / scheduled tasks | PASS (automated regression) | Milestone and execution tests pass, including regression proving the active plan uses its linked approved draft. Validate scheduled worker behavior against staging Redis/Mongo before pilot. |
| Clinical protocol approval and clinical sign-off | NOT VERIFIED | Versioned protocol behavior is covered by tests; repository evidence does not establish qualified clinical governance approval of active protocol content, thresholds, or workflows. Obtain documented approval from the responsible clinical authority. |
| Live MongoDB, Redis, BullMQ workers and recovery | NOT VERIFIED | Tests use MongoMemoryServer and mocks. Run staging worker processing, retries, idempotency, Redis restart/recovery, and Mongo connectivity checks; verify no duplicate tasks/notifications. |
| WhatsApp inbound webhook | PASS (unit/mock only) | Signature/raw-body, challenge, inbound parsing/deduplication, status processing, and opt-out behavior have automated coverage. Validate the configured staging webhook and callbacks without patient recipients. |
| WhatsApp outbound template and delivery | NOT VERIFIED | Mocked tests cover test-recipient validation, payload construction and Meta acceptance semantics. No live Meta call was made. Verify approved template name/language/parameters, WABA and Phone Number ID association, test-recipient allow-list, `wamid`, and delivered/read/failed status callbacks using only the verified Meta test recipient. |
| S3 upload/read/delete and permissions | NOT VERIFIED | S3 configuration is now documented, but automated tests force local storage. Verify private bucket policy, encryption, credentials/role, upload/read/delete, error handling, and legacy local-document reads using synthetic files in staging. |
| Prescription upload/analysis | NOT VERIFIED end-to-end | Backend tests cover upload/analysis workflow logic; live S3 and OCR/AI integration are not evidenced. Exercise an approved synthetic test document in staging and verify access control and cleanup. |
| Lab document upload/processing/notifications | NOT VERIFIED end-to-end | Provider-neutral logic has tests, but S3 and real worker/provider interactions were not run. Validate upload, extraction, persistence, authorized retrieval, and notification routing with synthetic data. |
| Legacy local-storage compatibility | NOT VERIFIED against deployed data | Provider-aware code preserves explicit legacy `local` metadata, but no deployed legacy records were accessed. Test a synthetic legacy document through read/delete in staging. |
| Backups and restore | NOT VERIFIED | A checklist exists but no restore evidence is present. Perform a documented backup and restore rehearsal, record recovery point/time, integrity checks, and responsible owner. |
| Production security and operations | NOT VERIFIED | Confirm production domain/TLS, secret manager and rotation, least-privilege service identities, private data stores/bucket, ingress/egress controls, alerting, audit retention, and incident response in deployment review. No secrets were printed or validated by this audit. |
| Logging privacy | PASS (code/test) | Request serializer omits URL/path/query/params and user-controlled headers; synthetic sentinel test passes. Confirm deployed log pipeline and retention/ACL settings separately. |
| `git diff --check` | PASS | No whitespace errors. Line-ending warnings only. |

## Release decision rule

Do not approve a pilot while any mandatory row is BLOCKED or NOT VERIFIED. The present result is **NO-GO**. Once blockers are addressed, attach staging evidence for each row, record reviewer/date, and obtain clinical, security/operations, and product owner sign-off.

## Audit safety

- No production database or patient details were inspected.
- No real-patient WhatsApp message was sent; no Meta API request was made.
- No upload or deletion was performed against a real bucket.
- Existing uncommitted user work was present before audit; it was preserved. See the final audit report for baseline state and audit-attributed changes.
