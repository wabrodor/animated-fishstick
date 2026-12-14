import { expect, test } from '@playwright/test';

test('clinic admin configures hypertension triage governance from the dashboard', async ({ page }) => {
  let saved = false;
  let meCalls = 0;
  let refreshCalls = 0;
  let updatePayload: Record<string, unknown> | undefined;
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    if (path === '/auth/refresh') { refreshCalls += 1; return route.fulfill({ json: { data: { accessToken: `e2e-access-token-${refreshCalls}` } } }); }
    if (path === '/me') {
      meCalls += 1;
      if (meCalls === 1) return route.fulfill({ status: 401, json: { error: { code: 'AUTH_INVALID', message: 'Expired access token.' } } });
      return route.fulfill({ json: { data: { id: 'admin-1', name: 'Clinic Admin', email: 'admin@test.local', roles: ['CLINIC_ADMIN'], organizationId: 'clinic-1', mustChangePassword: false } } });
    }
    if (path === '/patients') return route.fulfill({ json: { data: [] } });
    if (path === '/subscription') return route.fulfill({ json: { data: { planCode: 'BASIC', status: 'ACTIVE', activePatientCount: 0, activePatientLimit: 100, availablePatientSlots: 100, currentPeriodEnd: '2027-01-01T00:00:00Z' } } });
    if (path === '/clinic-team') return route.fulfill({ json: { data: [{ _id: 'clinician-1', name: 'Assigned Backup', email: 'clinician@test.local', roles: ['CLINICIAN'], status: 'ACTIVE' }] } });
    if (path === '/care-queue') return route.fulfill({ json: { data: { counts: { overdueVisits: 0, incompleteLabs: 0, missedCareTasks: 0, pendingReviews: 0 }, overdueVisits: [], incompleteLabs: [], missedCareTasks: [], tasks: [], reviews: [] } } });
    if (path === '/opd-triage/status') return route.fulfill({ json: { data: { enabled: saved, configured: saved, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1' } } });
    if (path === '/opd-triage/routing' && route.request().method() === 'GET') return route.fulfill({ json: { data: { backupClinicianId: '', redAcknowledgementTimeoutSeconds: 60, orangeAcknowledgementTimeoutSeconds: 300 } } });
    if (path === '/opd-triage/routing' && route.request().method() === 'PATCH') {
      updatePayload = route.request().postDataJSON(); saved = true;
      return route.fulfill({ json: { data: { configured: true, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1', approvalReferencePresent: false } } });
    }
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected E2E API request: ${path}` } } });
  });

  await page.goto('/dashboard');
  await expect.poll(() => refreshCalls).toBe(2);
  expect(meCalls).toBe(3);
  await expect(page.getByRole('heading', { name: 'Hypertension triage readiness' })).toBeVisible();
  await page.getByLabel('Backup clinician').selectOption('clinician-1');
  await page.getByRole('button', { name: 'Save governance settings' }).click();

  await expect(page.getByText('Governance settings saved. Hypertension OPD triage is enabled.')).toBeVisible();
  expect(updatePayload).toEqual({ backupClinicianId: 'clinician-1', redAcknowledgementTimeoutSeconds: 60, orangeAcknowledgementTimeoutSeconds: 300 });
});
