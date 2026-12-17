import { type Request } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import { requireRoles } from "../auth.js";
import {
  Appointment,
  CareTask,
  Patient,
  PatientReview,
  User,
} from "../models.js";
import { ensureCarePlanAppointment } from "../appointment-scheduling.js";
import { schedulePatientEngagementRefresh } from "../queues.js";
import {
  authContext,
  findAccessiblePatient,
  parseOrReply,
  protectedRouter,
  routeParam,
} from "./shared.js";

const SLOT_MS = 30 * 60 * 1000;
const appointmentInputSchema = z.object({
  startsAt: z.string().datetime({ offset: true }),
  type: z.enum(["FOLLOW_UP", "LAB_REVIEW", "GENERAL"]).default("FOLLOW_UP"),
  reason: z.string().trim().max(300).optional(),
  patientReviewId: z
    .string()
    .regex(/^[a-f\d]{24}$/i)
    .optional(),
});
const appointmentUpdateSchema = z
  .object({
    startsAt: z.string().datetime({ offset: true }).optional(),
    status: z.enum(["SCHEDULED", "CANCELLED", "NO_SHOW"]).optional(),
    rescheduleNote: z.string().trim().max(500).optional(),
  })
  .refine(
    (value) => value.startsAt !== undefined || value.status !== undefined,
    "Provide a new start time or status.",
  )
  .refine(
    (value) => !(value.startsAt && value.status),
    "Reschedule or update the appointment status in separate actions.",
  )
  .refine(
    (value) => !value.startsAt || !!value.rescheduleNote,
    "Add the patient’s rescheduling request.",
  );

function validateSlot(value: string): Date | null {
  const date = new Date(value);
  if (
    !Number.isFinite(date.getTime()) ||
    date.getTime() <= Date.now() ||
    date.getTime() % SLOT_MS !== 0
  )
    return null;
  return date;
}

function slotConflict(
  organizationId: string,
  patientId: string,
  clinicianId: string,
  startsAt: Date,
  excludeId?: string,
) {
  return Appointment.exists({
    organizationId,
    status: "SCHEDULED",
    startsAt,
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    $or: [{ patientId }, { clinicianId }],
  });
}

protectedRouter.get(
  "/patients/:patientId/appointments",
  requireRoles("CLINIC_ADMIN", "CLINIC_COORDINATOR", "CLINICIAN", "PATIENT"),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, "patientId");
      if (auth.principalType === "PATIENT" && auth.patientId !== patientId) {
        res
          .status(403)
          .json({
            error: {
              code: "PATIENT_SCOPE_FORBIDDEN",
              message: "Patients can only view their own appointments.",
            },
          });
        return;
      }
      const patient =
        auth.principalType === "PATIENT"
          ? await Patient.findOne({
              _id: patientId,
              organizationId: auth.organizationId,
              status: "ACTIVE",
            })
              .select("_id")
              .lean()
          : await findAccessiblePatient(
              patientId,
              auth.organizationId,
              auth.roles,
              auth.userId,
            );
      if (!patient) {
        res
          .status(404)
          .json({
            error: { code: "PATIENT_NOT_FOUND", message: "Patient not found." },
          });
        return;
      }
      // The clinic read may materialize due care-plan appointments; the patient read is strictly read-only.
      if (auth.principalType !== "PATIENT") {
        const pendingVisitTasks = await CareTask.find({
          organizationId: auth.organizationId,
          patientId,
          type: "OPD_VISIT",
          status: "PENDING",
        })
          .select("_id")
          .limit(100)
          .lean();
        for (const task of pendingVisitTasks)
          await ensureCarePlanAppointment(String(task._id));
      }
      const appointments = await Appointment.find({
        organizationId: auth.organizationId,
        patientId,
      })
        .populate("clinicianId", "name")
        .sort({ startsAt: -1 })
        .limit(100)
        .lean();
      res.json({ data: appointments });
    } catch (error) {
      next(error);
    }
  },
);

