// Local entry point: one long-running process with timers for the export worker and the demo simulator.
import { createServer } from 'node:http';
import { handle, host, origin, port } from './app.ts';
import { pool, verifyRuntime } from './db.ts';
import { demoSite, endExpiredDemos } from './demo.ts';
import { simulateCalls } from './simulator.ts';
import { processExports } from './workspace.ts';

await verifyRuntime();
const server = createServer(handle);
server.listen(port, host, () => console.log(`Dashboard listening at ${origin}`));
let working = false;
const worker = setInterval(async () => {
  if (working) return;
  working = true;
  try { await processExports(); }
  catch (error) { console.error('export_worker_failed', (error as { code?: string }).code ?? 'internal'); }
  finally { working = false; }
}, 1000);
// Demo only: keeps synthetic call activity moving for tenants with the Call dashboard.
let simulating = false;
const simulator = process.env.DEMO_SIMULATION === '1' ? setInterval(async () => {
  if (simulating) return;
  simulating = true;
  try { await simulateCalls(); }
  catch (error) { console.error('call_simulator_failed', (error as { code?: string }).code ?? 'internal'); }
  finally { simulating = false; }
}, 4000) : undefined;
// Public demo site only: removes requested demos whose two hours are up (server/demo.ts).
const demos = demoSite() ? setInterval(() => void endExpiredDemos()
  .catch((error) => console.error('demo_cleanup_failed', (error as { code?: string }).code ?? 'internal')), 60_000) : undefined;
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  clearInterval(worker);
  clearInterval(simulator);
  clearInterval(demos);
  server.close(() => void pool.end());
});
