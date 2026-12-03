const express = require('express');
const router = express.Router();
const axios = require('axios');
const Patient = require('../models/Patient');
const { requireAuth, requireRole } = require('../middleware/auth');
const { isObjectId } = require('../utils/http');

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || 'http://localhost:7860';
// Shared secret for the FastAPI service (optional; must match its AI_SERVICE_API_KEY).
const AI_SERVICE_API_KEY = process.env.AI_SERVICE_API_KEY;

router.use(requireAuth, requireRole('admin', 'clinician'));

function computeAge(dob) {
  const birth = new Date(dob);
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return age;
}

// POST /api/ai/predict
router.post('/predict', async (req, res) => {
  try {
    const { patientId, vitals } = req.body;
    if (!isObjectId(patientId) || !vitals || typeof vitals !== 'object') {
      return res.status(400).json({ message: 'patientId and vitals are required' });
    }

    const patient = await Patient.findById(patientId);
    if (!patient) {
      return res.status(404).json({ message: 'Patient not found' });
    }

    const age = computeAge(patient.dateOfBirth);
    const gender = patient.gender === 'Male' ? 1 : 0;

    const payload = {
      age,
      gender,
      systolic_bp: vitals.systolicBP,
      diastolic_bp: vitals.diastolicBP,
      heart_rate: vitals.heartRate,
      resp_rate: vitals.respiratoryRate,
      spo2: vitals.spO2,
      pain_score: vitals.painScore,
      temperature: vitals.temperature
    };

    const aiResponse = await axios.post(`${AI_SERVICE_URL}/predict`, payload, {
      timeout: 15000,
      headers: AI_SERVICE_API_KEY ? { 'X-API-Key': AI_SERVICE_API_KEY } : {}
    });

    res.json({
      aiPrediction: aiResponse.data,
      mappedFeatures: {
        age,
        gender: patient.gender
      }
    });
  } catch (error) {
    // Surface the upstream status so e.g. a 401 (API key mismatch) is obvious in logs.
    console.error('AI prediction error:', error.response?.status ?? '-', error.message);

    res.status(200).json({
      aiPrediction: null,
      error: 'AI service unavailable — using rule-based triage only'
    });
  }
});

module.exports = router;
