const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const Patient = require('../models/Patient');
const { classifyTriage } = require('../utils/triageEngine');
const { requireAuth, requireRole } = require('../middleware/auth');
const { sendError, isNonEmptyString, isObjectId } = require('../utils/http');

const ACTIVE_STATUSES = ['Registered', 'Vitals Taken', 'Triaged'];
const STATUSES = ['Registered', 'Vitals Taken', 'Triaged', 'In Treatment', 'Discharged'];
const DISPOSITIONS = ['Discharge', 'Admit', 'Referral'];

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Self-registration is public. Allow a busy check-in kiosk (one shared IP)
// while stopping scripted mass sign-ups.
const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 50,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many registrations from this device. Please ask staff for help.' }
});

// Reject malformed ids before they reach Mongo.
router.param('id', (req, res, next, id) => {
  if (!isObjectId(id)) {
    return res.status(404).json({ message: 'Patient not found' });
  }
  return next();
});

// ── Public routes (patients, no staff login) ───────────────────────────────

// Create new patient (Phase 1: self-registration)
router.post('/', registrationLimiter, async (req, res) => {
  try {
    const { name, icNumber, dateOfBirth, gender, contactNumber, chiefComplaint } = req.body;
    if (![name, icNumber, dateOfBirth, gender, contactNumber, chiefComplaint].every(isNonEmptyString)) {
      return res.status(400).json({ message: 'All registration fields are required' });
    }

    // Generate patient ID
    const count = await Patient.countDocuments();
    const patientId = `P${String(count + 1).padStart(6, '0')}`;

    // Generate daily queue number
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayCount = await Patient.countDocuments({
      arrivalTime: { $gte: startOfDay }
    });
    const queueNumber = todayCount + 1;

    // Secret that lets this patient (and only this patient) follow their own
    // record on the waiting screen. Only the hash is stored.
    const accessToken = crypto.randomBytes(32).toString('base64url');

    const patient = new Patient({
      patientId,
      queueNumber,
      name,
      icNumber,
      dateOfBirth,
      gender,
      contactNumber,
      chiefComplaint,
      accessTokenHash: hashToken(accessToken),
      status: 'Registered'
    });

    const newPatient = await patient.save();
    res.status(201).json({ ...newPatient.toJSON(), accessToken });
  } catch (error) {
    sendError(res, error, 400);
  }
});

// Patient's own record + queue position, for the waiting screen.
// Requires the access token issued at registration (X-Patient-Token header).
router.get('/:id/self', async (req, res) => {
  try {
    const token = req.get('X-Patient-Token');
    const patient = isNonEmptyString(token)
      ? await Patient.findById(req.params.id).select('+accessTokenHash')
      : null;

    const expected = patient?.accessTokenHash ? Buffer.from(patient.accessTokenHash, 'hex') : null;
    const provided = isNonEmptyString(token) ? Buffer.from(hashToken(token), 'hex') : null;
    if (!expected || !provided || expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      // Same response whether the id or the token is wrong, so ids can't be probed.
      return res.status(404).json({ message: 'Registration not found' });
    }

    const result = patient.toJSON();
    if (ACTIVE_STATUSES.includes(patient.status)) {
      // Count how many Registered patients arrived before this one
      result.position = await Patient.countDocuments({
        status: 'Registered',
        arrivalTime: { $lte: patient.arrivalTime }
      });
      result.totalWaiting = await Patient.countDocuments({ status: 'Registered' });
    }
    res.json(result);
  } catch (error) {
    sendError(res, error);
  }
});

// ── Staff-only routes ──────────────────────────────────────────────────────
router.use(requireAuth, requireRole('admin', 'clinician'));

// Get all patients
router.get('/', async (req, res) => {
  try {
    const patients = await Patient.find().sort({ arrivalTime: -1 });
    res.json(patients);
  } catch (error) {
    sendError(res, error);
  }
});

