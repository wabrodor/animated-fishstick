import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import type { Request, Response, NextFunction } from 'express';
import { requireRoles, type AuthenticatedRequest } from '../auth.js';
import {
  AIAnalysis,
  ApexCareEnrollment,
  ApexCareGeneralHistory,
  LabInterpretation,
  LabResult,
  MedicationHistory,
  MedicationRecord,
  MedicineCatalogue,
  Patient,
} from '../models.js';
import { buildMedicationSafetyReviewContext } from '../medicine/safety-review.js';
import { runMedicationSafetyScreening } from '../medicine/medication-safety-engine.js';
import { buildMedicationSafetyNarrative } from '../ai.js';
import { protectedRouter, routeParam } from './shared.js';

async function getAssignedPatientContext(req: Request) {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth || auth.organizationType !== 'CLINIC' || !auth.roles.includes('CLINICIAN')) {
    return { error: 'CLINIC_CONTEXT_REQUIRED' as const };
  }
  const patientId = routeParam(req.params.patientId, 'patientId');
  const patient = await Patient.findOne({
    _id: patientId,
    organizationId: auth.organizationId,
    status: 'ACTIVE',
    assignedClinicianId: auth.userId,
  }).select('_id organizationId apexcareOrganizationId conditions labAiProcessingConsent').lean();
  if (!patient) return { error: 'PATIENT_NOT_FOUND' as const };
  const enrollment = await ApexCareEnrollment.findOne({
    patientId: patient._id,
    clinicOrganizationId: auth.organizationId,
    status: 'ACTIVE',
  }).select('apexcareOrganizationId').lean();
  if (!enrollment) return { error: 'APEXCARE_ENROLLMENT_NOT_ACTIVE' as const };
  return { auth, patient, enrollment };
}

protectedRouter.get('/patients/:patientId/medication-safety-review', requireRoles('CLINICIAN'), async (
  req: Request, res: Response, next: NextFunction,
) => {
  try {
    const context = await getAssignedPatientContext(req);
    if ('error' in context) {
      const status = context.error === 'PATIENT_NOT_FOUND' ? 404 : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE' ? 409 : 403;
      res.status(status).json({ error: { code: context.error, message: context.error === 'PATIENT_NOT_FOUND'
        ? 'Patient not found or not assigned to this clinician.'
        : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE'
          ? 'An active ApexCare enrollment is required for this review context.'
          : 'A clinic clinician context is required.' } });
      return;
    }
    const data = await buildMedicationSafetyReviewContext({
      patientId: String(context.patient._id),
      clinicOrganizationId: String(context.patient.organizationId),
      apexcareOrganizationId: String(context.enrollment.apexcareOrganizationId),
    });
    res.json({ data });
  } catch (error) { next(error); }
});

/**
 * Clinician confirmation binds an existing verified prescription record to a
 * specific catalogue product. Fuzzy candidate scores are never auto-confirmed.
 */
