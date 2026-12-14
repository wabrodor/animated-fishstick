import { OpdTriageEvent, OpdVisit, Organization, Patient, User } from './models.js';
import { enqueueOutboxEvent } from './outbox.js';

/** Escalate an unacknowledged RED/ORANGE encounter to its configured backup clinician. */
export async function processOpdTriageAcknowledgementEscalation(visitId: string): Promise<boolean> {
  const visit = await OpdVisit.findOne({ _id: visitId, triageAcknowledgedAt: { $exists: false }, triageEvaluations: { $elemMatch: { requiresImmediateAcknowledgement: true } } }).lean();
  if (!visit) return false;
  const org = await Organization.findById(visit.organizationId).select('opdEscalation').lean();
  const backupId = org?.opdEscalation?.backupClinicianId;
  const backup = backupId ? await User.findOne({ _id: backupId, organizationId: visit.organizationId, status: 'ACTIVE', roles: 'CLINICIAN' }).select('_id').lean() : null;
  if (!backup) return false;
  const previousEscalation = await OpdTriageEvent.exists({ opdVisitId: visit._id, eventType: 'ACKNOWLEDGEMENT_ESCALATED' });
  if (previousEscalation) return false;
  const lastTriage = visit.triageEvaluations.at(-1);
  const patient = await Patient.findOne({ _id: visit.patientId, organizationId: visit.organizationId }).select('name').lean();
  await enqueueOutboxEvent({ organizationId: String(visit.organizationId), eventKey: `opd-triage:${visit._id}:ack-timeout`, eventType: 'OPD_TRIAGE_BACKUP_ESCALATION', aggregateType: 'OPD_VISIT', aggregateId: String(visit._id), payload: { patientId: String(visit.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), recipientUserId: String(backup._id), triageLevel: lastTriage?.triageLevel } });
  await OpdTriageEvent.create({ organizationId: visit.organizationId, patientId: visit.patientId, opdVisitId: visit._id, eventType: 'ACKNOWLEDGEMENT_ESCALATED', actorRole: 'SYSTEM', payload: { triageLevel: lastTriage?.triageLevel, escalatedToUserId: String(backup._id) } });
  return true;
}
