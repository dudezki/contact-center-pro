// Local entry point: one long-running process with timers for the export worker and the demo simulator.
import { createServer } from 'node:http';
import { handle, host, origin, port } from './app.ts';
import { pool, verifyRuntime } from './db.ts';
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
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => {
  clearInterval(worker);
  clearInterval(simulator);
  server.close(() => void pool.end());
});