// Get statistics (must be before /:id)
router.get('/stats/overview', async (req, res) => {
  try {
    const totalPatients = await Patient.countDocuments();
    const registered = await Patient.countDocuments({ status: 'Registered' });
    const vitalsTaken = await Patient.countDocuments({ status: 'Vitals Taken' });
    const triaged = await Patient.countDocuments({ status: 'Triaged' });
    const inTreatment = await Patient.countDocuments({ status: 'In Treatment' });
    const discharged = await Patient.countDocuments({ status: 'Discharged' });

    const triageStats = await Patient.aggregate([
      { $match: { triageCategory: { $ne: null } } },
      {
        $group: {
          _id: '$triageCategory',
          count: { $sum: 1 }
        }
      }
    ]);

    // Average triage time: arrivalTime → triageTimestamp (minutes)
    const triageTimeAgg = await Patient.aggregate([
      { $match: { triageTimestamp: { $ne: null }, arrivalTime: { $ne: null } } },
      { $project: { d: { $divide: [{ $subtract: ['$triageTimestamp', '$arrivalTime'] }, 60000] } } },
      { $group: { _id: null, avg: { $avg: '$d' } } }
    ]);

    // Average waiting time: triageTimestamp → treatment.treatmentStartTime (minutes)
    const waitingTimeAgg = await Patient.aggregate([
      { $match: { triageTimestamp: { $ne: null }, 'treatment.treatmentStartTime': { $ne: null } } },
      { $project: { d: { $divide: [{ $subtract: ['$treatment.treatmentStartTime', '$triageTimestamp'] }, 60000] } } },
      { $group: { _id: null, avg: { $avg: '$d' } } }
    ]);

    // Average consultation time: treatmentStartTime → treatmentEndTime (minutes)
    const consultTimeAgg = await Patient.aggregate([
      { $match: { 'treatment.treatmentStartTime': { $ne: null }, 'treatment.treatmentEndTime': { $ne: null } } },
      { $project: { d: { $divide: [{ $subtract: ['$treatment.treatmentEndTime', '$treatment.treatmentStartTime'] }, 60000] } } },
      { $group: { _id: null, avg: { $avg: '$d' } } }
    ]);

    const edCongestion = await Patient.countDocuments({ status: { $ne: 'Discharged' } });

    // Active = not yet discharged AND no final disposition recorded.
    // Waiting Area counts only Registered patients (pre-triage) + Cat 3 triaged patients.
    const activeFilter = {
      status: { $ne: 'Discharged' },
      'treatment.disposition': { $nin: ['Discharge', 'Admit', 'Referral'] },
    };
    const resusOccupied   = await Patient.countDocuments({ triageCategory: 1, ...activeFilter });
    const edBedOccupied   = await Patient.countDocuments({ triageCategory: 2, ...activeFilter });
    const waitingOccupied = await Patient.countDocuments({
      $or: [{ triageCategory: 3 }, { status: 'Registered' }],
      ...activeFilter,
    });

    // Average Length of Stay: arrivalTime → treatment.treatmentEndTime (minutes)
    const losAgg = await Patient.aggregate([
      { $match: { 'treatment.treatmentEndTime': { $ne: null }, arrivalTime: { $ne: null } } },
      { $project: { d: { $divide: [{ $subtract: ['$treatment.treatmentEndTime', '$arrivalTime'] }, 60000] } } },
      { $group: { _id: null, avg: { $avg: '$d' } } }
    ]);

    const round1 = (v) => v != null ? Math.round(v * 10) / 10 : null;

    res.json({
      totalPatients,
      registered,
      vitalsTaken,
      triaged,
      inTreatment,
      discharged,
      triageStats,
      averageTriageTime: round1(triageTimeAgg[0]?.avg),
      averageWaitingTime: round1(waitingTimeAgg[0]?.avg),
      averageConsultationTime: round1(consultTimeAgg[0]?.avg),
      averageLOS: round1(losAgg[0]?.avg),
      edCongestion,
      resusOccupied,
      edBedOccupied,
      waitingOccupied,
    });
  } catch (error) {
    sendError(res, error);
  }
});

// Get patient by ID
router.get('/:id', async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }
    res.json(patient);
  } catch (error) {
    sendError(res, error);
  }
});

// Submit vitals and get AI triage recommendation (Phase 2: nurse)
router.post('/:id/vitals', async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    if (patient.status !== 'Registered') {
      return res.status(400).json({ message: 'Vitals can only be submitted for Registered patients' });
    }

    // Save vital signs
    patient.vitalSigns = {
      spO2: req.body.spO2,
      respiratoryRate: req.body.respiratoryRate,
      heartRate: req.body.heartRate,
      systolicBP: req.body.systolicBP,
      diastolicBP: req.body.diastolicBP,
      gcs: req.body.gcs,
      painScore: req.body.painScore,
      temperature: req.body.temperature,
      glucose: req.body.glucose
    };

    // Run AI triage classification
    const triageResult = classifyTriage(patient.vitalSigns);

    patient.aiTriageCategory = triageResult.category;
    patient.aiTriageColor = triageResult.color;

    const updatedPatient = await patient.save();

    res.json({
      patient: updatedPatient,
      triageResult
    });
  } catch (error) {
    sendError(res, error, 400);
  }
});

