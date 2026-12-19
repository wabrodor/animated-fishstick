# Backend contract checks before pilot

The frontend archive included API wrappers but not the Express route source. Verify these items in the backend.

1. `POST /auth/login` returns `{ data: { accessToken, user: { roles: ['PATIENT'], ... } } }` for patient credentials.
2. Native refresh flow: the web client uses a browser cookie for `/auth/refresh`. Add/verify a mobile-compatible rotating refresh-token exchange before production. Do not store long-lived refresh credentials in ordinary AsyncStorage.
3. `GET /patient/me` is scoped to the authenticated patient and returns the patient record. For a multi-clinic contact action, consider returning `clinicContact: { name, phone, whatsapp }` for that patient's linked clinic.
4. `GET /patient/care` is scoped to the authenticated patient and returns patient-visible active plan/tasks/goals and task progress. If the existing adherence engine has a patient-safe result, expose only that result as `adherenceSummary: { percentage, period, label }`. Do not calculate it in the app.
5. `GET /patients/:patientId/vitals` allows the patient to read only their own vitals.
6. `GET /patients/:patientId/appointments` and `POST /patients/:patientId/appointments` enforce ownership. The POST path must distinguish a request from a confirmed booking and return the real status.
7. `GET /patients/:patientId/lab-documents` only returns that patient's documents.
8. Result and interpretation routes enforce patient ownership. Only verified result rows and clinician-approved patient summaries are exposed to the patient role.
9. Clinic phone/WhatsApp details must come from the patient's linked clinic, not from a global number in a multi-tenant production app.
10. All mutations and reads enforce organization and patient ownership in backend middleware/controllers; hiding a screen is not authorization.
