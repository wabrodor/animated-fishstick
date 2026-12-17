import mongoose from 'mongoose';
import type { Request } from 'express';
import { requireOrganizationType, requireRoles } from '../auth.js';
import {
  ApexCareEnrollment,
  ApexCareReferral,
  ApexCareExpertOpinion,
  CarePlanDraft,
  NutritionPlan,
  Organization,
  Patient,
  ServiceCase,
  User,
} from '../models.js';
import { authContext, protectedRouter, routeParam } from './shared.js';

function asObjectId(value: string) {
  return new mongoose.Types.ObjectId(value);
}

function pageNumber(value: unknown, fallback: number, maximum: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(maximum, Math.floor(parsed))) : fallback;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Coordinator clinic portfolio. Clinics are discovered only through records
 * linked to the authenticated ApexCare organization; this is not a global
 * clinic directory.
 */
protectedRouter.get('/apexcare/clinics/overview', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const apexcareOrganizationId = asObjectId(auth.organizationId);
    const now = new Date();

    const [enrollmentStats, referralStats, serviceStats, expertOpinionStats, nutritionReviewStats, enrollmentClinicIds, referralClinicIds, serviceClinicIds, expertClinicIds, nutritionClinicIds] = await Promise.all([
      ApexCareEnrollment.aggregate([
        { $match: { apexcareOrganizationId, status: 'ACTIVE' } },
        { $group: {
          _id: '$clinicOrganizationId',
          activeEnrollments: { $sum: 1 },
          contactPending: { $sum: { $cond: [{ $in: [{ $ifNull: ['$coordinatorCallStatus', 'PENDING'] }, ['PENDING', 'NO_ANSWER', 'ESCALATED']] }, 1, 0] } },
          historyIncomplete: { $sum: { $cond: [{ $in: [{ $ifNull: ['$generalHistoryStatus', 'NOT_STARTED'] }, ['NOT_STARTED', 'IN_PROGRESS']] }, 1, 0] } },
          carePlanFailed: { $sum: { $cond: [{ $and: [
            { $eq: ['$carePlanGenerationStatus', 'FAILED'] },
            { $eq: [{ $ifNull: ['$returnedCarePlanDraftId', null] }, null] },
          ] }, 1, 0] } },
          returnedCarePlans: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$returnedCarePlanDraftId', null] }, null] }, 1, 0] } },
        } },
      ]),
      ApexCareReferral.aggregate([
        { $match: { apexcareOrganizationId, status: 'PENDING_STAFF' } },
        { $group: { _id: '$clinicOrganizationId', pendingReferrals: { $sum: 1 } } },
      ]),
      ServiceCase.aggregate([
        { $match: { apexcareOrganizationId, status: { $in: ['REQUESTED', 'ASSIGNED', 'SCHEDULED'] } } },
        { $group: { _id: '$clinicOrganizationId', serviceBacklog: { $sum: 1 } } },
      ]),
      ApexCareExpertOpinion.aggregate([
        { $match: { apexcareOrganizationId, status: 'APEXCARE_REVIEW' } },
        { $group: { _id: '$clinicOrganizationId', clinicianRequests: { $sum: 1 } } },
      ]),
      NutritionPlan.aggregate([
        { $match: { apexcareOrganizationId, status: 'ACTIVE', nextReviewAt: { $lte: now } } },
        { $group: { _id: '$clinicOrganizationId', nutritionReviewsDue: { $sum: 1 } } },
      ]),
      ApexCareEnrollment.distinct('clinicOrganizationId', { apexcareOrganizationId }),
      ApexCareReferral.distinct('clinicOrganizationId', { apexcareOrganizationId }),
      ServiceCase.distinct('clinicOrganizationId', { apexcareOrganizationId }),
      ApexCareExpertOpinion.distinct('clinicOrganizationId', { apexcareOrganizationId }),
      NutritionPlan.distinct('clinicOrganizationId', { apexcareOrganizationId }),
    ]);

    const clinicIds = Array.from(new Set([
      ...enrollmentClinicIds,
      ...referralClinicIds,
      ...serviceClinicIds,
      ...expertClinicIds,
      ...nutritionClinicIds,
    ].filter(Boolean).map((id) => String(id))));

    if (!clinicIds.length) {
      res.json({ data: {
        clinics: [],
        totals: { clinics: 0, activeEnrollments: 0, pendingReferrals: 0, contactPending: 0, historyIncomplete: 0, carePlanFailed: 0, returnedCarePlans: 0, serviceBacklog: 0, clinicianRequests: 0, nutritionReviewsDue: 0 },
        generatedAt: now.toISOString(),
      } });
      return;
    }

    const [clinicOrganizations] = await Promise.all([
      Organization.find({ _id: { $in: clinicIds }, type: 'CLINIC' }).select('name status addressLine1 addressLine2 city district state postalCode phone').sort({ name: 1 }).lean(),
    ]);
    const byClinic = new Map<string, Record<string, number>>();
    const mergeStats = (rows: Array<Record<string, unknown>>) => {
      for (const row of rows) {
        const key = String(row._id);
        const current = byClinic.get(key) || {};
        for (const [field, value] of Object.entries(row)) {
          if (field !== '_id' && typeof value === 'number') current[field] = value;
        }
        byClinic.set(key, current);
      }
    };
    mergeStats(enrollmentStats);
    mergeStats(referralStats);
    mergeStats(serviceStats);
    mergeStats(expertOpinionStats);
    mergeStats(nutritionReviewStats);

    const clinics = clinicOrganizations.map((clinic) => {
      const metrics = byClinic.get(String(clinic._id)) || {};
      const item = {
        _id: String(clinic._id),
        name: clinic.name,
        status: clinic.status,
        addressLine1: clinic.addressLine1,
        addressLine2: clinic.addressLine2,
        city: clinic.city,
        district: clinic.district,
        state: clinic.state,
        postalCode: clinic.postalCode,
        phone: clinic.phone,
        activeEnrollments: metrics.activeEnrollments || 0,
        pendingReferrals: metrics.pendingReferrals || 0,
        contactPending: metrics.contactPending || 0,
        historyIncomplete: metrics.historyIncomplete || 0,
        carePlanFailed: metrics.carePlanFailed || 0,
        returnedCarePlans: metrics.returnedCarePlans || 0,
        serviceBacklog: metrics.serviceBacklog || 0,
        clinicianRequests: metrics.clinicianRequests || 0,
        nutritionReviewsDue: metrics.nutritionReviewsDue || 0,
      };
      return {
        ...item,
        openWorkItems: item.contactPending + item.historyIncomplete + item.carePlanFailed + item.returnedCarePlans + item.serviceBacklog + item.clinicianRequests + item.nutritionReviewsDue,
      };
    });

    const totals = clinics.reduce((sum, clinic) => ({
      clinics: sum.clinics + 1,
      activeEnrollments: sum.activeEnrollments + clinic.activeEnrollments,
      pendingReferrals: sum.pendingReferrals + clinic.pendingReferrals,
      contactPending: sum.contactPending + clinic.contactPending,
      historyIncomplete: sum.historyIncomplete + clinic.historyIncomplete,
      carePlanFailed: sum.carePlanFailed + clinic.carePlanFailed,
      returnedCarePlans: sum.returnedCarePlans + clinic.returnedCarePlans,
      serviceBacklog: sum.serviceBacklog + clinic.serviceBacklog,
      clinicianRequests: sum.clinicianRequests + clinic.clinicianRequests,
      nutritionReviewsDue: sum.nutritionReviewsDue + clinic.nutritionReviewsDue,
    }), { clinics: 0, activeEnrollments: 0, pendingReferrals: 0, contactPending: 0, historyIncomplete: 0, carePlanFailed: 0, returnedCarePlans: 0, serviceBacklog: 0, clinicianRequests: 0, nutritionReviewsDue: 0 });

    res.json({ data: { clinics, totals, generatedAt: now.toISOString() } });
  } catch (error) { next(error); }
});

