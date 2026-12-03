const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');

// Verifies the Bearer token and loads the current user onto req.user.
// The user is re-read from the database so that deleted accounts and role
// changes take effect immediately rather than when the token expires.
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({ message: 'Authentication required' });
  }

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch (err) {
    return res.status(401).json({ message: 'Invalid or expired session' });
  }

  if (typeof payload.id !== 'string' || !mongoose.Types.ObjectId.isValid(payload.id)) {
    return res.status(401).json({ message: 'Invalid or expired session' });
  }

  try {
    const user = await User.findById(payload.id).select('username role name').lean();
    if (!user) {
      return res.status(401).json({ message: 'Invalid or expired session' });
    }
    req.user = { id: String(user._id), username: user.username, role: user.role, name: user.name };
    return next();
  } catch (err) {
    return next(err);
  }
}

// Usage: router.get('/x', requireAuth, requireRole('admin'), handler)
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'You do not have permission to perform this action' });
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole };
