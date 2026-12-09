\set ON_ERROR_STOP on
-- Attendance and pay periods (migrations 048/049), schedule templates (051): every new table is visible only under its workspace, cannot point at
-- another workspace's rows, refuses rows written into another workspace, and is closed to the control role. Demo
-- copies (create_demo_tenant) include them.
BEGIN;
INSERT INTO dashboard.tenants (id, slug, display_name) VALUES
    ('70000000-0000-0000-0000-000000000048', 'time-a', 'Time A'),
    ('80000000-0000-0000-0000-000000000048', 'time-b', 'Time B');
INSERT INTO dashboard.users (id, issuer, subject) VALUES ('c0000000-0000-0000-0000-000000000048', 'iso', 'time-agent');
INSERT INTO dashboard.memberships (tenant_id, user_id, role, active) VALUES
    ('70000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'agent', true),
    ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'agent', true);
-- Workspace B's rows, one per table.
INSERT INTO dashboard.hr_settings (tenant_id) VALUES ('80000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_shift_templates (tenant_id, id, name, starts, ends) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a1000000-0000-0000-0000-000000000048', 'Night', '22:00', '07:00');
INSERT INTO dashboard.hr_leave_requests (tenant_id, id, user_id, type, starts, ends, days, paid, requested_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a2000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048',
     'vacation', '2026-12-10', '2026-12-10', 1, true, 'c0000000-0000-0000-0000-000000000048');
-- An overnight shift (ends before it starts) is allowed now.
INSERT INTO dashboard.hr_shifts (tenant_id, id, user_id, day, starts, ends, kind, template_id, break_minutes) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a3000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048',
     '2026-12-08', '22:00', '07:00', 'shift', 'a1000000-0000-0000-0000-000000000048', 60);