/**
 * Read-only nutrition review monitor for the central coordinator. It returns
 * active plans that are due or due within the requested window, not the full
 * active nutrition-plan population.
 */
protectedRouter.get('/apexcare/nutrition-review-tracking', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const now = new Date();
    const windowDays = pageNumber(req.query.windowDays, 30, 90);
    const page = pageNumber(req.query.page, 1, 10000);
    const limit = pageNumber(req.query.limit, 25, 50);
    const scope = typeof req.query.scope === 'string' ? req.query.scope.toUpperCase() : 'ALL';
    if (!['ALL', 'DUE', 'UPCOMING'].includes(scope)) {
      res.status(422).json({ error: { code: 'INVALID_REVIEW_SCOPE', message: 'Review scope must be ALL, DUE or UPCOMING.' } });
      return;
    }

    const filter: Record<string, unknown> = {
      apexcareOrganizationId: asObjectId(auth.organizationId),
      status: 'ACTIVE',
    };
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) {
        res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } });
        return;
      }
      filter.clinicOrganizationId = asObjectId(clinicId);
    }
    const windowEnd = new Date(now.getTime() + windowDays * 24 * 60 * 60 * 1000);
    if (scope === 'DUE') filter.nextReviewAt = { $lte: now };
    else if (scope === 'UPCOMING') filter.nextReviewAt = { $gt: now, $lte: windowEnd };
    else filter.nextReviewAt = { $lte: windowEnd };

    const dueFilter = { ...filter, nextReviewAt: { $lte: now } };
    const upcomingFilter = { ...filter, nextReviewAt: { $gt: now, $lte: windowEnd } };
    const [total, dueCount, upcomingCount, plans] = await Promise.all([
      NutritionPlan.countDocuments(filter),
      NutritionPlan.countDocuments({ ...dueFilter, status: 'ACTIVE' }),
      NutritionPlan.countDocuments({ ...upcomingFilter, status: 'ACTIVE' }),
      NutritionPlan.find(filter).sort({ nextReviewAt: 1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ]);

    const [patients, clinics, dietitians] = plans.length ? await Promise.all([
      Patient.find({ $or: plans.map((plan) => ({ _id: plan.patientId, organizationId: plan.clinicOrganizationId })), status: 'ACTIVE' })
        .select('name medicalRecordNumber').lean(),
      Organization.find({ _id: { $in: plans.map((plan) => plan.clinicOrganizationId) }, type: 'CLINIC' }).select('name status').lean(),
      User.find({ _id: { $in: plans.map((plan) => plan.createdByUserId) }, organizationId: auth.organizationId, status: 'ACTIVE' }).select('name').lean(),
    ]) : [[], [], []];

    const patientById = new Map(patients.map((item) => [String(item._id), item]));
    const clinicById = new Map(clinics.map((item) => [String(item._id), item]));
    const dietitianById = new Map(dietitians.map((item) => [String(item._id), item]));
    const items = plans.flatMap((plan) => {
      const patient = patientById.get(String(plan.patientId));
      const clinic = clinicById.get(String(plan.clinicOrganizationId));
      if (!patient || !clinic) return [];
      const nextReviewAt = new Date(plan.nextReviewAt);
      const isDue = nextReviewAt.getTime() <= now.getTime();
      return [{
        _id: String(plan._id),
        enrollmentId: String(plan.enrollmentId),
        patientId: String(plan.patientId),
        clinic: { _id: String(clinic._id), name: clinic.name },
        patient: { _id: String(patient._id), name: patient.name, medicalRecordNumber: patient.medicalRecordNumber },
        dietitianName: dietitianById.get(String(plan.createdByUserId))?.name || null,
        version: plan.version,
        planStatus: plan.status,
        reviewReason: plan.reviewReason,
        carePlanAttached: Boolean(plan.carePlanId),
        nextReviewAt: nextReviewAt.toISOString(),
        reviewStatus: isDue ? 'DUE' : 'UPCOMING',
        daysOverdue: isDue ? Math.max(0, Math.floor((now.getTime() - nextReviewAt.getTime()) / (24 * 60 * 60 * 1000))) : 0,
        createdAt: plan.createdAt,
      }];
    });

    res.json({ data: {
      items,
      summary: { due: dueCount, upcoming: upcomingCount, windowDays },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    } });
  } catch (error) { next(error); }
});


