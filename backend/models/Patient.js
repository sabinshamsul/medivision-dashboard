const mongoose = require('mongoose');

const patientSchema = new mongoose.Schema({
  patientId: {
    type: String,
    required: true,
    unique: true
  },
  queueNumber: {
    type: Number
  },
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 200
  },
  icNumber: {
    type: String,
    required: true,
    trim: true,
    maxlength: 30
  },
  dateOfBirth: {
    type: Date,
    required: true
  },
  gender: {
    type: String,
    enum: ['Male', 'Female'],
    required: true
  },
  contactNumber: {
    type: String,
    required: true,
    trim: true,
    maxlength: 40
  },
  bloodType: {
    type: String,
    enum: ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-']
  },
  chiefComplaint: {
    type: String,
    required: true,
    trim: true,
    maxlength: 2000
  },

  // SHA-256 hash of the secret token handed to the patient at self-registration.
  // It lets the anonymous waiting screen read this one record; never returned by queries.
  accessTokenHash: {
    type: String,
    select: false
  },
  arrivalTime: {
    type: Date,
    default: Date.now
  },
  status: {
    type: String,
    enum: ['Registered', 'Vitals Taken', 'Triaged', 'In Treatment', 'Discharged'],
    default: 'Registered'
  },

  // Vital signs (entered by nurse in Phase 2)
  vitalSigns: {
    spO2: Number,
    respiratoryRate: Number,
    heartRate: Number,
    systolicBP: Number,
    diastolicBP: Number,
    gcs: Number,
    painScore: Number,
    temperature: Number,
    glucose: Number
  },

  // Triage fields
  triageCategory: {
    type: Number,
    min: 1,
    max: 3,
    default: null
  },
  triageColor: {
    type: String,
    enum: ['Red', 'Yellow', 'Green'],
    default: null
  },

  // AI triage recommendation
  aiTriageCategory: {
    type: Number,
    min: 1,
    max: 3
  },
  aiTriageColor: {
    type: String,
    enum: ['Red', 'Yellow', 'Green']
  },

  // Nurse override
  nurseOverride: {
    type: Boolean,
    default: false
  },
  nurseOverrideReason: {
    type: String,
    maxlength: 2000
  },
  triagedBy: {
    type: String
  },
  triageTimestamp: {
    type: Date
  },

  assignedDoctor: {
    type: String,
    default: null
  },

  // Location assignment based on triage category (Malaysian ER activity diagram)
  assignedLocation: {
    type: String,
    enum: ['Resuscitation Zone', 'ED Bed', 'Waiting Area'],
    default: null
  },

  // Treatment record (entered by clinician)
  treatment: {
    provisionalDiagnosis: { type: String, maxlength: 2000 },
    clinicalNotes: { type: String, maxlength: 10000 },
    treatmentGiven: { type: String, maxlength: 10000 },
    disposition: {
      type: String,
      enum: ['Discharge', 'Admit', 'Referral']
    },
    dispositionReason: { type: String, maxlength: 2000 },
    treatedBy: String,
    treatmentStartTime: Date,
    treatmentEndTime: Date
  }
}, {
  timestamps: true,
  toJSON: {
    transform: (doc, ret) => {
      delete ret.accessTokenHash;
      return ret;
    }
  }
});

module.exports = mongoose.model('Patient', patientSchema);
