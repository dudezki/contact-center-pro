-- Demo campaigns that keep running: when a flagged outbound campaign has worked its whole list, the DEMO_SIMULATION
-- simulator (server/simulator.ts) puts its contacts back in the dialing list instead of completing it, so the seeded
-- collections campaigns stay live (docs/10-campaign-setup.md, "Demo campaigns"). Only the demo seed sets the flag;
-- campaigns people create or duplicate never have it. Idempotent: preview builds migrate the production database.
ALTER TABLE dashboard.campaigns ADD COLUMN IF NOT EXISTS demo_loop boolean NOT NULL DEFAULT false;