/**
 * Paginated coordinator patient directory. Each row is an ApexCare enrollment
 * relationship, not an unscoped clinic patient record. The authenticated
 * ApexCare organization is always part of the query; clinicId is only a filter.
 */
protectedRouter.get('/apexcare/patients', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const apexcareOrganizationId = asObjectId(auth.organizationId);
    const page = pageNumber(req.query.page, 1, 100000);
    const limit = pageNumber(req.query.limit, 25, 100);
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const requestedStatus = typeof req.query.status === 'string' ? req.query.status.toUpperCase() : 'ALL';
    const allowedStatuses = ['ALL', 'PENDING', 'ACTIVE', 'PAUSED', 'ENDED'];
    if (!allowedStatuses.includes(requestedStatus)) {
      res.status(422).json({ error: { code: 'INVALID_ENROLLMENT_STATUS', message: 'Enrollment status must be ALL, PENDING, ACTIVE, PAUSED or ENDED.' } });
      return;
    }

    const filter: Record<string, unknown> = { apexcareOrganizationId };
    if (requestedStatus !== 'ALL') filter.status = requestedStatus;
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) {
        res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } });
        return;
      }
      filter.clinicOrganizationId = asObjectId(clinicId);
    }

    if (query) {
      const clinicIds = filter.clinicOrganizationId
        ? [filter.clinicOrganizationId]
        : await ApexCareEnrollment.distinct('clinicOrganizationId', { apexcareOrganizationId });
      if (!clinicIds.length) {
        res.json({ data: { items: [], pagination: { page, limit, total: 0, pages: 0 } } });
        return;
      }
      const expression = new RegExp(escapeRegex(query), 'i');
      const matchingPatients = await Patient.find({
        organizationId: { $in: clinicIds },
        $or: [
          { 'name.first': expression },
          { 'name.last': expression },
          { medicalRecordNumber: expression },
          { phone: expression },
        ],
      }).select('_id').limit(5000).lean();
      if (!matchingPatients.length) {
        res.json({ data: { items: [], pagination: { page, limit, total: 0, pages: 0 } } });
        return;
      }
      filter.patientId = { $in: matchingPatients.map((patient) => patient._id) };
    }

    const [total, enrollments] = await Promise.all([
      ApexCareEnrollment.countDocuments(filter),
      ApexCareEnrollment.find(filter).sort({ updatedAt: -1, createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ]);

    const [patients, clinics, plans] = enrollments.length ? await Promise.all([
      Patient.find({ $or: enrollments.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })) })
        .select('name medicalRecordNumber phone whatsapp preferredLanguage communicationPreferences enrollmentStatus conditions status').lean(),
      Organization.find({ _id: { $in: enrollments.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' }).select('name status').lean(),
      NutritionPlan.find({
        apexcareOrganizationId,
        enrollmentId: { $in: enrollments.map((item) => item._id) },
        status: { $in: ['READY', 'ACTIVE'] },
      }).sort({ version: -1, createdAt: -1 }).lean(),
    ]) : [[], [], []];

    const patientById = new Map(patients.map((item) => [String(item._id), item]));
    const clinicById = new Map(clinics.map((item) => [String(item._id), item]));
    const planByEnrollment = new Map<string, typeof plans[number]>();
    for (const plan of plans) {
      if (!planByEnrollment.has(String(plan.enrollmentId))) planByEnrollment.set(String(plan.enrollmentId), plan);
    }

    const items = enrollments.flatMap((enrollment) => {
      const patient = patientById.get(String(enrollment.patientId));
      const clinic = clinicById.get(String(enrollment.clinicOrganizationId));
      if (!patient || !clinic) return [];
      const plan = planByEnrollment.get(String(enrollment._id));
      const rawHistoryStatus = String(enrollment.generalHistoryStatus || 'NOT_STARTED');
      const generalHistoryStatus = ['RECORDED', 'PENDING_REVIEW', 'COMPLETED', 'DECLINED'].includes(rawHistoryStatus) ? 'RECORDED' : rawHistoryStatus;
      return [{
        enrollmentId: String(enrollment._id),
        patientId: String(patient._id),
        clinic: { _id: String(clinic._id), name: clinic.name, status: clinic.status },
        patient: {
          _id: String(patient._id),
          name: patient.name,
          medicalRecordNumber: patient.medicalRecordNumber,
          phone: patient.phone,
          whatsapp: patient.whatsapp,
          preferredLanguage: patient.preferredLanguage,
          communicationPreferences: patient.communicationPreferences ?? { phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM' },
          enrollmentStatus: patient.enrollmentStatus,
          conditions: patient.conditions,
          status: patient.status,
        },
        enrollment: {
          status: enrollment.status,
          enrolledAt: enrollment.enrolledAt,
          coordinatorCallStatus: enrollment.coordinatorCallStatus || 'PENDING',
          coordinatorCallDueAt: enrollment.coordinatorCallDueAt,
          generalHistoryStatus,
          carePlanGenerationStatus: enrollment.carePlanGenerationStatus || 'NOT_STARTED',
          returnedCarePlanDraftId: enrollment.returnedCarePlanDraftId ? String(enrollment.returnedCarePlanDraftId) : null,
          dietitianAssessmentStatus: enrollment.dietitianAssessmentStatus || 'PENDING',
        },
        nutritionPlan: plan ? {
          _id: String(plan._id),
          version: plan.version,
          status: plan.status,
          carePlanAttached: Boolean(plan.carePlanId),
          nextReviewAt: plan.nextReviewAt,
        } : null,
        updatedAt: enrollment.updatedAt,
      }];
    });

    res.json({ data: { items, pagination: { page, limit, total, pages: Math.ceil(total / limit) } } });
  } catch (error) { next(error); }
});

