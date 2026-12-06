import { expect, test } from '@playwright/test';

test('clinic admin configures hypertension OPD routes from the dashboard', async ({ page }) => {
  let saved = false;
  let updatePayload: Record<string, unknown> | undefined;
  await page.addInitScript(() => localStorage.setItem('apexcare_token', 'e2e-token'));
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace('/api/v1', '');
    if (path === '/me') return route.fulfill({ json: { data: { id: 'admin-1', name: 'Clinic Admin', email: 'admin@test.local', roles: ['CLINIC_ADMIN'], organizationId: 'clinic-1', mustChangePassword: false } } });
    if (path === '/patients') return route.fulfill({ json: { data: [] } });
    if (path === '/subscription') return route.fulfill({ json: { data: { planCode: 'BASIC', status: 'ACTIVE', activePatientCount: 0, activePatientLimit: 100, availablePatientSlots: 100, currentPeriodEnd: '2027-01-01T00:00:00Z' } } });
    if (path === '/clinic-team') return route.fulfill({ json: { data: [{ _id: 'clinician-1', name: 'Assigned Backup', email: 'clinician@test.local', roles: ['CLINICIAN'], status: 'ACTIVE' }] } });
    if (path === '/care-queue') return route.fulfill({ json: { data: { counts: { overdueVisits: 0, incompleteLabs: 0, missedCareTasks: 0, pendingReviews: 0 }, overdueVisits: [], incompleteLabs: [], missedCareTasks: [], tasks: [], reviews: [] } } });
    if (path === '/opd-triage/status') return route.fulfill({ json: { data: { enabled: saved, configured: saved, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1' } } });
    if (path === '/opd-triage/routing' && route.request().method() === 'GET') return route.fulfill({ json: { data: { emergencyRouteName: '', emergencyContact: '', paediatricRouteName: '', paediatricContact: '', obstetricRouteName: '', obstetricContact: '', backupClinicianId: '', redAcknowledgementTimeoutSeconds: 60, orangeAcknowledgementTimeoutSeconds: 300 } } });
    if (path === '/opd-triage/routing' && route.request().method() === 'PATCH') {
      updatePayload = route.request().postDataJSON(); saved = true;
      return route.fulfill({ json: { data: { configured: true, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1', approvalReferencePresent: false } } });
    }
    return route.fulfill({ status: 404, json: { error: { message: `Unexpected E2E API request: ${path}` } } });
  });

  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Hypertension OPD routing' })).toBeVisible();
  await page.getByLabel('Emergency route').fill('Emergency department');
  await page.getByLabel('Emergency contact').fill('Emergency desk');
  await page.getByLabel('Paediatric route').fill('Paediatric service');
  await page.getByLabel('Paediatric contact').fill('Paediatric desk');
  await page.getByLabel('Obstetric route').fill('Obstetric service');
  await page.getByLabel('Obstetric contact').fill('Obstetric desk');
  await page.getByLabel('Backup clinician').selectOption('clinician-1');
  await page.getByRole('button', { name: 'Save clinic routing' }).click();

  await expect(page.getByText('Clinic routing saved. Hypertension OPD triage is enabled.')).toBeVisible();
  expect(updatePayload).toMatchObject({ emergencyRouteName: 'Emergency department', backupClinicianId: 'clinician-1', redAcknowledgementTimeoutSeconds: 60 });
});
