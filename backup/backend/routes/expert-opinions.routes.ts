import type { Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { requireOrganizationType, requireRoles } from '../auth.js';
import { createHypertensionOpdAmendmentDraft } from '../ai-care-plan.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { readLabPdf } from '../storage.js';
import { ApexCareEnrollment, ApexCareExpertOpinion, ClinicalSignal, LabDocument, LabInterpretation, LabResult, OpdVisit, Organization, Patient } from '../models.js';
import { authContext, findAccessiblePatient, findApexCareOrganization, parseOrReply, protectedRouter, routeParam } from './shared.js';

function boundedQueryLimit(value: unknown, fallback = 100) {
  const parsed = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? Math.max(1, Math.min(500, Math.floor(parsed))) : fallback;
}

const requestSchema = z.object({ clinicalSignalId: z.string().regex(/^[a-f\d]{24}$/i) });
const verdictSchema = z.object({
  verdict: z.string().trim().min(5).max(3000),
  recommendations: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
});
const decisionSchema = z.object({
  decision: z.enum(['ACCEPTED', 'MODIFIED', 'DECLINED']),
  notes: z.string().trim().max(3000).optional(),
}).superRefine((value, context) => {
  if (value.decision !== 'DECLINED' && !value.notes?.trim()) context.addIssue({ code: z.ZodIssueCode.custom, path: ['notes'], message: 'Record the clinician-confirmed care-plan change.' });
});

protectedRouter.post('/patients/:patientId/lab-documents/:documentId/expert-opinions', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(requestSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id name').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Assigned patient not found.' } }); return; }
    const [document, signal, enrollment] = await Promise.all([
      LabDocument.findOne({ _id: documentId, clinicOrganizationId: auth.organizationId, patientId }).select('_id apexcareOrganizationId fileName').lean(),
      ClinicalSignal.findOne({ _id: input.clinicalSignalId, organizationId: auth.organizationId, patientId, kind: { $in: ['URGENT_LAB', 'ABNORMAL_LAB'] }, status: { $in: ['OPEN', 'ACTION_REQUIRED'] } }).select('_id evidence').lean(),
      ApexCareEnrollment.findOne({ clinicOrganizationId: auth.organizationId, patientId, status: 'ACTIVE' }).select('_id apexcareOrganizationId').lean(),
    ]);
    if (!document) { res.status(404).json({ error: { code: 'LAB_DOCUMENT_NOT_FOUND', message: 'Lab report not found for this patient.' } }); return; }
    if (!signal || String((signal.evidence as { labDocumentId?: unknown } | undefined)?.labDocumentId ?? '') !== String(document._id)) { res.status(409).json({ error: { code: 'LAB_SIGNAL_MISMATCH', message: 'Select an active lab signal linked to this report.' } }); return; }
    if (!enrollment || String(enrollment.apexcareOrganizationId) !== String(document.apexcareOrganizationId)) { res.status(409).json({ error: { code: 'APEXCARE_ENROLLMENT_REQUIRED', message: 'Active ApexCare enrolment is required for an expert opinion.' } }); return; }
    const existing = await ApexCareExpertOpinion.findOne({ clinicalSignalId: signal._id }).lean();
    if (existing) { res.status(200).json({ data: existing, idempotent: true }); return; }
    const opinion = await ApexCareExpertOpinion.create({ clinicOrganizationId: auth.organizationId, apexcareOrganizationId: enrollment.apexcareOrganizationId, patientId, labDocumentId: document._id, clinicalSignalId: signal._id, requestedByUserId: auth.userId, status: 'APEXCARE_REVIEW' });
    await enqueueOutboxEvent({ organizationId: String(enrollment.apexcareOrganizationId), eventKey: `expert-opinion-requested:${opinion._id}`, eventType: 'APEXCARE_EXPERT_OPINION_REQUESTED', aggregateType: 'ApexCareExpertOpinion', aggregateId: String(opinion._id), payload: { patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last ?? ''}`.trim(), caseId: String(opinion._id), fileName: document.fileName } });
    res.status(201).json({ data: opinion.toObject() });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/expert-opinions', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Assigned patient not found.' } }); return; }
    const cases = await ApexCareExpertOpinion.find({ clinicOrganizationId: auth.organizationId, patientId }).sort({ requestedAt: -1 }).limit(20).lean();
    const documents = await LabDocument.find({ _id: { $in: cases.map((item) => item.labDocumentId) }, clinicOrganizationId: auth.organizationId, patientId }).select('_id fileName uploadedAt').lean();
    const documentMap = new Map(documents.map((document) => [String(document._id), document]));
    res.json({ data: cases.map((item) => ({ ...item, document: documentMap.get(String(item.labDocumentId)) ?? null })) });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/expert-opinions', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const filter: Record<string, unknown> = { apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW' };
    const limit = boundedQueryLimit(req.query.limit, 100);
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) { res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } }); return; }
      filter.clinicOrganizationId = new mongoose.Types.ObjectId(clinicId);
    }
    const cases = await ApexCareExpertOpinion.find(filter).sort({ requestedAt: 1 }).limit(limit).lean();
    const [patients, documents, interpretations, results, clinics] = await Promise.all([
      Patient.find({ $or: cases.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })), status: 'ACTIVE' }).select('_id name medicalRecordNumber').lean(),
      LabDocument.find({ _id: { $in: cases.map((item) => item.labDocumentId) }, apexcareOrganizationId: auth.organizationId }).select('_id fileName uploadedAt structuringStatus').lean(),
      LabInterpretation.find({ labDocumentId: { $in: cases.map((item) => item.labDocumentId) }, apexcareOrganizationId: auth.organizationId, clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] } }).sort({ createdAt: -1 }).lean(),
      LabResult.find({ labDocumentId: { $in: cases.map((item) => item.labDocumentId) }, apexcareOrganizationId: auth.organizationId, reviewStatus: { $ne: 'SUPERSEDED' } }).sort({ normalizedTestName: 1 }).lean(),
      Organization.find({ _id: { $in: cases.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' }).select('name status').lean(),
    ]);
    const patientMap = new Map(patients.map((patient) => [String(patient._id), patient]));
    const documentMap = new Map(documents.map((document) => [String(document._id), document]));
    const clinicMap = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));
    res.json({ data: cases.flatMap((item) => {
      const patient = patientMap.get(String(item.patientId));
      const document = documentMap.get(String(item.labDocumentId));
      if (!patient || !document) return [];
      const clinic = clinicMap.get(String(item.clinicOrganizationId));
      return [{ ...item, clinic: clinic ? { _id: String(clinic._id), name: clinic.name } : null, patient, document, results: results.filter((result) => String(result.labDocumentId) === String(item.labDocumentId)), interpretation: interpretations.find((row) => String(row.labDocumentId) === String(item.labDocumentId)) }];
    }) });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/expert-opinions/:caseId/file', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const opinion = await ApexCareExpertOpinion.findOne({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW' }).select('labDocumentId').lean();
    if (!opinion) { res.status(404).json({ error: { code: 'EXPERT_OPINION_NOT_FOUND', message: 'Open expert-opinion case not found.' } }); return; }
    const document = await LabDocument.findOne({ _id: opinion.labDocumentId, apexcareOrganizationId: auth.organizationId }).select('storageKey storageProvider mimeType fileName').lean();
    if (!document) { res.status(404).json({ error: { code: 'LAB_DOCUMENT_NOT_FOUND', message: 'The referred lab report is unavailable.' } }); return; }
    const pdf = await readLabPdf(document.storageKey, document.storageProvider);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${document.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(pdf);
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/expert-opinions/:caseId/verdict', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(verdictSchema, req.body, res);
    if (!input) return;
    const opinion = await ApexCareExpertOpinion.findOneAndUpdate({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW' }, { $set: { ...input, status: 'CLINICIAN_REVIEW', assignedCoordinatorUserId: auth.userId, returnedAt: new Date() } }, { new: true, runValidators: true }).lean();
    if (!opinion) { res.status(404).json({ error: { code: 'EXPERT_OPINION_NOT_FOUND', message: 'Open expert-opinion case not found.' } }); return; }
    const patient = await Patient.findOne({ _id: opinion.patientId, organizationId: opinion.clinicOrganizationId, status: 'ACTIVE' }).select('name').lean();
    await enqueueOutboxEvent({ organizationId: String(opinion.clinicOrganizationId), eventKey: `expert-opinion-returned:${opinion._id}`, eventType: 'APEXCARE_EXPERT_OPINION_RETURNED', aggregateType: 'ApexCareExpertOpinion', aggregateId: String(opinion._id), payload: { recipientUserId: String(opinion.requestedByUserId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), patientId: String(opinion.patientId), caseId: String(opinion._id) } });
    res.json({ data: opinion });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/expert-opinions/:caseId/decision', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(decisionSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Assigned patient not found.' } }); return; }
    const opinion = await ApexCareExpertOpinion.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, patientId, status: 'CLINICIAN_REVIEW' });
    if (!opinion) { res.status(404).json({ error: { code: 'EXPERT_OPINION_NOT_FOUND', message: 'No expert opinion is waiting for this clinician.' } }); return; }
    if (input.decision === 'DECLINED') {
      opinion.status = 'CLOSED'; opinion.clinicianDecision = 'DECLINED'; opinion.clinicianDecisionNotes = input.notes; opinion.clinicianReviewedByUserId = auth.userId as never; opinion.clinicianReviewedAt = new Date();
      await opinion.save();
      res.json({ data: { opinion: opinion.toObject(), carePlanDraft: null } });
      return;
    }
    const adjustment = input.notes!.trim();
    const now = new Date();
    const visit = await OpdVisit.create({ organizationId: auth.organizationId, patientId, visitAt: now, recordedByUserId: auth.userId, clinicianId: auth.userId, status: 'PLAN_UPDATE_REQUESTED', reason: 'ApexCare expert opinion review', assessment: opinion.verdict, planAdjustment: adjustment, outcome: 'PLAN_UPDATE_REQUIRED', clinicianDisposition: 'REQUEST_CARE_PLAN_REVISION', chronicPlanChangeConfirmed: true, clinicianReviewedAt: now });
    const draft = await createHypertensionOpdAmendmentDraft({ organizationId: auth.organizationId, patientId, clinicianId: auth.userId, opdVisitId: String(visit._id), assessment: opinion.verdict ?? 'ApexCare expert opinion reviewed.', planAdjustment: adjustment });
    if ('error' in draft) {
      await OpdVisit.deleteOne({ _id: visit._id, organizationId: auth.organizationId, patientId });
      res.status(409).json({ error: { code: draft.error, message: draft.error === 'ACTIVE_CARE_PLAN_REQUIRED' ? 'An active care plan is required before generating an amendment.' : 'A plan amendment is already awaiting clinician review.' } });
      return;
    }
    visit.planUpdateDraftId = draft._id;
    await visit.save();
    opinion.status = 'CLOSED'; opinion.clinicianDecision = input.decision; opinion.clinicianDecisionNotes = adjustment; opinion.clinicianReviewedByUserId = auth.userId as never; opinion.clinicianReviewedAt = now; opinion.carePlanDraftId = draft._id;
    await opinion.save();
    res.status(201).json({ data: { opinion: opinion.toObject(), carePlanDraft: draft } });
  } catch (error) { next(error); }
});

