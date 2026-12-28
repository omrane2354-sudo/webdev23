'use strict';

const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));

module.exports = {
  PORT: Number(process.env.PORT || 3000),
  HOST: process.env.HOST || '127.0.0.1',
  DATA_DIR,
  DB_PATH: path.join(DATA_DIR, 'relaydrop.sqlite'),
  UPLOAD_PARTS_DIR: path.join(DATA_DIR, 'uploads'),
  OBJECTS_DIR: path.join(DATA_DIR, 'objects'),
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),

  // File & chunk limits
  MAX_FILE_SIZE: Number(process.env.MAX_FILE_SIZE || 500 * 1024 * 1024), // 500 MB
  DEFAULT_CHUNK_SIZE: 4 * 1024 * 1024, // 4 MB
  MIN_CHUNK_SIZE: 1 * 1024 * 1024, // 1 MB (lower bound enforced for normal files; tests can override via env)
  HARD_MIN_CHUNK_SIZE: Number(process.env.MIN_CHUNK_SIZE || 64 * 1024), // 64 KB floor for testability & small custom chunks
  MAX_CHUNK_SIZE: 16 * 1024 * 1024, // 16 MB
  MAX_JSON_BODY: 64 * 1024, // 64 KB

  // Expiration windows
  SESSION_TTL_MS: 7 * 24 * 60 * 60 * 1000, // 7 days
  UPLOAD_SESSION_TTL_MS: Number(process.env.UPLOAD_SESSION_TTL_MS || 24 * 60 * 60 * 1000), // 24 hours
  DEFAULT_SHARE_TTL_SECONDS: 24 * 60 * 60, // 24 hours
  MIN_SHARE_TTL_SECONDS: 60, // 1 minute
  MAX_SHARE_TTL_SECONDS: 30 * 24 * 60 * 60, // 30 days
  SWEEP_INTERVAL_MS: Number(process.env.SWEEP_INTERVAL_MS || 10 * 60 * 1000), // 10 minutes

  // Cookies
  SESSION_COOKIE: 'rd_session',
  COOKIE_SECURE: process.env.COOKIE_SECURE === 'true',

  // Rate limits (requests per window)
  RATE_LIMITS: {
    auth: { windowMs: 15 * 60 * 1000, max: Number(process.env.RATE_LIMIT_AUTH || 60) },
    shareLookup: { windowMs: 5 * 60 * 1000, max: Number(process.env.RATE_LIMIT_SHARE || 120) },
    api: { windowMs: 60 * 1000, max: Number(process.env.RATE_LIMIT_API || 600) },
  },
};
