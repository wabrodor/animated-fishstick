import type { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, requireOrganizationType, requireRoles } from '../auth.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { MedicineCatalogue, MedicineCatalogueResearchRequest, MedicationDraft, MedicationRecord } from '../models.js';
import { buildMedicineSearchTrigrams, normalizeMedicineText } from '../medicine/normalization.js';
import { protectedRouter, routeParam } from './shared.js';

const ingredientSchema = z.object({
  ingredientName: z.string().trim().min(2).max(140),
  strengthText: z.string().trim().min(1).max(64),
});


const rejectResearchSchema = z.object({ reason: z.string().trim().min(10).max(1000) });

const researchUpdateSchema = z.object({
  researchNotes: z.string().trim().min(10).max(4000),
  proposedProduct: z.object({
    brandName: z.string().trim().min(2).max(240),
    manufacturerName: z.string().trim().min(2).max(240).optional(),
    dosageForm: z.string().trim().min(2).max(80),
    releaseType: z.string().trim().max(80).optional(),
    ingredients: z.array(ingredientSchema).min(1).max(8),
  }),
  evidenceSources: z.array(z.object({
    label: z.string().trim().min(3).max(200),
    url: z.string().trim().url().max(1000).optional(),
    notes: z.string().trim().max(1000).optional(),
  }).refine((item) => Boolean(item.url || item.notes), 'Add a source URL or describe the evidence.')).min(1).max(10),
});

function authContext(req: Request) {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth) throw new Error('AUTH_CONTEXT_MISSING');
  return auth;
}

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}

protectedRouter.get('/apexcare/medicine-catalogue-research-queue', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR', 'APEXCARE_SPECIALIST', 'PLATFORM_ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const status = typeof req.query.status === 'string' && ['OPEN', 'CLAIMED', 'PENDING_APPROVAL', 'PUBLISHED', 'REJECTED', 'CANCELLED'].includes(req.query.status)
      ? req.query.status : { $in: ['OPEN', 'CLAIMED', 'PENDING_APPROVAL'] };
    const requests = await MedicineCatalogueResearchRequest.find({ apexcareOrganizationId: auth.organizationId, status })
      .sort({ createdAt: 1 }).limit(200).lean();
    res.json({ data: requests });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/medicine-catalogue-research/:requestId/claim', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const requestId = routeParam(req.params.requestId, 'requestId');
    const research = await MedicineCatalogueResearchRequest.findOneAndUpdate(
      { _id: requestId, apexcareOrganizationId: auth.organizationId, $or: [{ status: 'OPEN' }, { status: 'CLAIMED', assignedToUserId: auth.userId }] },
      { $set: { status: 'CLAIMED', assignedToUserId: auth.userId } },
      { new: true },
    ).lean();
    if (!research) { fail(res, 409, 'RESEARCH_REQUEST_UNAVAILABLE', 'This request is already claimed, closed or unavailable.'); return; }
    res.json({ data: research });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/medicine-catalogue-research/:requestId/research', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR', 'APEXCARE_SPECIALIST'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const parsed = researchUpdateSchema.safeParse(req.body);
    if (!parsed.success) { fail(res, 422, 'INVALID_RESEARCH_DETAILS', parsed.error.issues[0]?.message ?? 'Research details are invalid.'); return; }
    const requestId = routeParam(req.params.requestId, 'requestId');
    const research = await MedicineCatalogueResearchRequest.findOne({ _id: requestId, apexcareOrganizationId: auth.organizationId, status: 'CLAIMED', assignedToUserId: auth.userId });
    if (!research) { fail(res, 404, 'RESEARCH_REQUEST_NOT_ASSIGNED', 'Claim this research request before submitting findings.'); return; }
    research.researchNotes = parsed.data.researchNotes;
    research.proposedProduct = parsed.data.proposedProduct as never;
    research.evidenceSources = parsed.data.evidenceSources as never;
    research.status = 'PENDING_APPROVAL';
    research.researchedByUserId = auth.userId as never;
    research.researchedAt = new Date();
    await research.save();
    res.json({ data: research.toObject() });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/medicine-catalogue-research/:requestId/reject', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_SPECIALIST'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const parsed = rejectResearchSchema.safeParse(req.body);
    if (!parsed.success) { fail(res, 422, 'RESEARCH_REJECTION_REASON_REQUIRED', parsed.error.issues[0]?.message ?? 'Provide a reason for rejecting this catalogue proposal.'); return; }
    const research = await MedicineCatalogueResearchRequest.findOne({ _id: routeParam(req.params.requestId, 'requestId'), apexcareOrganizationId: auth.organizationId, status: 'PENDING_APPROVAL' });
    if (!research) { fail(res, 404, 'RESEARCH_REQUEST_NOT_PENDING', 'This research request is not awaiting catalogue approval.'); return; }
    research.status = 'REJECTED';
    research.rejectionReason = parsed.data.reason;
    research.reviewedByUserId = auth.userId as never;
    research.reviewedAt = new Date();
    await research.save();
    await enqueueOutboxEvent({
      organizationId: String(research.clinicOrganizationId),
      eventKey: `medicine-catalogue-research-rejected:${research._id}`,
      eventType: 'MEDICINE_CATALOGUE_RESEARCH_REJECTED',
      aggregateType: 'MedicineCatalogueResearchRequest',
      aggregateId: String(research._id),
      payload: { requestedByUserId: String(research.requestedByUserId), patientId: String(research.patientId), medicineName: research.requestedName, reason: parsed.data.reason },
    });
    res.json({ data: research.toObject() });
  } catch (error) { next(error); }
});

