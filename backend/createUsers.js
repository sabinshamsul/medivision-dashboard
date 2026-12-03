// Seeds the two staff accounts used by the dashboards.
//
// Passwords come from SEED_ADMIN_PASSWORD / SEED_CLINICIAN_PASSWORD. When a
// variable is not set a random password is generated and printed once, so no
// well-known default password ever exists. Existing accounts with the same
// username are updated in place. The old demo `patient` login (role
// "patient", password "patient123") is removed; no other users are touched.
//
// Run it locally or from a one-off shell, never as a build/start command:
// generated passwords are printed to stdout and would end up in hosted logs.
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const User = require('./models/User');

const MIN_PASSWORD_LENGTH = 8;

function resolvePassword(envName) {
  const fromEnv = process.env[envName];
  if (fromEnv) {
    if (fromEnv.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`${envName} must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }
    return { password: fromEnv, generated: false };
  }
  return { password: crypto.randomBytes(12).toString('base64url'), generated: true };
}

const accounts = [
  { username: 'admin', role: 'admin', name: 'Admin User', email: 'admin@medivision.com', env: 'SEED_ADMIN_PASSWORD' },
  { username: 'doctor', role: 'clinician', name: 'Khairul Aming', email: 'doctor@medivision.com', env: 'SEED_CLINICIAN_PASSWORD' },
];

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is not set');
  }
  await mongoose.connect(process.env.MONGO_URI);
  console.log('✅ Connected to MongoDB');

  console.log('\n📋 Staff accounts:');
  console.log('-----------------------------------');
  for (const account of accounts) {
    const { password, generated } = resolvePassword(account.env);
    await User.findOneAndUpdate(
      { username: account.username },
      {
        username: account.username,
        role: account.role,
        name: account.name,
        email: account.email,
        password: await bcrypt.hash(password, 10),
      },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    const shown = generated ? `${password}  (generated — save it now, it is not stored anywhere)` : `(from ${account.env})`;
    console.log(`${account.role.padEnd(9)}  ${account.username} / ${shown}`);
  }
  console.log('-----------------------------------\n');

  // Patients don't log in; drop the legacy demo patient account if present.
  const removed = await User.deleteMany({ username: 'patient', role: 'patient' });
  if (removed.deletedCount) console.log('🗑️  Removed legacy demo "patient" account');
}

main()
  .then(() => mongoose.disconnect())
  .catch(err => {
    console.error('❌ Error:', err.message);
    process.exit(1);
  });
