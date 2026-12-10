# Patient Review Workflow Audit

## Scope

This audit covers the clinic coordinator's **patient review** workflow and its links to the existing patient OPD encounter, prescription capture, and care-plan amendment. Patient enrollment, appointment management as a general workflow, laboratory operations, and unrelated coordinator/admin workspaces are deliberately out of scope and remain separate.

## Existing modules reused

| Need | Existing implementation | Patient review integration |
|---|---|---|
| Review worklist and questions | `frontend/app/reviews/page.tsx`; `PatientReview` in `backend/models.ts`; review routes in `backend/routes/patient-portal.routes.ts` | Starts a review and carries its answers through the in-clinic workflow. |
| Clinic vitals and clinician consultation | Patient 360 OPD section in `frontend/app/patients/[patientId]/page.tsx`; OPD routes and `OpdVisit` in `backend/routes/patient-records.routes.ts` and `backend/models.ts` | Coordinator opens the OPD encounter from the review; clinician completes the linked encounter. |
| Prescription capture | Existing OPD-linked prescription upload and medication verification | Prescription remains linked to the completed encounter and is verified through the existing medication workflow. |
| Care-plan change | `backend/ai-care-plan.ts` and the patient care-plan draft screen | OPD assessment may create a clinician-review draft tied to the visit; clinician approval is required. |

## Disconnected behavior found

Previously, a coordinator could collect review vitals and answers on a separate review page and complete the review without a clinician OPD consultation. The completion service attempted to retain answers that were not represented in the review schema. There was also no appointment gate between recording a patient as contacted and starting clinic intake.

## Changes made

- The review page routes the coordinator to the patient's existing OPD section with the review context.
- The review now moves through contact, appointment booking, clinic intake, and clinician OPD in order. The server rejects review intake unless its linked, scheduled appointment is selected.
- Phone contact must be recorded before appointment booking. WhatsApp messages are prepared in Patient 360; after the coordinator sends the message in WhatsApp and confirms that action, a 24-hour reply window begins. The coordinator records the patient's reply and requested slot; without a reply, the call action becomes available after the window.
- The coordinator records clinic BP, review answers, and encounter intake once, on the OPD visit.
- The OPD visit and review are linked; the clinician sees the coordinator's answers in the encounter timeline.
- Review completion is gated on the linked clinician encounter being completed or having a plan update requested.
- Prescription verification context is attached to a pending care-plan amendment; draft approval waits for verification when a prescription was uploaded.
- Review answers are persisted in the review record for follow-up and audit.

## Role and safety boundaries

Coordinators may record patient-reported answers and clinic vitals. They cannot enter the clinician's assessment or alter the care plan. Clinicians complete the OPD encounter and remain responsible for care-plan amendment approval. A coordinator review does not approve or activate a clinical plan.

## Data and migration notes

The integration adds optional links and intake fields to existing review and OPD records and links a review appointment using the existing appointment model. Existing records remain readable; no enrollment data or separate workflow-instance model is changed. New links use sparse uniqueness so legacy records without links remain valid. Deploy the application code and allow the normal MongoDB index initialization to create the indexes before using linked reviews.
