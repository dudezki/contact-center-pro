\set ON_ERROR_STOP on
-- The organisation chart (migration 052): every table is visible only under its workspace, cannot point at another
-- workspace's rows, refuses rows written into another workspace and is closed to the control role. The chart's own
-- guards refuse a loop, a unit not deeper than its parent and a reporting-line loop; demo copies include the chart.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000052', 'org-a', 'Org A'),
    ('80000000-0000-0000-0000-000000000052', 'org-b', 'Org B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES
    ('c0000000-0000-0000-0000-000000000052', 'iso', 'org-admin'),
    ('c1000000-0000-0000-0000-000000000052', 'iso', 'org-lead');
INSERT INTO dashboard.memberships (tenant_id, user_id, role, active) VALUES
    ('70000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', 'admin', true),
    ('80000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', 'admin', true),
    ('80000000-0000-0000-0000-000000000052', 'c1000000-0000-0000-0000-000000000052', 'manager', true);
-- Both workspaces get the default chart; a second call changes nothing.
DO $$
BEGIN
    IF NOT dashboard.org_ensure('70000000-0000-0000-0000-000000000052') OR NOT dashboard.org_ensure('80000000-0000-0000-0000-000000000052') THEN
        RAISE EXCEPTION 'The default chart was not created';
    END IF;
    IF dashboard.org_ensure('80000000-0000-0000-0000-000000000052') THEN RAISE EXCEPTION 'A second default chart was created'; END IF;
    IF (SELECT count(*) FROM dashboard.org_units WHERE tenant_id = '80000000-0000-0000-0000-000000000052') <> 3 THEN
        RAISE EXCEPTION 'The default chart is not CEO, Main office and General';
    END IF;
END
$$;
-- Workspace B's own rows: a team under General, headed by its lead, who sits in it from a date.
INSERT INTO dashboard.org_units (tenant_id, id, slug, name, level_id, parent_id)
    SELECT u.tenant_id, 'a1000000-0000-0000-0000-000000000052', 'team-b', 'Team B', u.level_id, u.id
    FROM dashboard.org_units u WHERE u.tenant_id = '80000000-0000-0000-0000-000000000052' AND u.default_home;
INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on) VALUES
    ('80000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', 'c1000000-0000-0000-0000-000000000052', '2026-12-01');
INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on) VALUES
    ('80000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', '2026-12-01');

-- The chart's guards.
DO $$
DECLARE root uuid := (SELECT id FROM dashboard.org_units WHERE tenant_id = '80000000-0000-0000-0000-000000000052' AND parent_id IS NULL);
BEGIN
    -- The root cannot move under its own descendant.
    BEGIN
        UPDATE dashboard.org_units SET parent_id = 'a1000000-0000-0000-0000-000000000052' WHERE tenant_id = '80000000-0000-0000-0000-000000000052' AND id = root;
        RAISE EXCEPTION 'A loop in the unit tree was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    -- A site (level 1) cannot sit under a team (level 3, deeper).
    BEGIN
        INSERT INTO dashboard.org_units (tenant_id, slug, name, level_id, parent_id)
            SELECT '80000000-0000-0000-0000-000000000052', 'bad-site', 'Bad site', l.id, 'a1000000-0000-0000-0000-000000000052'
            FROM dashboard.org_levels l WHERE l.tenant_id = '80000000-0000-0000-0000-000000000052' AND l.position = 1;
        RAISE EXCEPTION 'A unit above its parent''s level was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    -- A second top unit is refused.
    BEGIN
        INSERT INTO dashboard.org_units (tenant_id, slug, name, level_id)
            SELECT '80000000-0000-0000-0000-000000000052', 'ceo-two', 'CEO two', l.id
            FROM dashboard.org_levels l WHERE l.tenant_id = '80000000-0000-0000-0000-000000000052' AND l.position = 0;
        RAISE EXCEPTION 'A second root unit was accepted';
    EXCEPTION WHEN unique_violation THEN NULL;
    END;
    -- The admin sits in Team B, whose head is the lead; the lead's own head is the CEO (the admin).
    IF (SELECT head FROM dashboard.org_heads('80000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', '2026-12-10', 1))
       <> 'c1000000-0000-0000-0000-000000000052' THEN
        RAISE EXCEPTION 'org_heads did not find the nearest head';
    END IF;
    -- Before the date the lead took Team B, the post was never filled: the admin's walk skips it and reaches no one.
    IF EXISTS (SELECT FROM dashboard.org_heads('80000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', '2026-11-30', 5)
               WHERE head <> 'c0000000-0000-0000-0000-000000000052' AND head <> 'c1000000-0000-0000-0000-000000000052') THEN
        RAISE EXCEPTION 'org_heads read past the chart as it was';
    END IF;
    -- A loop on the chart: the lead heads the top unit and the admin heads Team B, where both sit. The admin's head
    -- is then the lead (the admin skips themselves in Team B) and the lead's is the admin. Refused, confirmed or not.
    UPDATE dashboard.org_unit_heads SET user_id = 'c1000000-0000-0000-0000-000000000052'
        WHERE tenant_id = '80000000-0000-0000-0000-000000000052' AND unit_id = root;
    INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on) VALUES
        ('80000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', current_date - 1);
    INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on) VALUES
        ('80000000-0000-0000-0000-000000000052', 'c1000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', current_date - 1);
    BEGIN
        PERFORM dashboard.org_sync_reports_to('80000000-0000-0000-0000-000000000052');
        RAISE EXCEPTION 'Two heads reporting to each other were accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
