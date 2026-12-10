# Patient Review Workflow Migration

## Scope

This migration applies only to the patient review journey. Enrollment and unrelated systems are not changed.

## Schema changes

- `PatientReview` gains optional `opdVisitId` and an `answers` array; review question entries can store an answer.
- `PatientReview` gains optional `appointmentId` and WhatsApp reply deadline/received/requested-slot fields.
- `OpdVisit` gains optional `patientReviewId` and coordinator intake answers/actor/time.
- `Appointment` gains an optional `patientReviewId` link.
- Sparse unique indexes prevent multiple OPD visits from linking to one review and multiple reviews from claiming one OPD visit, while allowing legacy documents without those links.
- Sparse unique appointment links enforce one current appointment association per review.
- Existing prescription and care-plan draft records are reused; their existing OPD link and draft snapshot carry verification context.

## Deployment

1. Back up the database using the clinic's normal deployment procedure.
2. Deploy the API and frontend together so new OPD payload fields and review routing are available together.
3. Allow Mongoose index initialization to create the sparse indexes. Check index initialization in deployment logs before enabling coordinator use.
4. No backfill is required. Legacy reviews without appointment or OPD links remain unchanged and retain their existing read paths.
5. Rollback can revert application code; the additive optional fields and indexes may remain safely in place. Do not drop historical OPD or review records.

## Operational note

Reviews started under the new journey require a clinic OPD encounter and clinician completion before coordinator closure. This does not alter patient enrollment, appointment state, or other role-specific workflows.
