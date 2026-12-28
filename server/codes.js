'use strict';

const crypto = require('node:crypto');

// Unambiguous 32-character alphabet (omits 0, O, 1, I, L)
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZV';

function rawCode(length = 8) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += ALPHABET[bytes[i] % ALPHABET.length];
  }
  return out;
}

function formatCode(raw) {
  const clean = normalizeCode(raw);
  if (clean.length <= 4) return clean;
  const parts = [];
  for (let i = 0; i < clean.length; i += 4) {
    parts.push(clean.slice(i, i + 4));
  }
  return parts.join('-');
}

function normalizeCode(input) {
  if (typeof input !== 'string') return '';
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
}

function generateUniqueShareCode(db, maxAttempts = 20) {
  const stmt = db.prepare('SELECT 1 FROM files WHERE share_code = ?');
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const length = attempt < 12 ? 8 : 10;
    const formatted = formatCode(rawCode(length));
    const exists = stmt.get(formatted);
    if (!exists) return formatted;
  }
  throw new Error('Could not generate a unique sharing code');
}

module.exports = {
  generateUniqueShareCode,
  normalizeCode,
  formatCode,
};
