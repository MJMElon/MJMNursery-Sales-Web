-- ORDER ISSUE: REMARK FIRST, THEN NELOS, THEN THE DECISION
--
-- The office asked for the Order Issue Solving part in this order:
--   1. Remark, internal, never shown to the customer
--   2. a NELOS case may then be opened
--   3. Decision: Approved (with the seedlings to replace) or Rejected
--      (the whole case, with a Reason the customer reads)
--
-- What this file changes:
--   * three columns on salesweb_messages hold the internal remark,
--     who wrote it and when
--   * salesweb_save_issue_remark saves it (staff only, until decided)
--   * salesweb_open_nelos_case asks for the remark instead of the decision
--   * salesweb_decide_order_issue asks for the remark before a decision
--
-- The customer still reads only the decision, the quantity approved and
-- the reject reason (salesweb_my_messages is not touched). A case decided
-- before this file keeps working: the remark is asked only of a case not
-- yet decided.
--
-- Safe to run twice. A good result is one row reading
--   remark columns 3 of 3 . remark function yes . nelos asks remark yes . decide asks remark yes

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_remark TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_remark_by TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_remark_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.salesweb_save_issue_remark(p_id uuid, p_remark text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  v_who  TEXT;
  v_rem  TEXT := NULLIF(btrim(COALESCE(p_remark, '')), '');
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject <> 'Order Issue' THEN RAISE EXCEPTION 'Only an Order Issue has a remark'; END IF;
  IF m.issue_decision IS NOT NULL THEN RAISE EXCEPTION 'The case is already decided'; END IF;
  IF v_rem IS NULL THEN RAISE EXCEPTION 'Write the remark'; END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();
  UPDATE public.salesweb_messages
     SET issue_remark = v_rem, issue_remark_by = v_who, issue_remark_at = NOW(),
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;
  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'note', 'Order issue remark: ' || v_rem, auth.uid(), v_who);
END $function$;

