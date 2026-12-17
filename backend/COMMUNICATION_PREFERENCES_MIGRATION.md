# Communication preference deployment

## New runtime behaviour

- `Patient.phone` remains optional on the initial clinician-created record and is mandatory before coordinator enrolment completes.
- Coordinator phone and optional WhatsApp numbers are saved in E.164 format (for example `+919876543210`).
- Patient phone numbers are not unique. The existing `{ organizationId, phone }` index remains non-unique.
- Clinicians create the initial record using a name and age; the API generates a clinic-scoped unique MRN.
- Communication choices are independent: clinic phone calls, consented WhatsApp, and in-app notifications. There is no SMS channel or silent fallback.
- In-app notifications are persisted in the Notification collection and shown in the patient NotificationCenter.

## One-time database index migration

The schema now permits one WhatsApp and one APP reminder communication for the same task. Before enabling the updated reminder worker, back up the database and run:

```bash
npm run migrate:communication-channel-index
```

The migration removes only the obsolete unique index on `(organizationId, taskId, purpose)` for care-task reminders and creates the channel-aware unique index `(organizationId, taskId, purpose, channel)`. It does not update, delete, or migrate any MongoDB documents. It is safe to rerun.

Do not start the new reminder worker until the migration completes successfully. The migration is intentionally a separate, manually invoked command; it is not run on server startup.

## Verification

```bash
npm run typecheck
npm test
npm run build
```

The migration script requires the usual backend `MONGO_URI` environment variable.
