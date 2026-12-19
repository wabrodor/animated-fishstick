# Patient login 401 fix

The mobile API client now treats `POST /auth/login` differently from a 401 returned by an authenticated endpoint. It preserves the backend's error message and does not clear/broadcast an expired session for a failed login.

The backend route available in the supplied ApexCare source returns HTTP 401 with `INVALID_CREDENTIALS` and the message `Invalid email or password.` when the user is missing, inactive, password verification fails, or the linked organization is inactive. The response body is 79 bytes, matching the 79-byte response in the supplied log.

## What to check

1. Use the same email and password that successfully work at the existing web `/patient/login` screen.
2. Confirm the patient has a corresponding `User` account with the `PATIENT` role. A Patient record by itself is not necessarily a login account.
3. Confirm `User.status` is `ACTIVE`.
4. Confirm the linked `Organization.status` is `ACTIVE`.
5. Do not send a patient's phone number unless it is also the account's email; the backend login route looks up `User.email`.

This app change improves the error displayed. It cannot fix incorrect credentials or an inactive/missing backend account.