// Confirm or override triage (nurse decision)
router.post('/:id/triage-confirm', async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    if (patient.status !== 'Registered' && patient.status !== 'Vitals Taken') {
      return res.status(400).json({ message: 'Triage can only be confirmed for patients with vitals taken' });
    }

    if (!patient.vitalSigns || !patient.vitalSigns.heartRate) {
      return res.status(400).json({ message: 'Vitals must be recorded before confirming triage' });
    }

    const colorMap = { 1: 'Red', 2: 'Yellow', 3: 'Green' };
    const confirmedCategory = Number(req.body.confirmedCategory);
    if (![1, 2, 3].includes(confirmedCategory)) {
      return res.status(400).json({ message: 'confirmedCategory must be 1, 2 or 3' });
    }
    const { nurseOverrideReason } = req.body;
    if (nurseOverrideReason != null && typeof nurseOverrideReason !== 'string') {
      return res.status(400).json({ message: 'nurseOverrideReason must be text' });
    }

    patient.triageCategory = confirmedCategory;
    patient.triageColor = colorMap[confirmedCategory];
    patient.nurseOverride = req.body.nurseOverride === true;
    patient.nurseOverrideReason = nurseOverrideReason || null;
    // Recorded from the logged-in account, not from the request body.
    patient.triagedBy = req.user.name || req.user.username;
    patient.triageTimestamp = new Date();
    patient.status = 'Triaged';

    // Auto-assign location based on Malaysian ER activity diagram
    const locationMap = {
      1: 'Resuscitation Zone',  // Cat 1 (Red) - Immediate resus
      2: 'ED Bed',              // Cat 2 (Yellow) - Urgent but stable
      3: 'Waiting Area'         // Cat 3 (Green) - Non-urgent
    };
    patient.assignedLocation = locationMap[confirmedCategory] || 'Waiting Area';

    const updatedPatient = await patient.save();
    res.json(updatedPatient);
  } catch (error) {
    sendError(res, error, 400);
  }
});

// Complete treatment (clinician)
router.post('/:id/treatment', async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    if (patient.status !== 'In Treatment') {
      return res.status(400).json({ message: 'Treatment can only be completed for patients currently in treatment' });
    }

    const { provisionalDiagnosis, clinicalNotes, treatmentGiven, disposition, dispositionReason } = req.body;

    if ([clinicalNotes, treatmentGiven].some(v => v != null && typeof v !== 'string')) {
      return res.status(400).json({ message: 'Clinical notes and treatment must be text' });
    }
    if (!isNonEmptyString(provisionalDiagnosis)) {
      return res.status(400).json({ message: 'Provisional diagnosis is required' });
    }
    if (!DISPOSITIONS.includes(disposition)) {
      return res.status(400).json({ message: 'Valid disposition is required (Discharge, Admit, or Referral)' });
    }
    if (!isNonEmptyString(dispositionReason)) {
      return res.status(400).json({ message: 'Reason for disposition is required' });
    }

    patient.treatment = {
      provisionalDiagnosis: provisionalDiagnosis.trim(),
      clinicalNotes: clinicalNotes || '',
      treatmentGiven: treatmentGiven || '',
      disposition,
      dispositionReason: dispositionReason.trim(),
      // Recorded from the logged-in account, not from the request body.
      treatedBy: displayDoctorName(req.user),
      treatmentStartTime: patient.updatedAt,
      treatmentEndTime: new Date()
    };

    patient.status = 'Discharged';

    const updatedPatient = await patient.save();
    res.json(updatedPatient);
  } catch (error) {
    sendError(res, error, 400);
  }
});

// Update patient
router.patch('/:id', async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    // Only the fields the dashboards legitimately change may be updated here.
    // Clinical data goes through the dedicated vitals/triage/treatment routes.
    const { status, treatment } = req.body;
    const disposition = treatment?.disposition;

    if (status === undefined && disposition === undefined) {
      return res.status(400).json({ message: 'Nothing to update (allowed: status, treatment.disposition)' });
    }
    if (status !== undefined) {
      if (!STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid status' });
      }
      if (status === 'In Treatment' && patient.status !== 'In Treatment') {
        patient.assignedDoctor = displayDoctorName(req.user);
      }
      patient.status = status;
    }
    if (disposition !== undefined) {
      if (!DISPOSITIONS.includes(disposition)) {
        return res.status(400).json({ message: 'Invalid disposition' });
      }
      patient.set('treatment.disposition', disposition);
    }

    const updatedPatient = await patient.save();
    res.json(updatedPatient);
  } catch (error) {
    sendError(res, error, 400);
  }
});

// Delete patient
router.delete('/:id', requireRole('admin'), async (req, res) => {
  try {
    const patient = await Patient.findById(req.params.id);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    await patient.deleteOne();
    res.json({ message: 'Patient deleted' });
  } catch (error) {
    sendError(res, error);
  }
});

function displayDoctorName(user) {
  const name = user.name || user.username;
  return name.startsWith('Dr.') ? name : `Dr. ${name}`;
}

module.exports = router;
