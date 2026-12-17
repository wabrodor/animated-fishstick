# ApexCare Post-Pilot Backlog

This is a deferred, evidence-driven backlog from the repository audit. It does not approve a pilot or authorize new features. Resolve mandatory readiness gates in `ApexCare_Pilot_Readiness_Checklist.md` before pilot launch; these items are for after a controlled pilot or for later product planning.

| Priority | Item | Rationale / acceptance evidence |
| --- | --- | --- |
| P2 | Add operational dashboards for queue lag, retries, dead-letter/error counts, and outbox age | Alert thresholds and runbooks should be based on observed staging/pilot workload; avoid alert noise. |
| P2 | Add provider integration contract tests against a disposable staging tenant | Verify S3 and Meta contract changes without production patient data; keep message sending constrained to verified test recipients. |
| P2 | Add a scheduled storage integrity and orphan-object reconciliation report | Compare metadata and object existence, with dry-run first and explicit operator approval for cleanup. |
| P2 | Improve deployment drift reporting for required environment settings | Report missing setting names and effective non-secret modes at startup/health diagnostics without logging values. |
| P2 | Expand browser E2E coverage for coordinator-to-clinician review and care-plan lifecycle | Existing browser suite could not run in this sandbox; use CI/staging to establish stable role-based journey coverage. |
| P3 | Add dependency/license and software bill of materials review to release process | Establish ownership, cadence, and remediation SLA as deployment governance matures. |
| P3 | Review audit-log retention, export, and administrative access with privacy/security owners | The code-level request log privacy fix does not settle retention policy or downstream access. |
| P3 | Review user experience for delivery failures and coordinator follow-up | Only after pilot evidence identifies failure patterns and clinical operations approve the workflow. |

Do not treat this backlog as a substitute for unresolved go-live gates. No backlog feature was implemented as part of the audit.