protectedRouter.post('/patients/:patientId/medications/:medicationRecordId/catalogue-match', requireRoles('CLINICIAN'), async (
  req: Request, res: Response, next: NextFunction,
) => {
  try {
    const context = await getAssignedPatientContext(req);
    if ('error' in context) {
      const status = context.error === 'PATIENT_NOT_FOUND' ? 404 : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE' ? 409 : 403;
      res.status(status).json({ error: { code: context.error, message: 'Unable to access this patient medication record.' } });
      return;
    }
    const medicationRecordId = routeParam(req.params.medicationRecordId, 'medicationRecordId');
    const catalogueId = typeof req.body?.catalogueId === 'string' ? req.body.catalogueId : '';
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : undefined;
    if (!mongoose.isValidObjectId(catalogueId)) {
      res.status(422).json({ error: { code: 'INVALID_CATALOGUE_ID', message: 'A valid catalogueId is required.' } });
      return;
    }

    const [medication, catalogue] = await Promise.all([
      MedicationRecord.findOne({
        _id: medicationRecordId,
        patientId: context.patient._id,
        clinicOrganizationId: context.auth.organizationId,
        apexcareOrganizationId: context.enrollment.apexcareOrganizationId,
        status: 'ACTIVE',
      }),
      MedicineCatalogue.findById(catalogueId)
        .select('sourceId brandName ingredients discontinued')
        .lean(),
    ]);
    if (!medication) {
      res.status(404).json({ error: { code: 'ACTIVE_MEDICATION_NOT_FOUND', message: 'Active verified medication record not found.' } });
      return;
    }
    if (!catalogue || !catalogue.ingredients?.length) {
      res.status(404).json({ error: { code: 'CATALOGUE_PRODUCT_NOT_USABLE', message: 'Catalogue product not found or has no parsed active ingredients.' } });
      return;
    }

    const previousVersion = await MedicationHistory.findOne({ medicationRecordId: medication._id })
      .sort({ version: -1 }).select('version').lean();
    const ingredients = catalogue.ingredients.map((item) => ({
      sourceText: item.sourceText,
      ingredientName: item.ingredientName,
      normalizedIngredient: item.normalizedIngredient,
      ...(item.strengthValue !== undefined ? { strengthValue: item.strengthValue } : {}),
      ...(item.strengthUnit ? { strengthUnit: item.strengthUnit } : {}),
      ...(item.strengthText ? { strengthText: item.strengthText } : {}),
    }));

    const confirmedAt = new Date();
    medication.catalogueMatch = {
      status: 'CONFIRMED',
      medicineCatalogueId: catalogue._id,
      sourceId: catalogue.sourceId,
      brandName: catalogue.brandName,
      ingredients,
      confirmedByUserId: context.auth.userId as any,
      confirmedAt,
      ...(note ? { confirmationNote: note } : {}),
    } as any;
    await medication.save();

    await MedicationHistory.create({
      patientId: context.patient._id,
      clinicOrganizationId: context.auth.organizationId,
      apexcareOrganizationId: context.enrollment.apexcareOrganizationId,
      medicationRecordId: medication._id,
      prescriptionDocumentId: medication.prescriptionDocumentId,
      medicationDraftId: medication.medicationDraftId,
      version: (previousVersion?.version ?? 0) + 1,
      action: 'CATALOGUE_MATCH_CONFIRMED',
      snapshot: {
        name: medication.name,
        strength: medication.strength,
        dose: medication.dose,
        route: medication.route,
        frequency: medication.frequency,
        duration: medication.duration,
        instructions: medication.instructions,
        status: medication.status,
        catalogueMatch: {
          status: 'CONFIRMED',
          medicineCatalogueId: catalogue._id,
          brandName: catalogue.brandName,
          ingredients,
        },
      },
      reason: note || 'Clinician confirmed medicine catalogue identity.',
      changedByUserId: context.auth.userId,
    });

    res.json({ data: {
      medicationRecordId: String(medication._id),
      catalogueMatch: {
        status: 'CONFIRMED',
        medicineCatalogueId: String(catalogue._id),
        brandName: catalogue.brandName,
        ingredients,
        discontinuedInCatalogue: Boolean(catalogue.discontinued),
        confirmedAt,
      },
      message: 'Catalogue identity confirmed by clinician. This confirms product identification only, not clinical safety.',
    } });
  } catch (error) { next(error); }
});

/**
 * Deterministic screening runs first. AI receives only the summarized result.
 * Lab findings are excluded from the external model request unless explicit
 * lab-AI processing consent is GRANTED on the patient record.
 */