protectedRouter.get(
  "/appointments/today",
  requireRoles("CLINICIAN"),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const from = new Date(String(req.query.from ?? ""));
      const to = new Date(String(req.query.to ?? ""));
      if (
        !Number.isFinite(from.getTime()) ||
        !Number.isFinite(to.getTime()) ||
        to <= from ||
        to.getTime() - from.getTime() > 36 * 60 * 60 * 1000
      ) {
        res
          .status(422)
          .json({
            error: {
              code: "INVALID_DATE_RANGE",
              message: "Provide a valid day range.",
            },
          });
        return;
      }
      const rows = await Appointment.find({
        organizationId: auth.organizationId,
        clinicianId: auth.userId,
        status: { $in: ["SCHEDULED", "NEEDS_RESCHEDULE"] },
        startsAt: { $gte: from, $lt: to },
      })
        .populate("patientId", "name medicalRecordNumber")
        .sort({ startsAt: 1 })
        .limit(100)
        .lean();
      res.json({ data: rows });
    } catch (error) {
      next(error);
    }
  },
);

protectedRouter.post(
  "/patients/:patientId/appointments",
  requireRoles("CLINIC_ADMIN", "CLINIC_COORDINATOR", "CLINICIAN", "PATIENT"),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, "patientId");
      const input = parseOrReply(appointmentInputSchema, req.body, res);
      if (!input) return;
      if (auth.principalType === "PATIENT" && auth.patientId !== patientId) {
        res
          .status(403)
          .json({
            error: {
              code: "PATIENT_SCOPE_FORBIDDEN",
              message: "Patients can only request appointments for themselves.",
            },
          });
        return;
      }
      const patient =
        auth.principalType === "PATIENT"
          ? await Patient.findOne({
              _id: patientId,
              organizationId: auth.organizationId,
              status: "ACTIVE",
            }).lean()
          : await findAccessiblePatient(
              patientId,
              auth.organizationId,
              auth.roles,
              auth.userId,
            );
      if (!patient) {
        res
          .status(404)
          .json({
            error: { code: "PATIENT_NOT_FOUND", message: "Patient not found." },
          });
        return;
      }
      if (auth.principalType === "PATIENT" && input.patientReviewId) {
        res
          .status(403)
          .json({
            error: {
              code: "PATIENT_REVIEW_BOOKING_FORBIDDEN",
              message:
                "Patient requests cannot be linked to an internal clinic review.",
            },
          });
        return;
      }
      const startsAt = validateSlot(input.startsAt);
      if (!startsAt) {
        res
          .status(422)
          .json({
            error: {
              code: "INVALID_APPOINTMENT_SLOT",
              message: "Choose a future time on a 30-minute slot.",
            },
          });
        return;
      }
      const clinicianId = String(patient.assignedClinicianId);
      const clinician = await User.findOne({
        _id: clinicianId,
        organizationId: auth.organizationId,
        roles: "CLINICIAN",
        status: "ACTIVE",
      })
        .select("_id")
        .lean();
      if (!clinician) {
        res
          .status(409)
          .json({
            error: {
              code: "ASSIGNED_CLINICIAN_UNAVAILABLE",
              message:
                "Assign an active clinician before booking an appointment.",
            },
          });
        return;
      }
      if (input.patientReviewId && !auth.roles.includes("CLINIC_COORDINATOR")) {
        res
          .status(403)
          .json({
            error: {
              code: "COORDINATOR_REVIEW_BOOKING_ONLY",
              message:
                "Only the clinic coordinator can book an appointment through a patient review.",
            },
          });
        return;
      }
      if (auth.principalType === "PATIENT") {
        const duplicateRequest = await Appointment.exists({
          organizationId: auth.organizationId,
          patientId,
          startsAt,
          status: "REQUESTED",
        });
        if (duplicateRequest) {
          res
            .status(409)
            .json({
              error: {
                code: "APPOINTMENT_REQUEST_EXISTS",
                message: "You already have a request for this time.",
              },
            });
          return;
        }
        const endsAt = new Date(startsAt.getTime() + SLOT_MS);
        const request = await Appointment.create({
          organizationId: auth.organizationId,
          patientId,
          clinicianId,
          startsAt,
          endsAt,
          type: input.type,
          reason: input.reason,
          status: "REQUESTED",
          source: "MANUAL",
        });
        await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId, event: 'APPOINTMENT_UPDATED' });
        const view = await Appointment.findById(request._id)
          .populate("clinicianId", "name")
          .lean();
        res.status(201).json({ data: view ?? request.toObject() });
        return;
      }
      const review = input.patientReviewId
        ? await PatientReview.findOne({
            _id: input.patientReviewId,
            organizationId: auth.organizationId,
            patientId,
            status: { $in: ["OPEN", "IN_PROGRESS"] },
          })
        : null;
      if (input.patientReviewId) {
        if (!review) {
          res
            .status(404)
            .json({
              error: {
                code: "PATIENT_REVIEW_NOT_OPEN",
                message:
                  "The patient review is not open for appointment booking.",
              },
            });
          return;
        }
        if (review.opdVisitId) {
          res
            .status(409)
            .json({
              error: {
                code: "PATIENT_REVIEW_ALREADY_INTAKE",
                message:
                  "This review already has a clinic intake; use its linked visit.",
              },
            });
          return;
        }
        if (review.appointmentId) {
          res
            .status(409)
            .json({
              error: {
                code: "PATIENT_REVIEW_APPOINTMENT_EXISTS",
                message:
                  "This patient review already has a booked appointment.",
              },
            });
          return;
        }
        const patientConfirmedByPhone = review.contactStatus === "CONTACTED";
        const patientConfirmedByWhatsApp = Boolean(
          review.whatsappReplyReceivedAt &&
          review.whatsappReplyAppointmentAt &&
          review.whatsappReplyAppointmentAt.getTime() === startsAt.getTime(),
        );
        if (!patientConfirmedByPhone && !patientConfirmedByWhatsApp) {
          res
            .status(409)
            .json({
              error: {
                code: "PATIENT_APPOINTMENT_CONFIRMATION_REQUIRED",
                message:
                  "Record the patient’s phone confirmation or verify their WhatsApp reply with the requested date and time before booking.",
              },
            });
          return;
        }
      }
      if (
        await slotConflict(
          auth.organizationId,
          patientId,
          clinicianId,
          startsAt,
        )
      ) {
        res
          .status(409)
          .json({
            error: {
              code: "APPOINTMENT_SLOT_TAKEN",
              message:
                "That clinician or patient already has an appointment at this time. Choose another slot.",
            },
          });
        return;
      }
      const endsAt = new Date(startsAt.getTime() + SLOT_MS);
      try {
        const appointment = await Appointment.create({
          organizationId: auth.organizationId,
          patientId,
          clinicianId,
          bookedByUserId: auth.userId,
          ...(review ? { patientReviewId: review._id } : {}),
          startsAt,
          endsAt,
          type: input.type,
          reason: input.reason,
          status: "SCHEDULED",
        });
        if (review) {
          review.appointmentId = appointment._id;
          try {
            await review.save();
          } catch (error) {
            await Appointment.deleteOne({
              _id: appointment._id,
              organizationId: auth.organizationId,
            });
            throw error;
          }
        }
        const view = await Appointment.findById(appointment._id)
          .populate("clinicianId", "name")
          .lean();
        res.status(201).json({ data: view ?? appointment.toObject() });
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) {
          res
            .status(409)
            .json({
              error: {
                code: "APPOINTMENT_SLOT_TAKEN",
                message:
                  "That clinician or patient already has an appointment at this time. Choose another slot.",
              },
            });
          return;
        }
        throw error;
      }
    } catch (error) {
      next(error);
    }
  },
);

