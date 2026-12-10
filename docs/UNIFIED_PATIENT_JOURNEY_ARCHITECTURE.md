# Patient Review Journey Architecture

## Scope boundary

This is a single-purpose journey for clinic-based patient reviews. Enrollment and other clinic systems remain separate. The journey composes existing review, OPD, prescription, and care-plan records; it does not create a second appointment or OPD system.

## Journey

1. **Coordinator contacts the patient.** A phone call must be recorded as answered before continuing. For WhatsApp, the coordinator prepares a message in Patient 360, opens WhatsApp to send it, then records that it was sent. This starts a 24-hour wait for a reply.
2. **Coordinator confirms the appointment date.** A WhatsApp reply must be manually verified in the coordinator UI and the patient's requested date/time recorded. If no reply arrives within 24 hours, the call action becomes available. The coordinator then books the appointment.
3. **Coordinator checks the patient in for review.** The existing Patient 360 OPD section opens with the review ID and booked appointment. Server validation blocks review intake unless that appointment is selected. The coordinator records current clinic BP/vitals and answers each review question, then starts an OPD encounter.
4. **Clinician consults.** The encounter remains open and linked to the review. The assigned clinician reads the check-in answers and vitals, records assessment and outcome, and completes the visit. If a plan change is needed, the clinician creates a visit-linked amendment draft.
5. **Coordinator attaches the latest prescription, if issued.** The existing prescription upload is linked to the completed OPD encounter. Verification updates the pending amendment context.
6. **Clinician reviews the amendment.** If an attached prescription is still pending verification, approval is blocked. The care-plan draft remains a draft until clinician approval.
7. **Coordinator closes the review.** The linked clinician visit must be complete (or explicitly request a plan update) before operational review closure.

## Records and links

```text
PatientReview --appointmentId--> Appointment
      |                                  |
      +--opdVisitId--> OpdVisit <---------+
                            |
                            +--prescription--> PrescriptionDocument
                            +--planUpdateDraftId--> CarePlanDraft
```

Coordinator question responses are stored on both the linked `OpdVisit` intake and the `PatientReview` answers. The OPD encounter is the shared clinical timeline. Existing appointment, laboratory, enrollment, and unrelated patient records are not folded into this review journey.

## State ownership

- Review status tracks coordinator follow-up; contact and reply timestamps track the scheduling handoff.
- Appointment status tracks the booked clinic slot.
- OPD status and outcome track clinician encounter progress.
- Prescription status tracks capture and medication verification.
- Care-plan draft status tracks clinician review and approval.

These remain separate states. Completing coordinator intake does not complete the clinician encounter, verify a prescription, or approve a plan.

## Permissions and safety

Backend validation ensures that only a coordinator can submit review intake, all review questions and clinic BP are recorded before routing, and only the assigned clinician can document assessment. The clinician controls care-plan approval. Existing hypertension triage governance remains in effect when its protocol is enabled.
