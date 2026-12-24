import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import type { Request, Response, NextFunction } from 'express';
import { requireRoles, type AuthenticatedRequest } from '../auth.js';
import {
  AIAnalysis,
  ApexCareEnrollment,
  MedicationHistory,
  MedicationRecord,
  MedicineCatalogue,
  Patient,
} from '../models.js';
import { buildMedicationSafetyReviewContext } from '../medicine/safety-review.js';
import { buildMedicationReconciliation } from '../medication-reconciliation.js';
import { runMedicationSafetyScreening } from '../medicine/medication-safety-engine.js';
import { getFdaLabelEvidence } from '../medicine/fda-evidence.js';
import { medicationPipelineDebug } from '../medicine/diagnostics.js';
import { normalizeMedicineText } from '../medicine/normalization.js';
import { catalogueIdentityWarnings } from '../medicine/identity-verification.js';
import { buildMedicationSafetyNarrative, interpretMedicationSafetyFindings } from '../ai.js';
import { protectedRouter, routeParam } from './shared.js';

const MEDICATION_SAFETY_ENGINE_VERSION = 'medication-safety-engine-v4';
const MEDICATION_SAFETY_PROMPT_VERSION = 'medication-safety-evidence-assessment-v4';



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
    const latestAssessment = await AIAnalysis.findOne({
      organizationId: context.auth.organizationId, patientId: context.patient._id,
      agentType: 'CLINICAL', triggerEvent: 'MEDICATION_SAFETY_REVIEW', status: 'COMPLETED',
    }).sort({ createdAt: -1 }).select('_id createdAt result').lean();
    res.json({ data: { ...data, latestAssessment: latestAssessment ? { _id: String(latestAssessment._id), createdAt: latestAssessment.createdAt, ...(latestAssessment.result as any) } : null } });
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
        .select('sourceId brandName dosageForm releaseType ingredients discontinued')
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
    if (catalogue.discontinued) {
      res.status(409).json({ error: { code: 'CATALOGUE_PRODUCT_DISCONTINUED', message: 'A discontinued catalogue product cannot be confirmed as the current medicine identity.' } });
      return;
    }
    const identityWarnings = catalogueIdentityWarnings({
      prescriptionName: medication.name,
      catalogueBrandName: catalogue.brandName,
      prescriptionStrength: medication.strength,
      ingredients: catalogue.ingredients.map((item: {
        ingredientName: string;
        normalizedIngredient: string;
        strengthText?: string | null;
        strengthValue?: number | null;
        strengthUnit?: string | null;
      }) => ({
        ingredientName: item.ingredientName,
        normalizedIngredient: item.normalizedIngredient,
        ...(item.strengthText != null ? { strengthText: item.strengthText } : {}),
        ...(item.strengthValue != null ? { strengthValue: item.strengthValue } : {}),
        ...(item.strengthUnit != null ? { strengthUnit: item.strengthUnit } : {}),
      })),
      dosageFormAvailable: Boolean(catalogue.dosageForm),
    });
    const blockingWarnings = identityWarnings.filter((warning) => ['PRESCRIPTION_NAME_DOES_NOT_MATCH_CATALOGUE', 'STRENGTH_MISMATCH', 'PRESCRIPTION_STRENGTH_NOT_RECORDED', 'STRENGTH_COMPARISON_UNAVAILABLE', 'CATALOGUE_INGREDIENTS_MISSING'].includes(warning));
    if (blockingWarnings.length) {
      res.status(422).json({ error: {
        code: 'MEDICINE_IDENTITY_HARD_MISMATCH',
        message: 'This catalogue product cannot be confirmed because composition or strength cannot be safely reconciled with the verified prescription.',
        warnings: blockingWarnings,
      } });
      return;
    }
    const acknowledgeWarnings = req.body?.acknowledgeWarnings === true;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    const acknowledgementWarnings = identityWarnings.filter((warning) => !['PRESCRIPTION_INGREDIENTS_REQUIRE_SOURCE_REVIEW', 'DOSAGE_FORM_NOT_AVAILABLE_IN_CATALOGUE'].includes(warning));
    if (acknowledgementWarnings.length && (!acknowledgeWarnings || note.length < 10)) {
      res.status(409).json({ error: {
        code: 'IDENTITY_WARNINGS_ACK_REQUIRED',
        message: 'Review the identity warnings against the original prescription, then provide a clinical rationale to continue.',
        warnings: acknowledgementWarnings,
      } });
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
      dosageForm: catalogue.dosageForm,
      releaseType: catalogue.releaseType,
      ingredients,
      confirmationSource: 'CLINICIAN',
      confirmedByUserId: context.auth.userId as any,
      confirmedAt,
      confirmationNote: note || 'Clinician confirmed after reviewing the source prescription and catalogue evidence.',
      identityWarnings,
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
          dosageForm: catalogue.dosageForm,
          releaseType: catalogue.releaseType,
          ingredients,
          identityWarnings,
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
        dosageForm: catalogue.dosageForm ?? null,
        releaseType: catalogue.releaseType ?? null,
        ingredients,
        identityWarnings,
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
  let processingToken = randomUUID();
  try {
    const context = await getAssignedPatientContext(req);
    if ('error' in context) {
      const status = context.error === 'PATIENT_NOT_FOUND' ? 404 : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE' ? 409 : 403;
      res.status(status).json({ error: { code: context.error, message: 'Unable to access this patient medication safety review.' } });
      return;
    }

    const patientId = String(context.patient._id);
    const organizationId = String(context.patient.organizationId);
    // Local deterministic comparison only; no external API or LLM call here.
    // A newly verified/re-uploaded prescription therefore creates a new
    // reconciliation version before the safety assessment fingerprint is made.
    await buildMedicationReconciliation(patientId, organizationId);
    const reviewContext = await buildMedicationSafetyReviewContext({
      patientId,
      clinicOrganizationId: organizationId,
      apexcareOrganizationId: String(context.enrollment.apexcareOrganizationId),
    });

    // Keep a source-only fingerprint for stale-verdict protection.
    const sourceDataFingerprint = createHash('sha256').update(JSON.stringify({
      medications: reviewContext.medications,
      allergy: reviewContext.allergy,
      conditions: reviewContext.conditions,
      labs: reviewContext.labs,
      interpretations: reviewContext.clinicianApprovedLabInterpretations,
      reconciliation: reviewContext.reconciliation,
      labAiConsentGranted: reviewContext.labAiConsentGranted,
    })).digest('hex');

    // Include the actual FDA evidence snapshot in assessment identity. A manual
    // refresh bypasses the six-hour process cache; concurrent calls are coalesced.
    const refreshEvidence = req.query.refreshEvidence === 'true';
    const confirmedIngredients = [...new Set(reviewContext.medications
      .filter((medication: any) => medication.catalogueMatch?.status === 'CONFIRMED' && medication.catalogueMatch?.confirmationSource === 'CLINICIAN')
      .flatMap((medication: any) => medication.catalogueMatch.ingredients ?? [])
      .map((ingredient: any) => normalizeMedicineText(ingredient.normalizedIngredient || ingredient.ingredientName))
      .filter(Boolean))];
    const fdaSnapshots = await Promise.all(confirmedIngredients.map(async (ingredient) => ({
      ingredient,
      evidence: await getFdaLabelEvidence([ingredient], { forceRefresh: refreshEvidence }),
    })));
    const evidenceSnapshotFingerprint = createHash('sha256').update(JSON.stringify(fdaSnapshots.map(({ ingredient, evidence }) => ({
      ingredient, status: evidence.status, retrievedAt: evidence.retrievedAt,
      labels: evidence.records.map((record) => ({ setId: record.setId ?? null, effectiveTime: record.effectiveTime ?? null })),
    })))).digest('hex');
    const sourceFingerprint = createHash('sha256').update(JSON.stringify({
      sourceDataFingerprint, evidenceSnapshotFingerprint,
      safetyEngineVersion: MEDICATION_SAFETY_ENGINE_VERSION,
      promptVersion: MEDICATION_SAFETY_PROMPT_VERSION,
      model: process.env.AI_MODEL ?? 'configured-default',
    })).digest('hex');
    const idempotencyKey = `med-safety-${patientId}-${sourceFingerprint.slice(0, 48)}`;
    processingToken = randomUUID();

    let audit = await AIAnalysis.findOne({ organizationId, idempotencyKey });
    if (audit) {
      if (String(audit.patientId) !== patientId || audit.agentType !== 'CLINICAL' || audit.triggerEvent !== 'MEDICATION_SAFETY_REVIEW') {
        res.status(409).json({ error: { code: 'AI_IDEMPOTENCY_KEY_CONFLICT', message: 'This assessment key is associated with another analysis.' } });
        return;
      }
      if (audit.status === 'COMPLETED' && audit.result) {
        res.json({ data: audit.result, cached: true });
        return;
      }
      if (audit.status === 'PROCESSING') {
        const staleBefore = new Date(Date.now() - 15 * 60_000);
        const reclaimed = await AIAnalysis.updateOne(
          { _id: audit._id, organizationId, status: 'PROCESSING', startedAt: { $lt: staleBefore } },
          { $set: { startedAt: new Date(), processingToken, safeErrorCode: 'STALE_PROCESSING_RECLAIMED' } },
        );
        if (!reclaimed.modifiedCount) {
          res.status(202).json({ data: { status: 'PROCESSING', assessmentId: String(audit._id) }, cached: true });
          return;
        }
        audit = await AIAnalysis.findById(audit._id);
        if (!audit) throw new Error('Medication safety analysis reservation disappeared.');
      }
      const lastAttempt = audit.completedAt?.getTime?.() ?? 0;
      if (lastAttempt && Date.now() - lastAttempt < 120_000) {
        res.status(503).json({ error: { code: 'MEDICATION_ANALYSIS_RETRY_COOLDOWN', message: 'The previous analysis failed. Wait two minutes before requesting another attempt.' } });
        return;
      }
      const claimed = await AIAnalysis.updateOne(
        { _id: audit._id, organizationId, status: 'FAILED' },
        { $set: { status: 'PROCESSING', startedAt: new Date(), processingToken }, $unset: { safeErrorCode: 1, completedAt: 1 } },
      );
      if (!claimed.modifiedCount) {
        res.status(202).json({ data: { status: 'PROCESSING', assessmentId: String(audit._id) }, cached: true });
        return;
      }
      audit = await AIAnalysis.findById(audit._id);
      if (!audit) throw new Error('Medication safety analysis reservation disappeared.');
    } else {
      try {
        audit = await AIAnalysis.create({
          organizationId,
          patientId,
          requestedByUserId: context.auth.userId,
          agentType: 'CLINICAL',
          triggerType: 'USER_REQUEST',
          triggerEvent: 'MEDICATION_SAFETY_REVIEW',
          idempotencyKey,
          status: 'PROCESSING',
          processingToken,
          orchestratorVersion: MEDICATION_SAFETY_ENGINE_VERSION,
          promptVersion: MEDICATION_SAFETY_PROMPT_VERSION,
          startedAt: new Date(),
        });
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
        const concurrent = await AIAnalysis.findOne({ organizationId, idempotencyKey }).lean();
        if (concurrent?.status === 'COMPLETED' && concurrent.result) {
          res.json({ data: concurrent.result, cached: true });
          return;
        }
        res.status(202).json({ data: { status: 'PROCESSING', assessmentId: concurrent ? String(concurrent._id) : null }, cached: true });
        return;
      }
    }
    auditId = String(audit._id);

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

    const aiInput = {
      generatedAt: screening.generatedAt,
      sourceFingerprint,
      reconciliation: reviewContext.reconciliation,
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
      adverseReactionEvidence: screening.adverseReactionEvidence,
      incompleteChecks: screening.incompleteChecks,
      fdaEvidenceSummary: screening.fdaEvidenceSummary,
      labInformationIncluded: screening.labAiConsentGranted,
    };
    medicationPipelineDebug('ai-assessment.request.start', { confirmedMedicationCount: screening.confirmedMedicationCount, findingCount: screening.findings.length, incompleteCheckCount: screening.incompleteChecks.length });
    const aiNarrative = await buildMedicationSafetyNarrative(aiInput);
    // Apply the same lab-consent filter to every external AI call.
    const aiFindings = aiInput.findings as Array<Record<string, unknown>>;
    const evidenceIds = [...new Set(aiFindings.map((finding: any) =>
      finding.sourceSetId ? `FDA_LABEL:${String(finding.sourceSetId)}` : `SOURCE:${String(finding.evidenceSource ?? 'APEXCARE_SCREENING')}:${String(finding.id)}`,
    ))];
    const structuredInterpretation = await interpretMedicationSafetyFindings({
      findings: aiFindings,
      evidenceIds,
      context: {
        medications: aiInput.medications,
        conditions: aiInput.conditions,
        allergy: aiInput.allergy,
        screeningStatus: screening.screeningStatus,
        evidenceCoverage: screening.evidenceCoverage,
        incompleteChecks: screening.incompleteChecks,
        labInformationIncluded: screening.labAiConsentGranted,
      },
    });
    medicationPipelineDebug('ai-assessment.request.complete', { generated: Boolean(aiNarrative), structured: Boolean(structuredInterpretation) });

    const reconciliationDiscrepancies = Array.isArray((reviewContext.reconciliation as any)?.discrepancies)
      ? (reviewContext.reconciliation as any).discrepancies : [];
    const interpretationByFindingId = new Map((structuredInterpretation?.interpretations ?? []).map((item) => [item.findingId, item]));
    const safetySummary = {
      medicationOverview: {
        activeMedicationCount: medications.length,
        clinicianConfirmedIdentities: screening.confirmedMedicationCount,
        unresolvedIdentities: screening.excludedUnconfirmedMedicationCount,
        confirmedIngredientCount: screening.confirmedIngredientCount,
      },
      importantChanges: reconciliationDiscrepancies.map((item: any) => ({ type: item.type, status: item.status, message: item.message })),
      potentialConcerns: screening.findings.map((finding: any) => ({
        id: finding.id, type: finding.type, status: finding.status, severity: 'NOT_ASSESSED_BY_SCREENING_ENGINE',
        explanation: finding.message ?? finding.interpretationBoundary ?? 'A screening signal requires clinician interpretation.',
        evidenceSource: finding.evidenceSource ?? null, sourceSetId: finding.sourceSetId ?? null, sourceUrl: finding.sourceUrl ?? null,
      })),
      duplicateTherapyConcerns: screening.findings.filter((finding: any) => finding.type === 'DUPLICATE_ACTIVE_INGREDIENT_ACROSS_PRODUCTS'),
      potentialContraindicationWarnings: screening.findings.filter((finding: any) => finding.type === 'DRUG_CONDITION_LABEL_TEXT_MENTION'),
      suggestedClinicianReviewActions: screening.findings.map((finding: any) => {
        const interpretation = interpretationByFindingId.get(String(finding.id));
        return {
          findingId: finding.id,
          severity: 'NOT_ASSESSED_BY_SCREENING_ENGINE',
          status: 'AI_GENERATED_PENDING_CLINICIAN_REVIEW',
          assessment: interpretation?.assessment ?? 'INSUFFICIENT_EVIDENCE',
          explanation: interpretation?.reasoningSummary ?? 'Review the source evidence and relevant patient context; structured AI interpretation is unavailable.',
          supportingEvidenceIds: interpretation?.supportingEvidenceIds ?? [],
          missingInformation: interpretation?.missingInformation ?? [],
          requiresClinicianReview: true,
        };
      }),
      missingInformation: screening.incompleteChecks.map((item: any) => ({ code: item.code, explanation: item.message })),
      screeningCoverage: {
        status: screening.screeningStatus,
        evidenceCoverage: screening.evidenceCoverage,
        confirmedMedicationCount: screening.confirmedMedicationCount,
        excludedUnconfirmedMedicationCount: screening.excludedUnconfirmedMedicationCount,
        confirmedIngredientCount: screening.confirmedIngredientCount,
        pairwiseIngredientComparisons: screening.pairwiseIngredientComparisons,
        fdaEvidence: screening.fdaEvidenceSummary,
        limitations: screening.safetyBoundary,
      },
      structuredInterpretationLimitations: structuredInterpretation?.overallLimitations ?? ['Structured AI interpretation is unavailable; deterministic screening findings and limitations remain available.'],
    };
    const result = {
      ...screening,
      summary: safetySummary,
      clinicalEvidence: {
        sourceFingerprint,
        sourceDataFingerprint,
        evidenceSnapshotFingerprint,
        fdaEvidenceSnapshot: fdaSnapshots.map(({ ingredient, evidence }) => ({ ingredient, status: evidence.status, retrievedAt: evidence.retrievedAt, labels: evidence.records.map((record) => ({ setId: record.setId ?? null, effectiveTime: record.effectiveTime ?? null })) })),
        reconciliation: reviewContext.reconciliation,
        medications: reviewContext.medications,
        allergy: reviewContext.allergy,
        labs: reviewContext.labs,
        evidenceBoundary: 'Source records are presented separately from AI assessment. Prescription, patient-reported use, laboratory results and FDA labels retain their individual provenance.',
      },
      aiAssessment: {
        status: aiNarrative || structuredInterpretation ? 'GENERATED' : 'UNAVAILABLE',
        narrative: aiNarrative,
        structuredInterpretation,
        structuredSummary: safetySummary,
        model: aiNarrative || structuredInterpretation ? process.env.AI_MODEL ?? null : null,
        promptVersion: MEDICATION_SAFETY_PROMPT_VERSION,
        clinicianReviewStatus: 'PENDING_CLINICIAN_REVIEW',
      },
      clinicalVerdict: { status: 'PENDING_CLINICIAN_REVIEW', decisions: [], message: 'AI findings are not a clinical verdict. The treating clinic clinician must record decisions separately for each finding.' },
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
      { _id: auditId, organizationId, status: 'PROCESSING', processingToken },
      {
        $set: {
          status: 'COMPLETED',
          result,
          provider: aiNarrative ? process.env.AI_PROVIDER ?? 'configured-provider' : undefined,
          model: aiNarrative ? process.env.AI_MODEL ?? undefined : undefined,
          completedAt: new Date(),
        },
        $unset: { safeErrorCode: 1, processingToken: 1 },
      },
    );
    medicationPipelineDebug('ai-assessment.persist.complete', { status: 'COMPLETED', generated: Boolean(aiNarrative) });
    res.json({ data: result, cached: false });
  } catch (error) {
    if (auditId) {
      await AIAnalysis.updateOne(
        { _id: auditId, status: 'PROCESSING', processingToken },
        { $set: { status: 'FAILED', safeErrorCode: 'MEDICATION_SAFETY_ANALYSIS_FAILED', completedAt: new Date() }, $unset: { processingToken: 1 } },
      );
    }
    next(error);
  }
});

