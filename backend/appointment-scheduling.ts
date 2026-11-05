import mongoose from 'mongoose';
import { env } from './config.js';
import { Appointment, CareTask, Patient } from './models.js';

const SLOT_MS = 30 * 60 * 1000;

function clinicLocalDateTime(date: Date, timeZone: string, clock: string): Date {
  const dateParts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const dateValues = Object.fromEntries(dateParts.map((part) => [part.type, part.value]));
  const year = Number(dateValues.year);
  const month = Number(dateValues.month);
  const day = Number(dateValues.day);
  const [hour, minute] = clock.split(':').map(Number);
  const desiredAsUtc = Date.UTC(year, month - 1, day, hour, minute);
  let result = desiredAsUtc;
  for (let i = 0; i < 2; i += 1) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(result));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const representedAsUtc = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute));
    result += desiredAsUtc - representedAsUtc;
  }
  return new Date(result);
}

export async function ensureCarePlanAppointment(taskId: string, session?: mongoose.ClientSession) {
  const task = await CareTask.findOne({ _id: taskId, type: 'OPD_VISIT', status: 'PENDING' }).session(session ?? null).lean();
  if (!task) return null;
  const patient = await Patient.findOne({ _id: task.patientId, organizationId: task.organizationId }).select('assignedClinicianId').session(session ?? null).lean();
  if (!patient?.assignedClinicianId) return null;
  const startsAt = clinicLocalDateTime(task.dueAt, env.APPOINTMENT_TIME_ZONE, env.APPOINTMENT_DEFAULT_TIME);
  const alreadyBooked = await Appointment.exists({ organizationId: task.organizationId, startsAt, status: 'SCHEDULED', $or: [{ patientId: task.patientId }, { clinicianId: patient.assignedClinicianId }] }).session(session ?? null);
  const status = startsAt.getTime() <= Date.now() || alreadyBooked ? 'NEEDS_RESCHEDULE' : 'SCHEDULED';
  try {
    return await Appointment.updateOne(
      { careTaskId: task._id },
      { $setOnInsert: {
        organizationId: task.organizationId, patientId: task.patientId, clinicianId: patient.assignedClinicianId,
        source: 'CARE_PLAN', careTaskId: task._id, startsAt, endsAt: new Date(startsAt.getTime() + SLOT_MS),
        type: 'FOLLOW_UP', reason: task.title, status,
      } },
      { upsert: true, session },
    );
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) return null;
    throw error;
  }
}