GRANT EXECUTE ON FUNCTION public.salesweb_save_issue_remark(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.salesweb_open_nelos_case(p_id uuid, p_title text, p_description text, p_category text, p_priority text, p_module text, p_assignees uuid[], p_due date, p_photo_urls text[])
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m        public.salesweb_messages%ROWTYPE;
  v_who    TEXT;
  v_case   BIGINT;
  v_no     TEXT;
  v_names  TEXT;
  v_ids    UUID[] := p_assignees;
  v_urls   TEXT[] := COALESCE(p_photo_urls, ARRAY[]::TEXT[]);
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject = 'Order Issue' AND m.issue_decision IS NULL AND NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write the remark first, then open the NELOS case.';
  END IF;
  IF btrim(COALESCE(p_title, '')) = '' THEN RAISE EXCEPTION 'Please give the NELOS case a title.'; END IF;
  IF COALESCE(array_length(v_ids, 1), 0) = 0 THEN v_ids := NULL; END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();

  INSERT INTO public.nelos_cases
    (title, description, category, priority, status, source_module, source_ref,
     assigned_module, assignee_ids, due_date,
     raised_by, raised_by_id, photo_url, photo_urls)
  VALUES
    (btrim(p_title), NULLIF(btrim(COALESCE(p_description, '')), ''), NULLIF(btrim(COALESCE(p_category, '')), ''),
     CASE WHEN p_priority IN ('low', 'normal', 'high', 'urgent') THEN p_priority ELSE 'normal' END,
     'open', 'salesweb', m.ref,
     NULLIF(btrim(COALESCE(p_module, '')), ''), v_ids, p_due,
     v_who, auth.uid(),
     CASE WHEN array_length(v_urls, 1) > 0 THEN v_urls[1] END,
     CASE WHEN array_length(v_urls, 1) > 0 THEN to_jsonb(v_urls) END)
  RETURNING nelos_cases.id, nelos_cases.case_no, nelos_cases.assignee_name INTO v_case, v_no, v_names;

  UPDATE public.salesweb_messages
     SET nelos_case_id = COALESCE(nelos_case_id, v_case),
         nelos_case_no = COALESCE(nelos_case_no, v_no),
         nelos_solved_at = NULL, nelos_solved_by = NULL,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'nelos', 'NELOS case ' || COALESCE(v_no, v_case::TEXT) || ' opened'
                         || COALESCE(' for ' || v_names, '')
                         || CASE WHEN array_length(v_urls, 1) > 0 THEN ' with ' || array_length(v_urls, 1) || ' photo(s)' ELSE '' END,
          auth.uid(), v_who);
  RETURN COALESCE(v_no, v_case::TEXT);
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_decide_order_issue(p_id uuid, p_decision text, p_qty integer, p_note text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m       public.salesweb_messages%ROWTYPE;
  a       public.shared_al_orders%ROWTYPE;
  o       RECORD;
  v_who   TEXT;
  v_ex    TEXT;
  v_base  TEXT;
  v_cust  TEXT;
  v_prod  TEXT;
  v_i     INT := 1;
  v_note  TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject <> 'Order Issue' THEN RAISE EXCEPTION 'Only an Order Issue can be approved or rejected'; END IF;
  IF m.issue_decision = 'approved' THEN
    RAISE EXCEPTION 'Already approved, with replacement AL %', m.ex_al_number;
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Approve or reject'; END IF;
  IF m.issue_decision IS NULL AND NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write the remark first, then decide.';
  END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();

  IF p_decision = 'rejected' THEN
    IF v_note IS NULL THEN RAISE EXCEPTION 'Write why it is rejected'; END IF;
    UPDATE public.salesweb_messages
       SET issue_decision = 'rejected', issue_decided_at = NOW(), issue_decided_by = v_who
     WHERE salesweb_messages.id = p_id;
    INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
    VALUES (p_id, 'note', 'Order issue REJECTED. ' || v_note, auth.uid(), v_who);
    RETURN NULL;
  END IF;

  IF p_qty IS NULL OR p_qty < 1 THEN RAISE EXCEPTION 'Key how many seedlings to replace'; END IF;

  SELECT * INTO a FROM public.salesweb_order_als(m.order_number) ORDER BY created_at DESC LIMIT 1;

  v_base := upper(replace(btrim(COALESCE(NULLIF(btrim(a.al_number), ''), NULLIF(btrim(m.order_number), ''), '')), ' ', ''));
  IF v_base = '' OR upper(left(v_base, 3)) IN ('EA-', 'EX-') THEN
    v_base := replace(substr(m.ref, 5), '-', '');
  END IF;
  v_ex := 'EA-' || v_base;
  PERFORM pg_advisory_xact_lock(hashtext('salesweb_ea_al:' || v_ex));
  WHILE EXISTS (SELECT 1 FROM public.shared_al_orders x WHERE upper(x.al_number) = upper(v_ex)) LOOP
    v_i := v_i + 1;
    IF v_i > 26 THEN RAISE EXCEPTION 'Too many exchanges on AL %', v_base; END IF;
    v_ex := 'EA-' || v_base || chr(64 + v_i);
  END LOOP;

  SELECT o2.customer_name, o2.billing_name INTO o
    FROM public.salesweb_customer_orders o2 WHERE upper(o2.order_number) = upper(m.order_number) LIMIT 1;
  v_cust := COALESCE(NULLIF(a.customer_name, ''), NULLIF(o.billing_name, ''), NULLIF(o.customer_name, ''), m.name);
  v_prod := COALESCE(NULLIF(a.product_name, ''), 'Oil Palm Seedling') || ' (replacement)';

  INSERT INTO public.shared_al_orders
    (al_number, order_number, order_date, customer_name, product_name, price_per_unit,
     quantity_ordered, balance_quantity, status, remark, order_type, collecting_location)
  VALUES
    (v_ex, v_ex, NOW(), v_cust, v_prod, 0, p_qty, p_qty, 'Verified',
     'Replacement for order ' || COALESCE(m.order_number, '-') || ', DO ' || COALESCE(m.do_number, '-')
       || ', case ' || m.ref || COALESCE('. ' || v_note, ''),
     'standard', a.collecting_location);

  UPDATE public.salesweb_messages
     SET issue_decision = 'approved', issue_decided_at = NOW(), issue_decided_by = v_who,
         issue_qty = p_qty, ex_al_number = v_ex,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'note', 'Order issue APPROVED: replace ' || p_qty || ' seedlings. Replacement AL ' || v_ex
                        || ' created for ' || v_cust || '. The case solves itself once all ' || p_qty
                        || ' are collected on a DO.' || COALESCE(' Remark: ' || v_note, ''),
          auth.uid(), v_who);
  RETURN v_ex;
END $function$;

NOTIFY pgrst, 'reload schema';

SELECT 'remark columns ' ||
       (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'salesweb_messages'
           AND column_name IN ('issue_remark', 'issue_remark_by', 'issue_remark_at')) || ' of 3 . remark function ' ||
       CASE WHEN to_regprocedure('public.salesweb_save_issue_remark(uuid,text)') IS NOT NULL THEN 'yes' ELSE 'NO' END || ' . nelos asks remark ' ||
       CASE WHEN position('Write the remark first' IN pg_get_functiondef('public.salesweb_open_nelos_case(uuid,text,text,text,text,text,uuid[],date,text[])'::regprocedure)) > 0 THEN 'yes' ELSE 'NO' END || ' . decide asks remark ' ||
       CASE WHEN position('Write the remark first' IN pg_get_functiondef('public.salesweb_decide_order_issue(uuid,text,integer,text)'::regprocedure)) > 0 THEN 'yes' ELSE 'NO' END
       AS result;