/** Record a clinician's finding-level verdict without altering source records or AI findings. */
protectedRouter.patch('/patients/:patientId/medication-safety-review/:analysisId/findings/:findingId/verdict', requireRoles('CLINICIAN'), async (
  req: Request, res: Response, next: NextFunction,
) => {
  try {
    const context = await getAssignedPatientContext(req);
    if ('error' in context) {
      const status = context.error === 'PATIENT_NOT_FOUND' ? 404 : context.error === 'APEXCARE_ENROLLMENT_NOT_ACTIVE' ? 409 : 403;
      res.status(status).json({ error: { code: context.error, message: 'Unable to access this patient medication review.' } });
      return;
    }
    const analysisId = routeParam(req.params.analysisId, 'analysisId');
    const findingId = String(req.params.findingId ?? '').trim().slice(0, 180);
    const clinicalAction = String(req.body?.clinicalAction ?? '').toUpperCase();
    const findingAssessment = String(req.body?.findingAssessment ?? '').toUpperCase();
    const allowedActions = ['CONTINUE_WITH_MONITORING', 'MODIFY_MEDICATION', 'REQUEST_CLINICAL_INFORMATION', 'REFER_TO_SPECIALIST', 'URGENT_CLINICIAN_REVIEW', 'NO_INTERVENTION_REQUIRED'];
    const allowedAssessments = ['CLINICALLY_RELEVANT', 'UNCERTAIN_NEEDS_INFORMATION', 'NOT_CLINICALLY_RELEVANT'];
    const rationale = typeof req.body?.rationale === 'string' ? req.body.rationale.trim().slice(0, 1500) : '';
    const monitoringPlan = typeof req.body?.monitoringPlan === 'string' ? req.body.monitoringPlan.trim().slice(0, 1000) : '';
    const reviewDueAt = req.body?.reviewDueAt ? new Date(req.body.reviewDueAt) : null;
    const requestedInformation = typeof req.body?.requestedInformation === 'string' ? req.body.requestedInformation.trim().slice(0, 1000) : '';
    const referralReason = typeof req.body?.referralReason === 'string' ? req.body.referralReason.trim().slice(0, 1000) : '';
    const intendedMedicationChange = typeof req.body?.intendedMedicationChange === 'string' ? req.body.intendedMedicationChange.trim().slice(0, 1000) : '';
    const specialistType = typeof req.body?.specialistType === 'string' ? req.body.specialistType.trim().slice(0, 120) : '';
    if (!mongoose.isValidObjectId(analysisId) || !findingId || !allowedActions.includes(clinicalAction) || !allowedAssessments.includes(findingAssessment) || rationale.length < 5) {
      res.status(422).json({ error: { code: 'INVALID_CLINICAL_DECISION', message: 'Select a clinical action and finding assessment, and provide a clinical rationale of at least five characters.' } });
      return;
    }
    if (req.body?.reviewDueAt && (!reviewDueAt || Number.isNaN(reviewDueAt.getTime()))) {
      res.status(422).json({ error: { code: 'INVALID_REVIEW_DUE_DATE', message: 'Provide a valid review due date.' } });
      return;
    }
    if (clinicalAction === 'CONTINUE_WITH_MONITORING' && (!monitoringPlan || !reviewDueAt || Number.isNaN(reviewDueAt.getTime()))) {
      res.status(422).json({ error: { code: 'MONITORING_PLAN_REQUIRED', message: 'A monitoring plan and valid review date are required when continuing with monitoring.' } });
      return;
    }
    if (clinicalAction === 'REQUEST_CLINICAL_INFORMATION' && !requestedInformation) {
      res.status(422).json({ error: { code: 'REQUESTED_INFORMATION_REQUIRED', message: 'Specify the clinical information required.' } });
      return;
    }
    if (clinicalAction === 'REFER_TO_SPECIALIST' && (!specialistType || !referralReason)) {
      res.status(422).json({ error: { code: 'SPECIALIST_REFERRAL_DETAILS_REQUIRED', message: 'Specify the specialist type and referral reason.' } });
      return;
    }
    if (clinicalAction === 'MODIFY_MEDICATION' && !intendedMedicationChange) {
      res.status(422).json({ error: { code: 'MEDICATION_CHANGE_DETAILS_REQUIRED', message: 'Describe the intended medication change. This decision record does not itself modify the prescription.' } });
      return;
    }
    if (clinicalAction === 'NO_INTERVENTION_REQUIRED' && findingAssessment !== 'NOT_CLINICALLY_RELEVANT') {
      res.status(422).json({ error: { code: 'ASSESSMENT_ACTION_MISMATCH', message: 'No intervention required must be paired with a finding assessed as not clinically relevant.' } });
      return;
    }
    const analysis = await AIAnalysis.findOne({
      _id: analysisId,
      organizationId: context.auth.organizationId,
      patientId: context.patient._id,
      agentType: 'CLINICAL',
      triggerEvent: 'MEDICATION_SAFETY_REVIEW',
      status: 'COMPLETED',
    });
    if (!analysis?.result) {
      res.status(404).json({ error: { code: 'MEDICATION_ASSESSMENT_NOT_FOUND', message: 'Completed medication assessment not found.' } });
      return;
    }
    const newerAssessment = await AIAnalysis.findOne({
      organizationId: context.auth.organizationId,
      patientId: context.patient._id,
      agentType: 'CLINICAL',
      triggerEvent: 'MEDICATION_SAFETY_REVIEW',
      status: 'COMPLETED',
      createdAt: { $gt: analysis.createdAt },
    }).select('_id').lean();
    if (newerAssessment) {
      res.status(409).json({ error: { code: 'MEDICATION_ASSESSMENT_SUPERSEDED', message: 'A newer medication safety assessment exists. Record the verdict against the latest assessment.' } });
      return;
    }
    // Reject verdicts against assessments whose clinical source data changed.
    await buildMedicationReconciliation(String(context.patient._id), String(context.patient.organizationId));
    const currentContext = await buildMedicationSafetyReviewContext({
      patientId: String(context.patient._id),
      clinicOrganizationId: String(context.patient.organizationId),
      apexcareOrganizationId: String(context.enrollment.apexcareOrganizationId),
    });
    const currentSourceDataFingerprint = createHash('sha256').update(JSON.stringify({
      medications: currentContext.medications,
      allergy: currentContext.allergy,
      conditions: currentContext.conditions,
      labs: currentContext.labs,
      interpretations: currentContext.clinicianApprovedLabInterpretations,
      reconciliation: currentContext.reconciliation,
      labAiConsentGranted: currentContext.labAiConsentGranted,
    })).digest('hex');
    const assessedSourceDataFingerprint = (analysis.result as any).clinicalEvidence?.sourceDataFingerprint;
    if (!assessedSourceDataFingerprint || assessedSourceDataFingerprint !== currentSourceDataFingerprint) {
      res.status(409).json({ error: { code: 'MEDICATION_ASSESSMENT_STALE', message: 'Patient medication, allergy, laboratory or reconciliation data changed after this assessment. Run a fresh assessment before recording a verdict.' } });
      return;
    }
    const findings = Array.isArray((analysis.result as any).findings) ? (analysis.result as any).findings : [];
    if (!findings.some((finding: any) => finding.id === findingId)) {
      res.status(404).json({ error: { code: 'MEDICATION_FINDING_NOT_FOUND', message: 'Finding does not belong to this assessment.' } });
      return;
    }
    const requestedDecisionId = typeof req.body?.decisionId === 'string' ? req.body.decisionId.trim().slice(0, 100) : '';
    const decisionId = requestedDecisionId || createHash('sha256').update([
      String(analysis._id), findingId, clinicalAction, findingAssessment, String(context.auth.userId), rationale,
    ].join('|')).digest('hex');
    const verdict = {
      decisionId,
      findingId,
      clinicalAction,
      findingAssessment,
      rationale,
      ...(monitoringPlan ? { monitoringPlan } : {}),
      ...(reviewDueAt ? { reviewDueAt } : {}),
      ...(requestedInformation ? { requestedInformation } : {}),
      ...(specialistType ? { specialistType } : {}),
      ...(referralReason ? { referralReason } : {}),
      ...(intendedMedicationChange ? { intendedMedicationChange } : {}),
      clinicianUserId: context.auth.userId,
      decidedAt: new Date(),
      followUpStatus: ['CONTINUE_WITH_MONITORING', 'REQUEST_CLINICAL_INFORMATION', 'REFER_TO_SPECIALIST', 'URGENT_CLINICIAN_REVIEW', 'MODIFY_MEDICATION'].includes(clinicalAction) ? 'OPEN' : 'NOT_REQUIRED',
      assessmentFingerprint: (analysis.result as any).clinicalEvidence?.sourceFingerprint ?? null,
    };
    const write = await AIAnalysis.updateOne(
      {
        _id: analysis._id,
        organizationId: context.auth.organizationId,
        patientId: context.patient._id,
        status: 'COMPLETED',
        'result.clinicalVerdict.decisions.decisionId': { $ne: decisionId },
      },
      { $push: { 'result.clinicalVerdict.decisions': verdict } },
    );
    if (!write.modifiedCount) {
      const refreshed = await AIAnalysis.findOne({
        _id: analysis._id, organizationId: context.auth.organizationId, patientId: context.patient._id,
      }).lean();
      const existing = ((refreshed?.result as any)?.clinicalVerdict?.decisions ?? [])
        .find((item: any) => item.decisionId === decisionId);
      if (existing) {
        res.json({ data: { ...existing, idempotentReplay: true, message: 'This clinical verdict was already recorded.' } });
        return;
      }
      res.status(409).json({ error: { code: 'CLINICAL_VERDICT_WRITE_CONFLICT', message: 'The assessment changed while recording this verdict. Refresh and retry.' } });
      return;
    }
    res.json({ data: { ...verdict, message: 'Clinical verdict recorded. Original evidence and AI findings remain unchanged.' } });
  } catch (error) { next(error); }
});