INSERT INTO dashboard.hr_time_entries (tenant_id, id, user_id, kind, started_at, ended_at, work_date, shift_id, created_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a4000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'work',
     '2026-12-08 14:00Z', '2026-12-08 23:00Z', '2026-12-08', 'a3000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_dtr_corrections (tenant_id, user_id, work_date, entry_id, action, started_at, ended_at, reason, requested_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-08', 'a4000000-0000-0000-0000-000000000048', 'change',
     '2026-12-08 14:00Z', '2026-12-08 23:00Z', 'Forgot to clock in', 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_overtime_approvals (tenant_id, user_id, work_date, minutes, decided_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-08', 30, 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_pay_rates (tenant_id, user_id, effective_from, hourly_rate, set_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-01-01', 100, 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_pay_periods (tenant_id, id, starts, ends, pay_mode, currency, locked_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a5000000-0000-0000-0000-000000000048', '2026-11-16', '2026-11-30', 'hours', 'PHP', 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_timesheets (tenant_id, period_id, user_id, totals) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a5000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '{}');
INSERT INTO dashboard.hr_schedule_assignments (tenant_id, template_id, user_id, starts_on, created_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a1000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-01', 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_schedule_overrides (tenant_id, user_id, day, kind, created_by) VALUES
    ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-09', 'rest', 'c0000000-0000-0000-0000-000000000048');
INSERT INTO dashboard.hr_schedule_template_events (tenant_id, template_id, actor_id, summary) VALUES
    ('80000000-0000-0000-0000-000000000048', 'a1000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'Template created');

-- A template's code is built from its parts; an override must match its kind.
DO $$
BEGIN
    IF (SELECT code FROM dashboard.hr_shift_templates WHERE id = 'a1000000-0000-0000-0000-000000000048') <> '001-GEN220007001-00' THEN
        RAISE EXCEPTION 'Unexpected template code %', (SELECT code FROM dashboard.hr_shift_templates WHERE id = 'a1000000-0000-0000-0000-000000000048');
    END IF;
    BEGIN
        INSERT INTO dashboard.hr_schedule_overrides (tenant_id, user_id, day, kind, created_by) VALUES
            ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-10', 'custom', 'c0000000-0000-0000-0000-000000000048');
        RAISE EXCEPTION 'A custom-hours override without hours was accepted';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
END
$$;

-- One open work entry per person.
DO $$
BEGIN
    INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, work_date, created_by) VALUES
        ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'work', now(), '2026-12-09', 'c0000000-0000-0000-0000-000000000048'),
        ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'work', now(), '2026-12-09', 'c0000000-0000-0000-0000-000000000048');
    RAISE EXCEPTION 'Two open work entries for one person were accepted';
EXCEPTION WHEN unique_violation THEN
    NULL;
END
$$;

-- Rows in workspace A cannot point at workspace B's shift, template, entry or period.
DO $$
DECLARE statement text;
BEGIN
    FOREACH statement IN ARRAY ARRAY[
        $s$INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, ended_at, work_date, shift_id, created_by) VALUES
            ('70000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'work', '2026-12-08 14:00Z', '2026-12-08 15:00Z', '2026-12-08',
             'a3000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048')$s$,
        $s$INSERT INTO dashboard.hr_shifts (tenant_id, user_id, day, starts, ends, template_id) VALUES
            ('70000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-09', '09:00', '18:00', 'a1000000-0000-0000-0000-000000000048')$s$,
        $s$INSERT INTO dashboard.hr_dtr_corrections (tenant_id, user_id, work_date, entry_id, action, reason, requested_by) VALUES
            ('70000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-08', 'a4000000-0000-0000-0000-000000000048', 'remove', 'x',
             'c0000000-0000-0000-0000-000000000048')$s$,
        $s$INSERT INTO dashboard.hr_timesheets (tenant_id, period_id, user_id, totals) VALUES
            ('70000000-0000-0000-0000-000000000048', 'a5000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '{}')$s$,
        $s$INSERT INTO dashboard.hr_schedule_assignments (tenant_id, template_id, user_id, starts_on, created_by) VALUES
            ('70000000-0000-0000-0000-000000000048', 'a1000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-01', 'c0000000-0000-0000-0000-000000000048')$s$,
        $s$INSERT INTO dashboard.hr_schedule_overrides (tenant_id, user_id, day, kind, template_id, created_by) VALUES
            ('70000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-12-09', 'template', 'a1000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048')$s$,
        $s$INSERT INTO dashboard.hr_schedule_template_events (tenant_id, template_id, summary) VALUES
            ('70000000-0000-0000-0000-000000000048', 'a1000000-0000-0000-0000-000000000048', 'x')$s$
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
SELECT set_config('dashboard.tenant_id', '70000000-0000-0000-0000-000000000048', true);
DO $$
DECLARE target text; seen int;
BEGIN
    FOREACH target IN ARRAY ARRAY['hr_settings', 'hr_shift_templates', 'hr_leave_requests', 'hr_shifts', 'hr_time_entries', 'hr_dtr_corrections',
        'hr_overtime_approvals', 'hr_pay_rates', 'hr_pay_periods', 'hr_timesheets', 'hr_schedule_assignments', 'hr_schedule_overrides',
        'hr_schedule_template_events'] LOOP
        EXECUTE format('SELECT count(*) FROM dashboard.%I', target) INTO seen;
        IF seen <> 0 THEN RAISE EXCEPTION 'Workspace A sees another workspace''s %', target; END IF;
    END LOOP;
    -- Nor through the schedule function, which runs as the caller.
    IF EXISTS (SELECT FROM dashboard.hr_schedule('80000000-0000-0000-0000-000000000048', '2026-12-01', '2026-12-31', ARRAY['c0000000-0000-0000-0000-000000000048'::uuid])) THEN
        RAISE EXCEPTION 'Workspace A reads another workspace''s schedule through hr_schedule';
    END IF;
    -- Workspace A cannot change or remove B's rows: they are not there for it.
    UPDATE dashboard.hr_time_entries SET ended_at = now() WHERE id = 'a4000000-0000-0000-0000-000000000048';
    DELETE FROM dashboard.hr_pay_periods WHERE id = 'a5000000-0000-0000-0000-000000000048';
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.hr_time_entries (tenant_id, user_id, kind, started_at, ended_at, work_date, created_by) VALUES
        ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', 'work', '2026-12-07 14:00Z', '2026-12-07 15:00Z', '2026-12-07',
         'c0000000-0000-0000-0000-000000000048');
    RAISE EXCEPTION 'Workspace A wrote a time entry into another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
DO $$
BEGIN
    INSERT INTO dashboard.hr_pay_rates (tenant_id, user_id, effective_from, hourly_rate, set_by) VALUES
        ('80000000-0000-0000-0000-000000000048', 'c0000000-0000-0000-0000-000000000048', '2026-06-01', 1, 'c0000000-0000-0000-0000-000000000048');
    RAISE EXCEPTION 'Workspace A set a pay rate in another workspace';
EXCEPTION WHEN insufficient_privilege THEN
    NULL;
END
$$;
RESET ROLE;
DO $$
BEGIN
    IF (SELECT ended_at FROM dashboard.hr_time_entries WHERE id = 'a4000000-0000-0000-0000-000000000048') <> '2026-12-08 23:00Z' THEN
        RAISE EXCEPTION 'Workspace A changed another workspace''s time entry';
    END IF;
    IF NOT EXISTS (SELECT FROM dashboard.hr_pay_periods WHERE id = 'a5000000-0000-0000-0000-000000000048') THEN
        RAISE EXCEPTION 'Workspace A removed another workspace''s pay period';
    END IF;
END
$$;

SET LOCAL ROLE dashboard_control;
DO $$
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['hr_settings', 'hr_shift_templates', 'hr_leave_requests', 'hr_time_entries', 'hr_dtr_corrections',
        'hr_overtime_approvals', 'hr_pay_rates', 'hr_pay_periods', 'hr_timesheets', 'hr_schedule_assignments', 'hr_schedule_overrides',
        'hr_schedule_template_events'] LOOP
        BEGIN
            EXECUTE format('SELECT 1 FROM dashboard.%I LIMIT 1', target);
            RAISE EXCEPTION 'The control role can read dashboard.%', target;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
    END LOOP;
END
$$;
RESET ROLE;

-- Demo copies carry the attendance tables, and shift templates and leave requests come before the shifts that point at them.
DO $$
DECLARE body text := (SELECT prosrc FROM pg_proc WHERE oid = 'dashboard.create_demo_tenant(uuid, text, text)'::regprocedure);
DECLARE target text;
BEGIN
    FOREACH target IN ARRAY ARRAY['hr_settings', 'hr_shift_templates', 'hr_leave_requests', 'hr_time_entries', 'hr_dtr_corrections',
        'hr_overtime_approvals', 'hr_pay_rates', 'hr_pay_periods', 'hr_timesheets', 'hr_schedule_assignments', 'hr_schedule_overrides',
        'hr_schedule_template_events'] LOOP
        IF position(quote_literal(target) IN body) = 0 THEN RAISE EXCEPTION 'Demo copies leave out %', target; END IF;
    END LOOP;
    IF position('''hr_shift_templates''' IN body) > position('''hr_shifts''' IN body)
       OR position('''hr_leave_requests''' IN body) > position('''hr_shifts''' IN body) THEN
        RAISE EXCEPTION 'Demo copies add shifts before the templates or leave they point at';
    END IF;
END
$$;
ROLLBACK;
