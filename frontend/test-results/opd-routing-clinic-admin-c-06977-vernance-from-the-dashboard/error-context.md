# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: opd-routing.spec.ts >> clinic admin configures hypertension triage governance from the dashboard
- Location: e2e\opd-routing.spec.ts:3:5

# Error details

```
Error: expect(received).toBe(expected) // Object.is equality

Expected: 3
Received: 5
```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - button "Open Next.js Dev Tools" [ref=e7] [cursor=pointer]
  - alert [ref=e11]
  - complementary [ref=e12]:
    - generic [ref=e17]:
      - generic [ref=e18]: ApexCare
      - text: Clinic intelligence
    - generic [ref=e24]:
      - generic [ref=e25]: Clinic administrator
      - generic [ref=e26]: Clinic operations
    - navigation [ref=e27]:
      - link "Overview" [ref=e28] [cursor=pointer]:
        - /url: /dashboard
      - link "Patients" [ref=e34] [cursor=pointer]:
        - /url: /patients
      - link "Revenue" [ref=e40] [cursor=pointer]:
        - /url: /clinic-revenue
      - link "Care team" [ref=e45] [cursor=pointer]:
        - /url: /team
      - link "Subscription" [ref=e49] [cursor=pointer]:
        - /url: /admin/subscription
    - generic [ref=e54]:
      - generic [ref=e55]: Clinic Admin
      - generic [ref=e56]: Clinic ID clinic-1
    - button "Sign out" [ref=e57] [cursor=pointer]
  - main [ref=e61]:
    - generic [ref=e62]:
      - generic [ref=e63]:
        - generic [ref=e64]: Clinic name unavailable
        - heading "Good morning." [level=1] [ref=e65]
        - paragraph [ref=e66]: A business and operations view of your chronic-care clinic.
        - paragraph [ref=e67]:
          - generic [ref=e68]: Signed in as Clinic Admin
          - generic [ref=e69]: "Clinic admin username: admin@test.local"
      - button "Notifications" [ref=e71] [cursor=pointer]
```

# Test source

```ts
  1  | import { expect, test } from '@playwright/test';
  2  | 
  3  | test('clinic admin configures hypertension triage governance from the dashboard', async ({ page }) => {
  4  |   let saved = false;
  5  |   let meCalls = 0;
  6  |   let refreshCalls = 0;
  7  |   let updatePayload: Record<string, unknown> | undefined;
  8  |   await page.route('**/api/v1/**', async (route) => {
  9  |     const url = new URL(route.request().url());
  10 |     const path = url.pathname.replace('/api/v1', '');
  11 |     if (path === '/auth/refresh') { refreshCalls += 1; return route.fulfill({ json: { data: { accessToken: `e2e-access-token-${refreshCalls}` } } }); }
  12 |     if (path === '/me') {
  13 |       meCalls += 1;
  14 |       if (meCalls === 1) return route.fulfill({ status: 401, json: { error: { code: 'AUTH_INVALID', message: 'Expired access token.' } } });
  15 |       return route.fulfill({ json: { data: { id: 'admin-1', name: 'Clinic Admin', email: 'admin@test.local', roles: ['CLINIC_ADMIN'], organizationId: 'clinic-1', mustChangePassword: false } } });
  16 |     }
  17 |     if (path === '/patients') return route.fulfill({ json: { data: [] } });
  18 |     if (path === '/subscription') return route.fulfill({ json: { data: { planCode: 'BASIC', status: 'ACTIVE', activePatientCount: 0, activePatientLimit: 100, availablePatientSlots: 100, currentPeriodEnd: '2027-01-01T00:00:00Z' } } });
  19 |     if (path === '/clinic-team') return route.fulfill({ json: { data: [{ _id: 'clinician-1', name: 'Assigned Backup', email: 'clinician@test.local', roles: ['CLINICIAN'], status: 'ACTIVE' }] } });
  20 |     if (path === '/care-queue') return route.fulfill({ json: { data: { counts: { overdueVisits: 0, incompleteLabs: 0, missedCareTasks: 0, pendingReviews: 0 }, overdueVisits: [], incompleteLabs: [], missedCareTasks: [], tasks: [], reviews: [] } } });
  21 |     if (path === '/opd-triage/status') return route.fulfill({ json: { data: { enabled: saved, configured: saved, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1' } } });
  22 |     if (path === '/opd-triage/routing' && route.request().method() === 'GET') return route.fulfill({ json: { data: { backupClinicianId: '', redAcknowledgementTimeoutSeconds: 60, orangeAcknowledgementTimeoutSeconds: 300 } } });
  23 |     if (path === '/opd-triage/routing' && route.request().method() === 'PATCH') {
  24 |       updatePayload = route.request().postDataJSON(); saved = true;
  25 |       return route.fulfill({ json: { data: { configured: true, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1', approvalReferencePresent: false } } });
  26 |     }
  27 |     return route.fulfill({ status: 404, json: { error: { message: `Unexpected E2E API request: ${path}` } } });
  28 |   });
  29 | 
  30 |   await page.goto('/dashboard');
  31 |   await expect.poll(() => refreshCalls).toBe(2);
> 32 |   expect(meCalls).toBe(3);
     |                   ^ Error: expect(received).toBe(expected) // Object.is equality
  33 |   await expect(page.getByRole('heading', { name: 'Hypertension triage readiness' })).toBeVisible();
  34 |   await page.getByLabel('Backup clinician').selectOption('clinician-1');
  35 |   await page.getByRole('button', { name: 'Save governance settings' }).click();
  36 | 
  37 |   await expect(page.getByText('Governance settings saved. Hypertension OPD triage is enabled.')).toBeVisible();
  38 |   expect(updatePayload).toEqual({ backupClinicianId: 'clinician-1', redAcknowledgementTimeoutSeconds: 60, orangeAcknowledgementTimeoutSeconds: 300 });
  39 | });
  40 | 
```