END
$$;
-- A reporting-line loop is refused at commit time of the statement block (deferred trigger), checked here directly.
DO $$
BEGIN
    UPDATE dashboard.memberships SET reports_to = 'c1000000-0000-0000-0000-000000000052'
        WHERE tenant_id = '80000000-0000-0000-0000-000000000052' AND user_id = 'c0000000-0000-0000-0000-000000000052';
    UPDATE dashboard.memberships SET reports_to = 'c0000000-0000-0000-0000-000000000052'
        WHERE tenant_id = '80000000-0000-0000-0000-000000000052' AND user_id = 'c1000000-0000-0000-0000-000000000052';
    SET CONSTRAINTS dashboard.memberships_reports_to_loop IMMEDIATE;
    RAISE EXCEPTION 'A reporting-line loop was accepted';
EXCEPTION WHEN check_violation THEN NULL;
END
$$;
SET CONSTRAINTS ALL DEFERRED;

-- Rows in workspace A cannot point at workspace B's units or levels.
DO $$
DECLARE statement text;
BEGIN
    FOREACH statement IN ARRAY ARRAY[
        $s$INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on) VALUES
            ('70000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', '2026-12-01')$s$,
        $s$INSERT INTO dashboard.org_placements (tenant_id, user_id, unit_id, starts_on) VALUES
            ('70000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', '2026-12-01')$s$,
        $s$INSERT INTO dashboard.org_unit_events (tenant_id, unit_id, summary) VALUES
            ('70000000-0000-0000-0000-000000000052', 'a1000000-0000-0000-0000-000000000052', 'x')$s$,
        $s$INSERT INTO dashboard.org_units (tenant_id, slug, name, level_id, parent_id)
            SELECT '70000000-0000-0000-0000-000000000052', 'cross', 'Cross', l.id, 'a1000000-0000-0000-0000-000000000052'
            FROM dashboard.org_levels l WHERE l.tenant_id = '70000000-0000-0000-0000-000000000052' AND l.position = 3$s$,
        $s$INSERT INTO dashboard.org_unit_heads (tenant_id, unit_id, user_id, starts_on)
            SELECT '70000000-0000-0000-0000-000000000052', u.id, 'c1000000-0000-0000-0000-000000000052', '2026-12-01'
            FROM dashboard.org_units u WHERE u.tenant_id = '70000000-0000-0000-0000-000000000052' AND u.default_home$s$
    ] LOOP
        BEGIN
            EXECUTE statement;
            RAISE EXCEPTION 'A row pointing into another workspace was accepted: %', statement;
        EXCEPTION WHEN foreign_key_violation THEN NULL;
        END;
    END LOOP;
END
$$;

SET LOCAL ROLE dashboard_tenant;
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000052', true);
DO $$
DECLARE target text; seen int;
BEGIN
    FOREACH target IN ARRAY ARRAY['org_settings', 'org_levels', 'org_units', 'org_unit_heads', 'org_placements', 'org_unit_events'] LOOP
        EXECUTE format('SELECT count(*) FROM dashboard.%I WHERE tenant_id = %L', target, '80000000-0000-0000-0000-000000000052') INTO seen;
        IF seen <> 0 THEN RAISE EXCEPTION 'Workspace A sees another workspace''s %', target; END IF;
    END LOOP;
    -- Nor through the chart functions, which run as the caller.
    IF EXISTS (SELECT FROM dashboard.org_heads('80000000-0000-0000-0000-000000000052', 'c0000000-0000-0000-0000-000000000052', '2026-12-10', 5)) THEN
        RAISE EXCEPTION 'Workspace A reads another workspace''s chart through org_heads';
    END IF;
    UPDATE dashboard.org_units SET name = 'Taken' WHERE id = 'a1000000-0000-0000-0000-000000000052';
    DELETE FROM dashboard.org_unit_heads WHERE tenant_id = '80000000-0000-0000-0000-000000000052';
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.org_settings (tenant_id) VALUES ('80000000-0000-0000-0000-000000000052');
    RAISE EXCEPTION 'Workspace A wrote org settings into another workspace';
EXCEPTION WHEN insufficient_privilege OR unique_violation THEN
    NULL;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT name FROM dashboard.org_units WHERE id = 'a1000000-0000-0000-0000-000000000052') <> 'Team B' THEN
        RAISE EXCEPTION 'Workspace A renamed another workspace''s unit';
    END IF;
    IF NOT EXISTS (SELECT FROM dashboard.org_unit_heads WHERE tenant_id = '80000000-0000-0000-0000-000000000052') THEN
        RAISE EXCEPTION 'Workspace A removed another workspace''s heads';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['org_settings', 'org_levels', 'org_units', 'org_unit_heads', 'org_placements', 'org_unit_events'] LOOP
        BEGIN
            EXECUTE format('SELECT 1 FROM dashboard.%I LIMIT 1', target);
            RAISE EXCEPTION 'The control role can read dashboard.%', target;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
END
$$;
RESET ROLE;

-- Demo copies carry the chart, after the memberships its heads and placements point at.
DO $$
DECLARE body text := (SELECT prosrc FROM pg_proc WHERE oid = 'dashboard.create_demo_tenant(uuid, text, text)'::regprocedure);
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['org_settings', 'org_levels', 'org_units', 'org_unit_heads', 'org_placements', 'org_unit_events'] LOOP
        IF position(quote_literal(target) IN body) = 0 THEN RAISE EXCEPTION 'Demo copies leave out %', target; END IF;
    END LOOP;
    IF position('''memberships''' IN body) > position('''org_unit_heads''' IN body)
       OR position('''org_levels''' IN body) > position('''org_units''' IN body)
       OR position('''org_units''' IN body) > position('''org_placements''' IN body) THEN
        RAISE EXCEPTION 'Demo copies add chart rows before the rows they point at';
    END IF;
END
$$;
ROLLBACK;
