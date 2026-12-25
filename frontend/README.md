# ApexCare Clinic Portal

Next.js clinic portal for the ApexCare hypertension workflow.

## Current scope

The portal is now wired to the live Express API used by the current backend workflow:

- Login + authenticated `/me` session
- Temporary-password enforcement UI
- Live patient list
- Live coordinator care queue
- Live ApexCare service-request queue
- Patient longitudinal workspace
- Diagnoses
- Active care plan
- AI care-plan draft generation/review/approve/reject for clinicians
- BP/vitals history
- OPD history
- ApexCare service cases
- Clinician progress summary

The frontend consumes the live Express API. The Express API remains the security boundary; no synthetic clinical-data mode is included in the application client.

## Run

```bash
npm install
cp .env.example .env.local
npm run dev
```

`.env.local`:

```env
NEXT_PUBLIC_API_URL=http://localhost:5000/api/v1
```

## Routes

- `/clinic/login`
- `/apex/login`
- `/patient/login`
- `/dashboard`
- `/patients`
- `/patients/[patientId]`
- `/care-queue`
- `/team`
- `/account/password`

## Architecture notes

- The frontend uses the live Express API; synthetic mock-data mode has been removed.
- The backend is the authority for authentication, authorization, patient access and clinical workflow state.
- Development-only fixtures and seed/reset tools are kept separate from the frontend runtime.

## Stage 2 integration baseline
- Backend API is the source of truth for authentication, authorization, patient access and operational queues.
- Clinic entry is `/clinic/login`; the legacy `/login` route is intentionally removed.
- Clinic dashboards, patient registry, care queues and patient workspaces consume live `/api/v1` endpoints.
- Loading, retry and action states use dependency-free CSS motion for mobile performance.
