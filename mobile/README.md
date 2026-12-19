# ApexCare Patient Mobile

A standalone Expo + React Native patient application. It does not modify or replace the existing Next.js clinic/coordinator/clinician application.

## UI scope

Exactly four bottom tabs:

1. **Home** — adherence meter (backend value only), separate care-plan task progress, latest vitals, upcoming tasks/goals and next appointment.
2. **Appointments** — upcoming/past appointment list and a preferred appointment request form.
3. **Reports** — laboratory report list and detail view showing only verified result values and clinician-approved patient summaries.
4. **Profile** — read-only patient details and sign out.

A global **Contact clinic** action is in the header. It can call/WhatsApp a clinic when a verified number is returned in `GET /patient/me` as `clinicContact` or provided as a single-clinic pilot environment fallback. It also offers a direct `112` dialler action for emergencies in India. It does not claim that ApexCare clinic contact is an emergency service.

## Prerequisites

- Node.js 22.13+ recommended for the current Expo SDK toolchain.
- Android Studio and an Android emulator, or a physical Android device.
- Expo CLI through `npx` (do not install a global legacy `expo-cli`).
- The ApexCare API running and reachable from the device.

## Install and run

```bash
cp .env.example .env
```

Set `EXPO_PUBLIC_API_URL` in `.env`:

- Android Studio emulator: `http://10.0.2.2:5000/api/v1`
- Physical Android device: `http://YOUR_PC_LAN_IP:5000/api/v1`

Use the actual backend port and API prefix. Your backend must be reachable from the device; check Windows Firewall and bind the local development server to an accessible interface. Production must use HTTPS.

```bash
npm install
npx expo install --fix
npx expo-doctor
npx expo start
```

Press `a` to open the Android emulator, or scan the QR code with a compatible Expo Go app. If Expo Go does not match the SDK, install the matching Expo Go client or create a development build.

For a production config, set `APP_ENV=production` and configure an HTTPS API URL. The dynamic app config disables Android cleartext HTTP in production.

## Existing API paths reused from the uploaded Next.js frontend

| Purpose | Method and path |
|---|---|
| Patient activation | `POST /patient-auth/activation/request-otp`, then `POST /patient-auth/activation/verify-otp` |
| Patient login | `POST /patient-auth/login/request-otp`, then `POST /patient-auth/login/verify-otp` |
| PIN reset | `POST /patient-auth/pin-reset/request-otp`, then `POST /patient-auth/pin-reset/verify-otp` |
| Mobile session refresh | `POST /patient-auth/mobile/refresh` (rotating refresh token stored in SecureStore) |
| Logout | `POST /auth/logout` |
| Patient details | `GET /patient/me` |
| Patient care plan / tasks / meds / approved lab summaries | `GET /patient/care` |
| Patient vitals | `GET /patients/:patientId/vitals` |
| Patient appointments | `GET /patients/:patientId/appointments` |
| Request appointment | `POST /patients/:patientId/appointments` |
| Lab documents | `GET /patients/:patientId/lab-documents` |
| Lab result details | `GET /patients/:patientId/lab-documents/:documentId/results` |
| Lab interpretation | `GET /patients/:patientId/lab-documents/:documentId/interpretation` |

These paths are reused from the frontend wrappers in the uploaded archive. Backend route-level authorization and exact response schemas were not supplied, so verify patient-role authorization in the backend before pilot use.

## Backend contract gaps to verify

### 1. Native session refresh

The existing Next.js auth client obtains an access token from `POST /auth/login` but refreshes using a browser cookie at `POST /auth/refresh`. Browser cookie/session behavior is not safely assumed to work the same way in React Native. This MVP securely persists the access token with `expo-secure-store` and returns to login after a 401. Before production, add/verify a mobile refresh-token exchange (prefer rotating refresh tokens with revocation) and store the refresh token securely; do not rely on a browser-only cookie flow.

### 2. Adherence meter

The uploaded patient UI contract does not expose a patient-safe adherence summary. The app looks only for `patientCare.adherenceSummary` with `{ percentage, period?, label? }`. Until the backend returns this from the existing adherence engine, the app shows a neutral unavailable state. It never derives adherence from care-plan task completion or invents a score. If your backend already uses a different patient-safe field name, map that exact field in `src/api/types.ts` and the Home screen after checking the backend schema.

### 3. Clinic contact

The uploaded `/patient/me` frontend response type exposed `{ patient, account }`, with no clinic phone contract. The app accepts an optional `clinicContact: { name?, phone?, whatsapp? }` from `/patient/me`. For a single-clinic local pilot only, optional `EXPO_PUBLIC_CLINIC_PHONE` and `EXPO_PUBLIC_CLINIC_WHATSAPP` can be used. Do not ship one global clinic phone for a multi-clinic deployment.

### 4. Appointment availability

The uploaded frontend has `POST /patients/:patientId/appointments` accepting `{ startsAt, type, reason? }`, but no patient slot-availability endpoint was found. The mobile UI therefore describes submission as a **request**, not a confirmed booking. The clinic must confirm/schedule it according to its existing workflow. Do not imply that a requested time is booked unless the backend response confirms it.

### 5. Laboratory reports

The report detail screen only displays rows where `reviewStatus === 'VERIFIED'` and the patient explanation only when `clinicianReviewStatus` is `APPROVED` or `MODIFIED` with a `patientApprovedSummary`. Unverified extraction candidates and pending AI interpretations are not shown as results or advice. The initial MVP shows structured results and approved explanations, not inline PDF rendering.

## Important implementation boundaries

- Only `PATIENT` accounts can enter the app.
- Patient tasks are read-only; this app does not provide a generic “mark complete” action.
- Care-plan progress (completed eligible tasks / total eligible tasks) is separate from adherence.
- Missing vitals, adherence values, lab values, appointment slots and clinic contact data are displayed as unavailable, not fabricated.
- The existing Next.js app and backend are not edited by this project.

## Build Android

```bash
npx expo run:android
```

For a Play Store release, configure EAS or the native Android signing credentials after API HTTPS, auth refresh, clinic contact and route authorization are verified.

## Windows setup

PowerShell:

```powershell
Copy-Item .env.example .env
npm install
npx expo install --fix
npx expo-doctor
npx expo start
```

Open the project folder in Android Studio only if you need to inspect/build native Android files. The normal Expo development flow is started from the project terminal and can launch the Android Studio emulator with `a`.

See `ANDROID_TEST_CHECKLIST.md` for end-to-end device checks and `BACKEND_CONTRACT_CHECKLIST.md` for backend ownership/session checks.
## Dependency installation note

This project targets Expo SDK 58, which is paired with React 19.3.0. `react-dom` is pinned to **19.3.0** as well so npm does not auto-resolve `react-dom@19.3.1` (which declares a React `^19.3.1` peer requirement) and create an `ERESOLVE` conflict. `react-dom` is only needed for Expo Router's optional web tooling; the Android app still renders with React Native.

If installation previously failed, remove the partial install and stale lockfile before reinstalling:

```powershell
Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue
Remove-Item -Force package-lock.json -ErrorAction SilentlyContinue
npm install
npx expo install --fix
npx expo-doctor
```

Do not use `--force` or `--legacy-peer-deps` for this conflict.



## Patient identity and OTP authentication

Patient app access uses a unique Activation ID per patient, a one-time clinic-generated activation code, phone OTP verification, and a patient-created six-digit PIN. Patient login requires Activation ID + PIN + OTP. Patient contact phone numbers are not unique; OTP challenges and sessions are tied to the individual patient identity. Activation code is handed directly to the patient by clinic staff and must not be sent over WhatsApp/SMS.
