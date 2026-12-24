import type { Request, Response, NextFunction } from 'express';
import { AuthenticatedRequest, requireRoles } from '../auth.js';
import { MedicineCatalogue } from '../models.js';
import { matchMedicineCatalogue } from '../medicine/matching.js';
import { getFdaLabelEvidence } from '../medicine/fda-evidence.js';
import { protectedRouter, routeParam } from './shared.js';

function requireClinicalCatalogueAccess(req: Request, res: Response, next: NextFunction) {
  const auth = (req as AuthenticatedRequest).auth;
  const allowed = auth && (
    (auth.organizationType === 'CLINIC' && auth.roles.includes('CLINICIAN')) ||
    (auth.organizationType === 'APEXCARE' && auth.roles.includes('APEXCARE_COORDINATOR'))
  );
  if (!allowed) {
    res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Clinical medicine catalogue access is restricted to clinicians and assigned ApexCare clinical reviewers.' } });
    return;
  }
  next();
}

protectedRouter.post('/medicine-catalogue/match', requireClinicalCatalogueAccess, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = req.body ?? {};
    const medicineName = typeof body.medicineName === 'string' ? body.medicineName.trim() : undefined;
    const ingredientNames = Array.isArray(body.ingredientNames) ? body.ingredientNames.filter((v: unknown) => typeof v === 'string').slice(0, 8) : undefined;
    if ((!medicineName || !medicineName.length) && !ingredientNames?.length) {
      res.status(422).json({ error: { code: 'INVALID_MEDICINE_MATCH_INPUT', message: 'Provide a medicine name or at least one ingredient.' } });
      return;
    }
    if ((medicineName && medicineName.length > 160) || (typeof body.strength === 'string' && body.strength.length > 80) || (ingredientNames ?? []).some((item: string) => item.length > 140)) {
      res.status(422).json({ error: { code: 'MEDICINE_MATCH_INPUT_TOO_LONG', message: 'Medicine name, ingredient names or strength exceed the accepted length.' } });
      return;
    }
    const candidates = await matchMedicineCatalogue({
      medicineName,
      ingredientNames,
      strength: typeof body.strength === 'string' ? body.strength : undefined,
      dosageForm: typeof body.dosageForm === 'string' ? body.dosageForm : undefined,
      releaseType: typeof body.releaseType === 'string' ? body.releaseType : undefined,
      manufacturerName: typeof body.manufacturerName === 'string' ? body.manufacturerName : undefined,
      limit: Number.isInteger(body.limit) ? Math.min(20, Math.max(1, body.limit)) : 8,
    });
    res.json({ data: {
      candidates,
      result: candidates.length ? 'CANDIDATES_FOUND' : 'NO_CATALOGUE_MATCH',
      notice: 'Candidate scores are retrieval aids, not clinical confidence or safety scores. Every candidate is a retrieval suggestion only. Catalogue identity must be explicitly confirmed by a clinician after reviewing the original prescription; fuzzy scores do not establish identity or safety.',
    } });
  } catch (error) { next(error); }
});

protectedRouter.post('/medicine-catalogue/:catalogueId/fda-evidence', requireClinicalCatalogueAccess, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const catalogueId = routeParam(req.params.catalogueId, 'catalogueId');
    const medicine = await MedicineCatalogue.findById(catalogueId)
      .select('brandName ingredients discontinued').lean() as any;
    if (!medicine) {
      res.status(404).json({ error: { code: 'MEDICINE_NOT_FOUND', message: 'Catalogue medicine not found.' } });
      return;
    }
    const ingredientNames = (medicine.ingredients ?? [])
      .map((item: { ingredientName?: string }) => item.ingredientName)
      .filter((value: unknown): value is string => typeof value === 'string' && value.trim().length > 0);
    const evidence = await getFdaLabelEvidence(ingredientNames);
    res.json({ data: {
      medicine: { catalogueId, brandName: medicine.brandName, discontinued: Boolean(medicine.discontinued), ingredientNames },
      evidence,
      interpretation: 'FDA label evidence is supplementary and is not a complete Indian drug-interaction database. No match does not mean no risk.',
    } });
  } catch (error) { next(error); }
});
