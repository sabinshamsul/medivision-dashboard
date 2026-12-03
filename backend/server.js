const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

// Fail fast on missing secrets instead of erroring on the first login.
if (!process.env.JWT_SECRET) {
  console.error('❌ JWT_SECRET is not set in environment variables');
  process.exit(1);
}
if (process.env.JWT_SECRET.length < 32) {
  console.warn('⚠️  JWT_SECRET is shorter than 32 characters; use a long random value in production');
}

const app = express();

// Render (and most PaaS hosts) put the app behind one reverse proxy. Trusting
// exactly that hop makes req.ip the real client IP for rate limiting without
// letting clients spoof it via X-Forwarded-For. Override with TRUST_PROXY.
const trustProxy = process.env.TRUST_PROXY ?? (process.env.RENDER ? '1' : '0');
app.set('trust proxy', Number.isNaN(Number(trustProxy)) ? trustProxy : Number(trustProxy));

// Parse query strings with Node's flat parser so `?a[$ne]=x` stays a literal
// string instead of becoming a nested object that could reach a Mongo query.
app.set('query parser', 'simple');
app.disable('x-powered-by');

app.use(helmet());

// CORS: only the configured frontends may call the API from a browser.
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,https://medivision-dashboard.vercel.app')
  .split(',')
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Non-browser clients (curl, server-to-server) send no Origin header.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Patient-Token']
}));

// Middleware
app.use(express.json({ limit: '100kb' }));

// Routes
const patientsRouter = require('./routes/patients');
const authRouter = require('./routes/auth');
const aiRouter = require('./routes/ai');

app.use('/api/patients', patientsRouter);
app.use('/api/auth', authRouter);
app.use('/api/ai', aiRouter);

// Root route
app.get('/', (req, res) => {
  res.json({ 
    message: 'MediVision Backend API Running',
    version: '1.0.0',
    endpoints: {
      auth: '/api/auth',
      patients: '/api/patients',
      ai: '/api/ai'
    }
  });
});

// MongoDB Connection
const connectWithRetry = (retries = 5, delayMs = 5000) => {
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri) {
    console.error('❌ MONGO_URI is not set in environment variables');
    process.exit(1);
  }

  const attemptConnection = (remainingRetries) => {
    mongoose.connect(mongoUri)
      .then(() => {
        console.log('✅ MongoDB connected successfully');

        // Start server
        const PORT = process.env.PORT || 5000;
        app.listen(PORT, () => {
          console.log(`🚀 Server running on http://localhost:${PORT}`);
        });
      })
      .catch((err) => {
        console.error('❌ MongoDB connection error:', err.message);

        if (remainingRetries <= 0) {
          console.error('❌ All MongoDB connection retries exhausted. Exiting.');
          console.log('💡 Make sure MongoDB is running and accessible from this application.');
          process.exit(1);
        }

        console.log(`⏳ Retrying MongoDB connection in ${delayMs / 1000} seconds... (${remainingRetries} retries left)`);
        setTimeout(() => attemptConnection(remainingRetries - 1), delayMs);
      });
  };

  attemptConnection(retries);
};

connectWithRetry();
// Error handling middleware
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status || 400).json({ message: 'Invalid request body' });
  }
  console.error(err.stack);
  res.status(500).json({ message: 'Something went wrong!' });
});
