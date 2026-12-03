const mongoose = require('mongoose');

// Send a safe error response. Validation problems caused by the client are
// reported back (they only describe the client's own input); everything else
// is logged server-side and replaced with a generic message so internal
// details (stack traces, driver errors, hostnames) never reach the caller.
function sendError(res, error, fallbackStatus = 500) {
  if (error instanceof mongoose.Error.ValidationError) {
    const message = Object.values(error.errors).map(e => e.message).join('; ');
    return res.status(400).json({ message });
  }
  if (error instanceof mongoose.Error.CastError) {
    return res.status(400).json({ message: 'Invalid request' });
  }
  console.error(error);
  const status = fallbackStatus >= 500 ? fallbackStatus : 400;
  return res.status(status).json({ message: status >= 500 ? 'Internal server error' : 'Invalid request' });
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '';
const isObjectId = (v) => typeof v === 'string' && mongoose.Types.ObjectId.isValid(v) && /^[a-f0-9]{24}$/i.test(v);

module.exports = { sendError, isNonEmptyString, isObjectId };
