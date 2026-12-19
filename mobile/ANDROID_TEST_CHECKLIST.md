# Android test checklist

Run these checks against a development clinic API before using real patient data.

## Device and API connectivity

- [ ] `.env` points to the correct reachable API base URL.
- [ ] Android emulator uses the host mapping (`10.0.2.2`) rather than `localhost`.
- [ ] Physical Android device can reach the developer PC over the LAN.
- [ ] Backend CORS is not relied on for native requests; server authorization still validates the bearer token.
- [ ] Production API uses HTTPS.

## Authentication

- [ ] Valid PATIENT credentials sign in.
- [ ] A CLINICIAN / CLINIC_COORDINATOR / ADMIN account is rejected.
- [ ] Access token is stored in Expo SecureStore.
- [ ] Restarting the app restores the saved session.
- [ ] A 401 clears the saved token and returns to sign-in.
- [ ] Logout clears local token even if the network is unavailable.
- [ ] Verify backend mobile refresh-token support before production; current client does not assume browser cookies work in React Native.

## Home

- [ ] Care-plan progress is based only on completed and total eligible task values from the API.
- [ ] Adherence meter shows a backend-provided `adherenceSummary.percentage`, or a neutral unavailable state.
- [ ] Adherence is never derived from care-task counts.
- [ ] BP, pulse and weight show the latest actual recorded vitals, or an empty marker.
- [ ] Upcoming tasks and goals are read-only.
- [ ] No generic patient “mark complete” action is displayed.
- [ ] Upcoming appointment is shown only when present in the API response.

## Appointments

- [ ] Existing appointments load for the authenticated patient.
- [ ] Past/cancelled/completed appointments are visibly separated from upcoming appointments.
- [ ] Date/time validation rejects invalid and past values.
- [ ] Appointment request uses the authenticated patient's own patient ID.
- [ ] UI describes the submission as a request unless the backend confirms a booked slot.
- [ ] Backend rejects cross-patient appointment access.

## Reports

- [ ] Patient can only load their own lab documents.
- [ ] Report detail shows only `reviewStatus === VERIFIED` results.
- [ ] Patient explanation appears only after clinician review status is APPROVED or MODIFIED and `patientApprovedSummary` exists.
- [ ] Pending AI interpretation and unverified extraction are not shown as clinical results/advice.
- [ ] Backend rejects cross-patient report access.

## Profile and clinic contact

- [ ] Profile values match `/patient/me`.
- [ ] Missing profile fields display as not provided, not fabricated.
- [ ] Clinic call action appears only when a verified clinic phone is returned or configured for the single-clinic pilot.
- [ ] WhatsApp appears only when a configured clinic WhatsApp number exists.
- [ ] Emergency action opens the phone dialler for 112; it does not claim ApexCare provides emergency response.