/**
 * Read-only central coordination summary for one enrollment relationship.
 * The enrollment ID binds patient and clinic; no browser-supplied patient ID
 * can be used to cross a clinic or ApexCare organization boundary.
 */
protectedRouter.get('/apexcare/enrollments/:enrollmentId/coordination-summary', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollment = await ApexCareEnrollment.findOne({
      _id: routeParam(req.params.enrollmentId, 'enrollmentId'),
      apexcareOrganizationId: auth.organizationId,
    }).lean();
    if (!enrollment) {
      res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'ApexCare enrollment not found.' } });
      return;
    }

    const [patient, clinic, nutritionPlan, serviceCases, expertOpinions, returnedDraft] = await Promise.all([
      Patient.findOne({ _id: enrollment.patientId, organizationId: enrollment.clinicOrganizationId })
        .select('name medicalRecordNumber phone whatsapp preferredLanguage communicationPreferences enrollmentStatus conditions status').lean(),
      Organization.findOne({ _id: enrollment.clinicOrganizationId, type: 'CLINIC' }).select('name status').lean(),
      NutritionPlan.findOne({ apexcareOrganizationId: auth.organizationId, enrollmentId: enrollment._id, status: { $in: ['READY', 'ACTIVE'] } }).sort({ version: -1 }).lean(),
      ServiceCase.find({ apexcareOrganizationId: auth.organizationId, clinicOrganizationId: enrollment.clinicOrganizationId, patientId: enrollment.patientId, status: { $nin: ['COMPLETED', 'CANCELLED'] } })
        .sort({ createdAt: -1 }).limit(10).select('service status reason assignedApexcareUserId createdAt updatedAt').lean(),
      ApexCareExpertOpinion.find({ apexcareOrganizationId: auth.organizationId, clinicOrganizationId: enrollment.clinicOrganizationId, patientId: enrollment.patientId, status: { $ne: 'CLOSED' } })
        .sort({ requestedAt: -1 }).limit(10).select('status requestedAt verdict clinicianDecision').lean(),
      enrollment.returnedCarePlanDraftId
        ? CarePlanDraft.findOne({
          _id: enrollment.returnedCarePlanDraftId,
          patientId: enrollment.patientId,
          organizationId: enrollment.clinicOrganizationId,
          status: 'REJECTED',
        }).select('rejectionReason rejectedAt status').lean()
        : Promise.resolve(null),
    ]);

    if (!patient || !clinic) {
      res.status(404).json({ error: { code: 'APEXCARE_PATIENT_CONTEXT_NOT_FOUND', message: 'The patient or originating clinic could not be found for this enrollment.' } });
      return;
    }
    const rawHistoryStatus = String(enrollment.generalHistoryStatus || 'NOT_STARTED');
    const generalHistoryStatus = ['RECORDED', 'PENDING_REVIEW', 'COMPLETED', 'DECLINED'].includes(rawHistoryStatus) ? 'RECORDED' : rawHistoryStatus;
    res.json({ data: {
      enrollment: {
        _id: String(enrollment._id),
        status: enrollment.status,
        enrolledAt: enrollment.enrolledAt,
        coordinatorCallStatus: enrollment.coordinatorCallStatus || 'PENDING',
        coordinatorCallDueAt: enrollment.coordinatorCallDueAt,
        generalHistoryStatus,
        carePlanGenerationStatus: enrollment.carePlanGenerationStatus || 'NOT_STARTED',
        carePlanGenerationError: enrollment.carePlanGenerationError,
        returnedCarePlanDraftId: enrollment.returnedCarePlanDraftId ? String(enrollment.returnedCarePlanDraftId) : null,
        dietitianAssessmentStatus: enrollment.dietitianAssessmentStatus || 'PENDING',
      },
      clinic: { _id: String(clinic._id), name: clinic.name, status: clinic.status },
      patient: {
        _id: String(patient._id),
        name: patient.name,
        medicalRecordNumber: patient.medicalRecordNumber,
        phone: patient.phone,
        whatsapp: patient.whatsapp,
        preferredLanguage: patient.preferredLanguage,
        communicationPreferences: patient.communicationPreferences ?? { phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM' },
        enrollmentStatus: patient.enrollmentStatus,
        conditions: patient.conditions,
        status: patient.status,
      },
      nutritionPlan: nutritionPlan ? {
        _id: String(nutritionPlan._id),
        version: nutritionPlan.version,
        status: nutritionPlan.status,
        carePlanAttached: Boolean(nutritionPlan.carePlanId),
        nextReviewAt: nutritionPlan.nextReviewAt,
      } : null,
      serviceCases: serviceCases.map((item) => ({
        _id: String(item._id), service: item.service, status: item.status, reason: item.reason,
        assignedApexcareUserId: item.assignedApexcareUserId ? String(item.assignedApexcareUserId) : null,
        createdAt: item.createdAt, updatedAt: item.updatedAt,
      })),
      clinicianRequests: expertOpinions.map((item) => ({
        _id: String(item._id), status: item.status, requestedAt: item.requestedAt,
        verdict: item.verdict, clinicianDecision: item.clinicianDecision,
      })),
      returnedCarePlan: returnedDraft ? {
        _id: String(returnedDraft._id), status: returnedDraft.status,
        rejectionReason: returnedDraft.rejectionReason, rejectedAt: returnedDraft.rejectedAt,
      } : null,
    } });
  } catch (error) { next(error); }
});