// Catalogue publication is deliberately separate from coordinator research.
// Only an ApexCare specialist or platform administrator can publish a shared product.
protectedRouter.patch('/apexcare/medicine-catalogue-research/:requestId/publish', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_SPECIALIST', 'PLATFORM_ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const research = await MedicineCatalogueResearchRequest.findOne({ _id: routeParam(req.params.requestId, 'requestId'), apexcareOrganizationId: auth.organizationId, status: 'PENDING_APPROVAL' });
    if (!research) { fail(res, 404, 'RESEARCH_REQUEST_NOT_PENDING', 'This research request is not awaiting catalogue approval.'); return; }
    const proposed = research.proposedProduct as any;
    if (!proposed?.brandName || !Array.isArray(proposed.ingredients) || proposed.ingredients.length === 0 || !research.evidenceSources?.length) {
      fail(res, 422, 'CATALOGUE_EVIDENCE_INCOMPLETE', 'A product name, ingredients and supporting evidence are required before publication.'); return;
    }
    const normalizedBrandName = normalizeMedicineText(proposed.brandName);
    const ingredients = proposed.ingredients.map((item: any) => ({
      ingredientName: String(item.ingredientName).trim(),
      normalizedIngredient: normalizeMedicineText(String(item.ingredientName)),
      strengthText: String(item.strengthText).trim(),
      sourceText: `${String(item.ingredientName).trim()} ${String(item.strengthText).trim()}`,
    }));
    const matchText = [proposed.brandName, proposed.manufacturerName, proposed.dosageForm, proposed.releaseType, ...ingredients.map((item: any) => `${item.ingredientName} ${item.strengthText}`)].filter(Boolean).join(' ');
    const catalogue = await MedicineCatalogue.findOneAndUpdate(
      { source: 'APEXCARE_VERIFIED', sourceId: String(research._id) },
      { $set: {
        source: 'APEXCARE_VERIFIED', sourceDatasetVersion: 'APEXCARE_CURATED_V1', sourceId: String(research._id),
        brandName: proposed.brandName, normalizedBrandName,
        nameSearchTrigrams: buildMedicineSearchTrigrams(`${proposed.brandName} ${ingredients.map((item: any) => item.ingredientName).join(' ')}`),
        manufacturerName: proposed.manufacturerName, productType: proposed.dosageForm, dosageForm: proposed.dosageForm,
        releaseType: proposed.releaseType, ingredients, discontinued: false, matchText, importedAt: new Date(),
      } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    research.status = 'PUBLISHED';
    research.reviewedByUserId = auth.userId as never;
    research.reviewedAt = new Date();
    research.publishedCatalogueId = catalogue._id as never;
    await research.save();

    // Attach the new item as a candidate only. Never confirm it for the patient.
    const draft = await MedicationDraft.findById(research.medicationDraftId);
    const draftItem = (draft?.medications as any)?.id(String(research.medicationDraftItemId));
    if (draftItem) {
      draftItem.set('catalogueIdentity', {
        status: 'PENDING_CONFIRMATION', medicineCatalogueId: catalogue._id, sourceId: catalogue.sourceId,
        brandName: catalogue.brandName, manufacturerName: catalogue.manufacturerName, dosageForm: catalogue.dosageForm,
        releaseType: catalogue.releaseType, ingredients,
      });
      await draft?.save();
    }
    await MedicationRecord.updateOne(
      { medicationDraftId: research.medicationDraftId, medicationDraftItemId: research.medicationDraftItemId },
      { $set: { catalogueMatch: { status: 'PENDING_CONFIRMATION', medicineCatalogueId: catalogue._id, sourceId: catalogue.sourceId, brandName: catalogue.brandName, dosageForm: catalogue.dosageForm, releaseType: catalogue.releaseType, ingredients } } },
    );
    await enqueueOutboxEvent({
      organizationId: String(research.clinicOrganizationId),
      eventKey: `medicine-catalogue-research-published:${research._id}`,
      eventType: 'MEDICINE_CATALOGUE_RESEARCH_PUBLISHED',
      aggregateType: 'MedicineCatalogueResearchRequest',
      aggregateId: String(research._id),
      payload: { patientId: String(research.patientId), medicineName: research.requestedName, strength: research.requestedStrength },
    });
    res.json({ data: { request: research.toObject(), catalogueId: String(catalogue._id), identityStatus: 'PENDING_CONFIRMATION' } });
  } catch (error) { next(error); }
});
