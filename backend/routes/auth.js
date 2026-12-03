const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const { requireAuth, requireRole } = require('../middleware/auth');
const { sendError, isNonEmptyString } = require('../utils/http');

// Staff accounts that can be created through the API. Patients do not log in.
const ASSIGNABLE_ROLES = ['admin', 'clinician'];
const MIN_PASSWORD_LENGTH = 8;

// Slow down password guessing. Staff often share one hospital NAT IP, so the
// tight limit is per IP + username (one person mistyping, or an attack on one
// account, doesn't lock everyone out); a looser per-IP limit stops spraying.
const loginLimitMessage = { message: 'Too many login attempts. Please try again in 15 minutes.' };
const loginLimiterPerAccount = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => {
    const username = typeof req.body?.username === 'string' ? req.body.username.toLowerCase().slice(0, 100) : '';
    return `${rateLimit.ipKeyGenerator(req.ip)}|${username}`;
  },
  message: loginLimitMessage
});
const loginLimiterPerIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: loginLimitMessage
});

// Register a staff account (admin only)
router.post('/register', requireAuth, requireRole('admin'), async (req, res) => {
  try {
    const { username, password, role, name, email } = req.body;

    if (![username, password, role, name, email].every(isNonEmptyString)) {
      return res.status(400).json({ message: 'username, password, role, name and email are required' });
    }
    if (!ASSIGNABLE_ROLES.includes(role)) {
      return res.status(400).json({ message: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }

    // Check if user exists
    const existingUser = await User.findOne({ $or: [{ username }, { email }] });
    if (existingUser) {
      return res.status(400).json({ message: 'Username or email already exists' });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const user = new User({
      username,
      password: hashedPassword,
      role,
      name,
      email
    });

    await user.save();
    res.status(201).json({ message: 'User registered successfully' });
  } catch (error) {
    sendError(res, error);
  }
});

// Login
router.post('/login', loginLimiterPerIp, loginLimiterPerAccount, async (req, res) => {
  try {
    const { username, password } = req.body;

    // Only accept plain strings so objects like {"$ne": null} never reach the query.
    if (!isNonEmptyString(username) || !isNonEmptyString(password)) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Find user
    const user = await User.findOne({ username });
    // Use a constant dummy hash when user is not found to mitigate timing attacks
    const dummyHash = '$2b$10$C.wJvLCYOtJk9gDC11FXGeuXEt3G.yUpiRaY1oCbcnZ6FQcmGeXy2';
    const hashedPassword = user ? user.password : dummyHash;

    // Check password
    const isMatch = await bcrypt.compare(password, hashedPassword);
    if (!user || !isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Create token
    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '24h', algorithm: 'HS256' }
    );

    res.json({
      token,
      user: {
        id: user._id,
        username: user.username,
        role: user.role,
        name: user.name,
        email: user.email
      }
    });
  } catch (error) {
    sendError(res, error);
  }
});

module.exports = router;
