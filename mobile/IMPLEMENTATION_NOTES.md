# Implementation notes

## Archive-derived API references

Source archive: `frontend(2).zip`.

- `frontend/lib/api.ts`: `login`, `patientMe`, `patientCare`, `patientVitals`, `patientAppointments`, `bookPatientAppointment`, `labDocuments`, `labResults`, `labInterpretation`.
- `frontend/app/patient/page.tsx`: patient care portal fields used: patient name, pendingTasks, completedTasks, totalTasks, plan, medications and labSummaries.
- `frontend/app/patient/profile/page.tsx`: patient fields used: name, phone, preferredLanguage, preferredContactChannel, medicalRecordNumber.
- `frontend/lib/auth-session.ts`: web refresh relies on cookie credentials and browser APIs; not copied into native app.

## Deliberate unknowns

The archive did not contain `types/api.ts` or backend source. Accordingly, the app uses conservative optional mappings and displays neutral states instead of fabricating unknown data. Backend route permissions must be inspected before release.
## Dependency compatibility adjustment

Pinned `react-dom` to `19.3.0` to match the project's `react@19.3.0` (Expo SDK 58 baseline). This prevents npm from auto-selecting `react-dom@19.3.1`, whose peer dependency requires React `^19.3.1`.

