# Codex kickoff prompt

Paste the following into a Codex chat opened on the contact-center-pro project when implementation is authorized.

> Implement the Contact Center Demo Dashboard described in this project's docs. Start with docs/README.md and read the linked specification and acceptance documents. The intended directory is /Volumes/MACBAK/Projects/contact-center-pro. Verify the current workspace and its git state before editing. Treat /Users/dudezkie/Projects/contact-center-demo as a separate CONNECT. reference for Vue and LiveKit patterns and preserve its files.
>
> Resolve milestone 0 first. Confirm the actual stack and constraints, record material decisions, and distinguish approved requirements from proposed demo defaults. For a greenfield project use Vue 3, Vite, TypeScript and Tailwind, a Node.js TypeScript API and PostgreSQL unless project evidence or user direction calls for a different stack. Use synthetic data. Keep live voice optional and keep any public demo integration outside tenant authorization.
>
> Implement in milestone order, starting with one identity, platform provisioning permissions, per-tenant roles, server-side plan entitlements and end-to-end tenant isolation. Use Atlas Support and Beacon CX to demonstrate role and subscription changes when switching. Include accounts for tenant-only, shared-operator and provisioner-only use. Verify every security-sensitive entry point and include negative tests for the cases listed in the acceptance matrix.
>
> Keep changes scoped to this project. Record setup, migrations, seed/reset, checks and known limitations. Obtain approval where required before installing software, downloading models, accessing sensitive credentials or deploying. At each milestone report what was verified and what remains. Request an independent review of the authorization and isolation design before calling the demo ready.
