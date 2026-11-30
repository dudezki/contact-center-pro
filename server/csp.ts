// Content-Security-Policy additions shared by the local server (server/app.ts) and the Vercel build
// (scripts/build-vercel.ts).
//
// The Quality drawer's waveform (wavesurfer.js, web/QualityReview.vue) renders inside a shadow root with one fixed
// <style> block. `style-src 'self'` blocks inline styles, so that one block is allowed by its hash rather than
// with 'unsafe-inline'. The hash belongs to the pinned wavesurfer.js version in package.json; tests/csp.test.ts
// recomputes it from node_modules and fails when an upgrade changes the block, so update both together.
export const WAVESURFER_VERSION = '8.1.1';
export const waveformStyleHash = "'sha256-x/KmdM/SGREoWmRNaCGscEMcg0v66RABBc4c26fxqKA='";
export const styleSrc = `'self' ${waveformStyleHash}`;

// Vapi's Web SDK uses Daily's call machine and blob workers for audio transport.
export const vapiScriptSrc = 'https://c.daily.co';
export const vapiConnectSrc = 'https://*.daily.co wss://*.daily.co';
