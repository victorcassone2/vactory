import { createFactory } from './app';
import { EVENTS_DIR, FACTORY_HOME, HOST, IS_DEV, PORT } from './config';

const factory = await createFactory({ port: PORT, home: FACTORY_HOME, eventsDir: EVENTS_DIR, dev: IS_DEV });

factory.server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(err.code === 'EADDRINUSE' ? `[factory] Port ${PORT} is in use. Is Vactory already running? Set FACTORY_PORT to use another port.` : err);
  process.exit(1);
});

factory.server.listen(PORT, HOST, () => {
  console.log(`\n  Vactory is running at http://${HOST}:${PORT}\n  Data: ${FACTORY_HOME}\n  Press Ctrl+C to stop (Claude Code sessions are kept and can be resumed).\n`);
});

let closing = false;
async function shutdown() {
  if (closing) return process.exit(1);
  closing = true;
  console.log('\n[factory] Stopping Claude Code processes…');
  // Claude Code gets up to ~6s to exit gracefully (see StreamJsonAdapter.stop); never hang beyond that.
  setTimeout(() => {
    console.error('[factory] Shutdown timed out; exiting.');
    process.exit(1);
  }, 10_000).unref();
  await factory.close().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
