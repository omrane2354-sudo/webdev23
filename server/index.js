'use strict';

const config = require('./config');
const { openDatabase } = require('./db');
const { createApp } = require('./app');

const db = openDatabase(config.DB_PATH);
const app = createApp(db, config);

// Initial sweep & periodic cleanup for expired sessions / abandoned multipart uploads
app.runSweep().catch((err) => console.error('[Sweep]', err));
const sweepTimer = setInterval(() => {
  app.runSweep().catch((err) => console.error('[Sweep]', err));
}, config.SWEEP_INTERVAL_MS);
if (sweepTimer.unref) sweepTimer.unref();

app.server.listen(config.PORT, config.HOST, () => {
  console.log(`\n  RelayDrop server running at http://${config.HOST}:${config.PORT}`);
  console.log(`  Max upload size: ${Math.round(config.MAX_FILE_SIZE / (1024 * 1024))} MB`);
  console.log(`  Data directory:  ${config.DATA_DIR}\n`);
});

async function shutdown(signal) {
  console.log(`\n[${signal}] Shutting down RelayDrop gracefully...`);
  clearInterval(sweepTimer);
  await app.close();
  db.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
