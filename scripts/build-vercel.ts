// Writes a Vercel Build Output API (v3) bundle to .vercel/output after `vite build`:
// the SPA as static files, and the API as one Node.js function bundled with its dependencies.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'vite';
import { styleSrc, vapiConnectSrc, vapiScriptSrc } from '../server/csp.ts';

const output = '.vercel/output';
const fn = `${output}/functions/api.func`;
await rm(output, { recursive: true, force: true });
await cp('dist', `${output}/static`, { recursive: true });

await build({
  configFile: false,
  logLevel: 'warn',
  ssr: { noExternal: true, target: 'node' },
  build: {
    ssr: 'server/vercel.ts',
    outDir: fn,
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      // pg loads its optional native binding only when asked to; the pure JS client is used.
      external: ['pg-native'],
      output: { format: 'es', entryFileNames: 'index.mjs', codeSplitting: false },
    },
  },
});

// Use the same Node.js major the build runs on, which is the version selected for the project.
const runtime = `nodejs${process.versions.node.split('.')[0]}.x`;
await writeFile(`${fn}/.vc-config.json`, JSON.stringify({
  runtime, handler: 'index.mjs', maxDuration: 300, launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true,
  // A Vercel deployment is a hosted demo with synthetic accounts unless the project sets these to 0.
  environment: {
    DEMO_AUTH: process.env.DEMO_AUTH ?? '1',
    DEMO_AUTH_PUBLIC: process.env.DEMO_AUTH_PUBLIC ?? '1',
    DEMO_SIMULATION: process.env.DEMO_SIMULATION ?? '1',
  },
}, null, 2));
await writeFile(`${fn}/package.json`, JSON.stringify({ type: 'module' }));

// The browser test call (web/TestCall.vue) connects to LiveKit Cloud, or to a self-hosted LiveKit server listed in
// LIVEKIT_CSP_ORIGINS (space-separated https:// or wss:// origins), the same list server/app.ts allows.
const liveKit = ['wss://*.livekit.cloud', 'https://*.livekit.cloud',
  ...(process.env.LIVEKIT_CSP_ORIGINS ?? '').split(/\s+/).filter((item) => /^(?:https|wss):\/\/[\w.*-]+(?::\d+)?$/.test(item))].join(' ');
const security = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'self'; script-src 'self' ${vapiScriptSrc}; worker-src 'self' blob:; style-src ${styleSrc}; media-src 'self' blob:; connect-src 'self' https://*.ably.net wss://*.ably.net https://*.ably-realtime.com wss://*.ably-realtime.com ${liveKit} ${vapiConnectSrc}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
  'Strict-Transport-Security': 'max-age=63072000',
};
const spa = '^/(?:login|signup|verify|forgot-password|reset-password|platform(?:/(?:workspaces|subscriptions|grants|models|usage))?|workspaces/[0-9a-fA-F-]{36}(?:/[a-z]+(?:-[a-z]+)*(?:/[a-zA-Z0-9-]{1,100})?)?)?$';
await mkdir(output, { recursive: true });
await writeFile(`${output}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/(.*)', headers: security, continue: true },
    { src: '^/assets/(.*)$', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '^/api/(.*)$', dest: '/api?__path=$1' },
    { handle: 'filesystem' },
    { src: spa, headers: { 'Cache-Control': 'no-store' }, dest: '/index.html' },
  ],
}, null, 2));
console.log(`Vercel output written to ${output} (${runtime})`);