protectedRouter.post('/patients/:patientId/medication-safety-review/analyze', requireRoles('CLINICIAN'), async (
  req: Request, res: Response, next: NextFunction,
) => {
  let auditId: string | undefined;
  try {
    const context = await getAssignedPatientContext(req);
    if ('error' in context) {
      const status = context.error === 'PATIENT_NOT_FOUND' ? 404 : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE' ? 409 : 403;
      res.status(status).json({ error: { code: context.error, message: 'Unable to access this patient medication safety review.' } });
      return;
    }

    const patientId = String(context.patient._id);
    const organizationId = String(context.patient.organizationId);
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' && /^[a-zA-Z0-9._:-]{1,180}$/.test(req.body.idempotencyKey)
      ? req.body.idempotencyKey
      : `med-safety-${patientId}-${randomUUID()}`;

    const existing = await AIAnalysis.findOne({ organizationId, idempotencyKey }).lean();
    if (existing) {
      
      if (String(existing.patientId) !== patientId || String(existing.requestedByUserId) !== context.auth.userId || existing.agentType !== 'CLINICAL' || existing.triggerEvent !== 'MEDICATION_SAFETY_REVIEW') {
        res.status(409).json({ error: { code: 'AI_IDEMPOTENCY_KEY_CONFLICT', message: 'This idempotency key is already associated with another analysis.' } });
        return;
      }
      if (existing.status === 'COMPLETED' && existing.result) {
        res.json({ data: existing.result, cached: true });
        return;
      }
      if (existing.status === 'PROCESSING') {
        res.status(409).json({ error: { code: 'AI_ANALYSIS_IN_PROGRESS', message: 'Medication safety analysis is already running.' } });
        return;
      }
      res.status(409).json({ error: { code: 'AI_ANALYSIS_PREVIOUSLY_FAILED', message: 'This idempotency key belongs to a failed analysis. Retry with a new idempotency key.' } });
      return;
    }

    const reviewContext = await buildMedicationSafetyReviewContext({
      patientId,
      clinicOrganizationId: organizationId,
      apexcareOrganizationId: String(context.enrollment.apexcareOrganizationId),
    });

    const medications = reviewContext.medications.map((medication: any) => ({
      medicationRecordId: medication.medicationRecordId,
      name: medication.name,
      strength: medication.strength,
      route: medication.route,
      frequency: medication.frequency,
      catalogueMatch: medication.catalogueMatch,
    }));
    const screening = await runMedicationSafetyScreening({
      medications,
      allergy: reviewContext.allergy,
      conditions: reviewContext.conditions.filter((condition: any) => ['CONFIRMED', 'CONTROLLED'].includes(condition.status)).map((condition: any) => condition.code),
      labs: reviewContext.labs,
      labAiConsentGranted: reviewContext.labAiConsentGranted,
    });

    const audit = await AIAnalysis.create({
      organizationId,
      patientId,
      requestedByUserId: context.auth.userId,
      agentType: 'CLINICAL',
      triggerType: 'USER_REQUEST',
      triggerEvent: 'MEDICATION_SAFETY_REVIEW',
      idempotencyKey,
      status: 'PROCESSING',
      orchestratorVersion: 'apexcare-medication-safety-v1',
      promptVersion: 'medication-safety-clinician-brief-v1',
      startedAt: new Date(),
    });
    auditId = String(audit._id);

    const aiInput = {
      generatedAt: screening.generatedAt,
      screeningStatus: screening.screeningStatus,
      evidenceCoverage: screening.evidenceCoverage,
      medications: medications.map((medication: any) => ({
        name: medication.name,
        strength: medication.strength,
        catalogueMatchStatus: medication.catalogueMatch.status,
        confirmedBrand: medication.catalogueMatch.brandName ?? null,
        ingredients: medication.catalogueMatch.ingredients.map((item: any) => item.ingredientName),
      })),
      allergy: reviewContext.allergy,
      conditions: reviewContext.conditions.filter((condition: any) => ['CONFIRMED', 'CONTROLLED'].includes(condition.status)),
      findings: screening.findings.filter((finding: any) =>
        screening.labAiConsentGranted || finding.type !== 'MEDICINE_LABEL_LAB_MONITORING_TEXT_MATCH'),
      incompleteChecks: screening.incompleteChecks,
      fdaEvidenceSummary: screening.fdaEvidenceSummary,
      labInformationIncluded: screening.labAiConsentGranted,
    };
    const aiNarrative = await buildMedicationSafetyNarrative(aiInput);
    const result = {
      ...screening,
      ai: {
        enabled: Boolean(aiNarrative),
        provider: aiNarrative ? 'CONFIGURED_AI_PROVIDER' : null,
        narrative: aiNarrative,
        status: aiNarrative ? 'GENERATED' : 'UNAVAILABLE',
        labInformationIncluded: screening.labAiConsentGranted,
      },
      auditId,
    };

    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId, status: 'PROCESSING' },
      {
        $set: {
          status: 'COMPLETED',
          result,
          provider: aiNarrative ? process.env.AI_PROVIDER ?? 'configured-provider' : undefined,
          model: aiNarrative ? process.env.AI_MODEL ?? undefined : undefined,
          completedAt: new Date(),
        },
        $unset: { safeErrorCode: 1 },
      },
    );
    res.json({ data: result, cached: false });
  } catch (error) {
    if (auditId) {
      await AIAnalysis.updateOne(
        { _id: auditId, status: 'PROCESSING' },
        { $set: { status: 'FAILED', safeErrorCode: 'MEDICATION_SAFETY_ANALYSIS_FAILED', completedAt: new Date() } },
      );
    }
    next(error);
  }
});
