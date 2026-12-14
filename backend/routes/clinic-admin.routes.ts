import type { Request } from 'express';
import { ApexCareReferral, CarePlan, CareTask, Patient, PatientReview, Subscription, User } from '../models.js';
import { requireOrganizationType, requireRoles } from '../auth.js';
import { authContext, protectedRouter } from './shared.js';

protectedRouter.get('/clinic/dashboard', requireOrganizationType('CLINIC'), requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const organizationId = auth.organizationId;
    const [activePatients, clinicians, coordinators, activeCarePlans, pendingReviews, overdueTasks, pendingApexCareReferrals, subscription, recentPatients] = await Promise.all([
      Patient.countDocuments({ organizationId, status: 'ACTIVE' }),
      User.countDocuments({ organizationId, status: 'ACTIVE', roles: 'CLINICIAN' }),
      User.countDocuments({ organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }),
      CarePlan.countDocuments({ organizationId, status: 'ACTIVE' }),
      PatientReview.countDocuments({ organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] } }),
      CareTask.countDocuments({ organizationId, status: 'OVERDUE' }),
      ApexCareReferral.countDocuments({ clinicOrganizationId: organizationId, status: 'PENDING_STAFF' }),
      Subscription.findOne({ organizationId, status: 'ACTIVE' }).select('activePatientLimit activePatientCount planCode status').lean(),
      Patient.find({ organizationId, status: 'ACTIVE' }).sort({ createdAt: -1 }).limit(5).select('name medicalRecordNumber enrollmentStatus createdAt').lean(),
    ]);
    const patientLimit = subscription?.activePatientLimit ?? 0;
    const patientCount = subscription?.activePatientCount ?? activePatients;
    res.json({ data: {
      patients: { active: activePatients },
      team: { clinicians, coordinators, active: clinicians + coordinators },
      care: { activeCarePlans, pendingReviews, overdueTasks, pendingApexCareReferrals },
      capacity: {
        planCode: subscription?.planCode ?? null,
        available: patientLimit > 0 ? Math.max(0, patientLimit - patientCount) : null,
        utilizationPercent: patientLimit > 0 ? Math.round((patientCount / patientLimit) * 100) : null,
      },
      recentPatients,
    } });
  } catch (error) { next(error); }
});
