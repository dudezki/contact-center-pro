-- Approvers hear about every waiting request in the header bell, including requests opened outside the app.
-- server/approvals.ts notifies the active step's approvers when a request is made in the app (`approval_requested`),
-- but dashboard.open_hr_request (049: the seed, demo copies and the HR backfill) only opened the request, so those
-- approvers saw it in the Approvals inbox and never in the bell. This adds the same notice from SQL, makes
-- open_hr_request send it, and backfills one for every request still waiting. Re-run safe: a notice is added only when
-- that approver has none for that request yet.
BEGIN;

-- Adds an `approval_requested` notice for each approver of the request's active step who has none for it yet. Title,
-- body and link read like notifyStep in server/approvals.ts. Owner-only: no runtime role may call it. Returns how many
-- notices it added.
CREATE OR REPLACE FUNCTION dashboard.notify_approval_request(p_tenant uuid, p_request uuid) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
  req record;
  noun text;
  v_link text := '/workspaces/' || p_tenant || '/approvals/' || p_request;
  added integer;
BEGIN
  SELECT r.entity, r.action, r.record_label, r.step_count, s.position, coalesce(p.full_name, 'Someone') AS requester INTO req
    FROM dashboard.approval_requests r
    JOIN dashboard.approval_request_steps s ON s.tenant_id = r.tenant_id AND s.request_id = r.id AND s.status = 'active'
    LEFT JOIN dashboard.users u ON u.id = r.requested_by LEFT JOIN dashboard.persons p ON p.id = u.person_id
    WHERE r.tenant_id = p_tenant AND r.id = p_request AND r.status = 'pending';
  IF NOT FOUND THEN RETURN 0; END IF;
  -- The kinds' labels as server/attendance.ts and the other modules register them; anything else by its entity name.
  noun := lower(CASE req.entity WHEN 'hr.dtr_correction' THEN 'Time record correction' WHEN 'hr.overtime' THEN 'Overtime'
    WHEN 'hr.leave' THEN 'Leave' ELSE replace(split_part(req.entity, '.', 2), '_', ' ') END);
  INSERT INTO dashboard.notifications (tenant_id, user_id, kind, title, body, link)
    SELECT p_tenant, a.user_id, 'approval_requested',
      left(req.requester || ' asked to ' || CASE req.action WHEN 'create' THEN 'add' WHEN 'update' THEN 'change' ELSE 'delete' END
        || CASE WHEN noun ~ '^[aeiou]' THEN ' an ' ELSE ' a ' END || noun, 120),
      left(CASE WHEN req.record_label <> '' THEN req.record_label || '. ' ELSE '' END
        || CASE WHEN req.step_count > 1 THEN 'Step ' || req.position || ' of ' || req.step_count || '. ' ELSE '' END
        || 'Waiting for your approval.', 300),
      v_link
    FROM dashboard.approval_request_approvers a
    JOIN dashboard.memberships m ON m.tenant_id = a.tenant_id AND m.user_id = a.user_id AND m.active
    WHERE a.tenant_id = p_tenant AND a.request_id = p_request AND a.position = req.position
      AND NOT EXISTS (SELECT FROM dashboard.notifications n WHERE n.tenant_id = p_tenant AND n.user_id = a.user_id
                        AND n.kind = 'approval_requested' AND n.link = v_link);
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END $$;
REVOKE ALL ON FUNCTION dashboard.notify_approval_request(uuid, uuid) FROM PUBLIC;

-- Same as 049 apart from the notice at the end.
CREATE OR REPLACE FUNCTION dashboard.open_hr_request(p_tenant uuid, p_entity text, p_lock text, p_record uuid, p_label text,
  p_by uuid, p_subject uuid, p_body jsonb, p_proposed jsonb) RETURNS uuid
LANGUAGE plpgsql SET search_path = pg_catalog, dashboard AS $$
DECLARE
  approvers uuid[];
  request uuid;
BEGIN
  IF EXISTS (SELECT FROM dashboard.approval_requests WHERE tenant_id = p_tenant AND record_kind = p_lock AND record_id = p_record
             AND status = 'pending') THEN
    RETURN NULL;
  END IF;
  SELECT array_agg(m.user_id ORDER BY m.user_id) INTO approvers FROM dashboard.memberships m
    WHERE m.tenant_id = p_tenant AND m.active AND m.user_id <> p_by AND m.user_id <> p_subject
      AND (m.role IN ('admin', 'hr') OR (m.role IN ('manager', 'supervisor') AND m.user_id = (
        SELECT s.reports_to FROM dashboard.memberships s WHERE s.tenant_id = p_tenant AND s.user_id = p_subject)));
  IF approvers IS NULL THEN
    SELECT array_agg(m.user_id ORDER BY m.user_id) INTO approvers FROM dashboard.memberships m
      WHERE m.tenant_id = p_tenant AND m.active AND m.role = 'admin' AND m.user_id <> p_by;
  END IF;
  IF approvers IS NULL THEN RETURN NULL; END IF;
  INSERT INTO dashboard.approval_requests (tenant_id, entity, action, record_kind, record_id, record_label, fields, payload, snapshot,
      step_count, requested_by, correlation_id)
    VALUES (p_tenant, p_entity, 'create', p_lock, p_record, left(p_label, 160), '{}',
      jsonb_build_object('version', 1, 'kind', true, 'subject', p_subject, 'body', p_body, 'proposed', p_proposed), '{}', 1, p_by,
      gen_random_uuid())
    RETURNING id INTO request;
  INSERT INTO dashboard.approval_request_steps (tenant_id, request_id, position, name, mode, status, flow_id)
    VALUES (p_tenant, request, 1, 'Approval', 'any', 'active', NULL);
  INSERT INTO dashboard.approval_request_approvers (tenant_id, request_id, position, user_id)
    SELECT p_tenant, request, 1, unnest(approvers);
  PERFORM dashboard.notify_approval_request(p_tenant, request);
  RETURN request;
END $$;
REVOKE ALL ON FUNCTION dashboard.open_hr_request(uuid, text, text, uuid, text, uuid, uuid, jsonb, jsonb) FROM PUBLIC;

-- Backfill: every request still waiting, in every workspace.
DO $$
DECLARE item record;
BEGIN
  FOR item IN SELECT tenant_id, id FROM dashboard.approval_requests WHERE status = 'pending' LOOP
    PERFORM dashboard.notify_approval_request(item.tenant_id, item.id);
  END LOOP;
END $$;

COMMIT;