protectedRouter.patch(
  "/patients/:patientId/appointments/:appointmentId",
  requireRoles("CLINIC_ADMIN", "CLINIC_COORDINATOR"),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, "patientId");
      const appointmentId = routeParam(
        req.params.appointmentId,
        "appointmentId",
      );
      const input = parseOrReply(appointmentUpdateSchema, req.body, res);
      if (!input) return;
      const patient = await findAccessiblePatient(
        patientId,
        auth.organizationId,
        auth.roles,
        auth.userId,
      );
      if (!patient) {
        res
          .status(404)
          .json({
            error: { code: "PATIENT_NOT_FOUND", message: "Patient not found." },
          });
        return;
      }
      const current = await Appointment.findOne({
        _id: appointmentId,
        organizationId: auth.organizationId,
        patientId,
      });
      if (!current) {
        res
          .status(404)
          .json({
            error: {
              code: "APPOINTMENT_NOT_FOUND",
              message: "Appointment not found.",
            },
          });
        return;
      }
      if (current.status === "REQUESTED") {
        if (input.startsAt) {
          res
            .status(409)
            .json({
              error: {
                code: "APPOINTMENT_REQUEST_CONFIRMATION_REQUIRED",
                message:
                  "Confirm or decline the requested slot before rescheduling.",
              },
            });
          return;
        }
        if (input.status === "SCHEDULED") {
          const requestedSlot = validateSlot(current.startsAt.toISOString());
          if (!requestedSlot) {
            res
              .status(409)
              .json({
                error: {
                  code: "APPOINTMENT_REQUEST_SLOT_EXPIRED",
                  message:
                    "The requested time has passed. Ask the patient to submit a new request.",
                },
              });
            return;
          }
          if (
            await slotConflict(
              auth.organizationId,
              patientId,
              String(current.clinicianId),
              requestedSlot,
              String(current._id),
            )
          ) {
            res
              .status(409)
              .json({
                error: {
                  code: "APPOINTMENT_SLOT_TAKEN",
                  message:
                    "That clinician or patient already has an appointment at this time. Ask the patient to choose another slot.",
                },
              });
            return;
          }
          current.status = "SCHEDULED";
        } else if (input.status === "CANCELLED") {
          current.status = "CANCELLED";
        } else {
          res
            .status(422)
            .json({
              error: {
                code: "INVALID_APPOINTMENT_REQUEST_ACTION",
                message: "Confirm the request or decline it.",
              },
            });
          return;
        }
      } else if (!["SCHEDULED", "NEEDS_RESCHEDULE"].includes(current.status)) {
        res
          .status(409)
          .json({
            error: {
              code: "APPOINTMENT_NOT_SCHEDULED",
              message:
                "Only a pending request or scheduled appointment can be changed.",
            },
          });
        return;
      } else if (input.status === "SCHEDULED") {
        res
          .status(409)
          .json({
            error: {
              code: "APPOINTMENT_ALREADY_SCHEDULED",
              message: "This appointment is already scheduled.",
            },
          });
        return;
      }
      if (input.startsAt) {
        const startsAt = validateSlot(input.startsAt);
        if (!startsAt) {
          res
            .status(422)
            .json({
              error: {
                code: "INVALID_APPOINTMENT_SLOT",
                message: "Choose a future time on a 30-minute slot.",
              },
            });
          return;
        }
        if (
          await slotConflict(
            auth.organizationId,
            patientId,
            String(current.clinicianId),
            startsAt,
            String(current._id),
          )
        ) {
          res
            .status(409)
            .json({
              error: {
                code: "APPOINTMENT_SLOT_TAKEN",
                message:
                  "That clinician or patient already has an appointment at this time. Choose another slot.",
              },
            });
          return;
        }
        current.startsAt = startsAt;
        current.endsAt = new Date(startsAt.getTime() + SLOT_MS);
        current.status = "SCHEDULED";
        current.rescheduleNote = input.rescheduleNote;
      }
      if (input.status === "NO_SHOW" && current.endsAt.getTime() > Date.now()) {
        res
          .status(409)
          .json({
            error: {
              code: "APPOINTMENT_NOT_DUE",
              message:
                "A future appointment cannot be marked completed or as a no-show.",
            },
          });
        return;
      }
      if (input.status) current.status = input.status;
      current.statusUpdatedByUserId = new mongoose.Types.ObjectId(auth.userId);
      current.statusUpdatedAt = new Date();
      try {
        await current.save();
      } catch (error) {
        if ((error as { code?: number })?.code === 11000) {
          res
            .status(409)
            .json({
              error: {
                code: "APPOINTMENT_SLOT_TAKEN",
                message:
                  "That clinician or patient already has an appointment at this time. Choose another slot.",
              },
            });
          return;
        }
        throw error;
      }
      if (current.careTaskId) {
        if (input.startsAt)
          await CareTask.updateOne(
            { _id: current.careTaskId, organizationId: auth.organizationId },
            {
              $set: { dueAt: current.startsAt, status: "PENDING" },
              $unset: { completedAt: 1, completedByUserId: 1 },
            },
          );
        if (input.status === "CANCELLED")
          await CareTask.updateOne(
            {
              _id: current.careTaskId,
              organizationId: auth.organizationId,
              status: "PENDING",
            },
            { $set: { status: "SKIPPED" } },
          );
        if (input.status === "NO_SHOW")
          await CareTask.updateOne(
            {
              _id: current.careTaskId,
              organizationId: auth.organizationId,
              status: "PENDING",
            },
            { $set: { status: "OVERDUE" } },
          );
      }
      if (input.status === "SCHEDULED") {
        await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId, event: 'APPOINTMENT_UPDATED' });
      }
      const view = await Appointment.findById(current._id)
        .populate("clinicianId", "name")
        .lean();
      res.json({ data: view ?? current.toObject() });
    } catch (error) {
      next(error);
    }
  },
);
