-- ORDER ISSUE: THE CUSTOMER SEES THE APPROVAL DETAILS AND THE SOLVED NOTE
--
-- Two things the customer portal (My Messages) did not show:
--   1. the details written with an APPROVED decision (only the seedling
--      count and the EA number were shown, and the form had no box for more)
--   2. the note the NELOS case was solved with (the resolution text)
--
-- This file:
--   - adds salesweb_messages.issue_note, the decision note the customer sees
--     (the reason on a rejection, the details on an approval)
--   - salesweb_decide_order_issue stores that note for both decisions
--   - salesweb_my_messages returns decision_note and solved_note. A case
--     decided before this keeps its note in the event log only, so the note
--     is read from there when the column is empty. The solved note is the
--     resolution of every NELOS case linked to the message (keyed numbers
--     and the old link alike) that is solved or closed, oldest first.
--
-- Safe to run twice. The check at the foot should read
-- "issue_note column 1 of 1, my_messages returns solved_note 1 of 1".

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_note TEXT;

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
       SET issue_decision = 'rejected', issue_decided_at = NOW(), issue_decided_by = v_who,
           issue_note = v_note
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
         issue_qty = p_qty, ex_al_number = v_ex, issue_note = v_note,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'note', 'Order issue APPROVED: replace ' || p_qty || ' seedlings. Replacement AL ' || v_ex
                        || ' created for ' || v_cust || '. The case solves itself once all ' || p_qty
                        || ' are collected on a DO.' || COALESCE(' Remark: ' || v_note, ''),
          auth.uid(), v_who);
  RETURN v_ex;
END $function$;

DROP FUNCTION IF EXISTS public.salesweb_my_messages();
CREATE FUNCTION public.salesweb_my_messages()
 RETURNS TABLE(ref text, subject text, kind text, message text, order_number text, has_photo boolean, status text, assigned_name text, assigned_phone text, created_at timestamp with time zone, resolved_at timestamp with time zone, issue_decision text, ex_al_number text, issue_qty integer, reject_reason text, booking_date date, booking_start text, booking_status text, collected_at timestamp with time zone, photo_paths text[], decision_note text, solved_note text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT m.ref::TEXT, m.subject::TEXT, m.kind::TEXT, m.message::TEXT, m.order_number::TEXT,
         (m.photo_path IS NOT NULL OR COALESCE(array_length(m.photo_paths, 1), 0) > 0)::BOOLEAN,
         m.status::TEXT, m.assigned_name::TEXT, m.assigned_phone::TEXT,
         m.created_at::TIMESTAMPTZ, m.resolved_at::TIMESTAMPTZ,
         m.issue_decision::TEXT, m.ex_al_number::TEXT, m.issue_qty::INTEGER,
         CASE WHEN m.issue_decision = 'rejected' THEN COALESCE(NULLIF(btrim(m.issue_note), ''), (
           SELECT substr(e.body, length('Order issue REJECTED. ') + 1)
             FROM public.salesweb_message_events e
            WHERE e.message_id = m.id AND left(e.body, length('Order issue REJECTED. ')) = 'Order issue REJECTED. '
            ORDER BY e.created_at DESC LIMIT 1)) END::TEXT,
         b.booking_date::DATE, b.start_time::TEXT, b.status::TEXT,
         m.collected_at::TIMESTAMPTZ,
         (CASE WHEN COALESCE(array_length(m.photo_paths, 1), 0) > 0 THEN m.photo_paths
               WHEN m.photo_path IS NOT NULL THEN ARRAY[m.photo_path] END)::TEXT[],
         COALESCE(NULLIF(btrim(m.issue_note), ''),
           CASE WHEN m.issue_decision = 'approved' THEN (
             SELECT NULLIF(btrim(substr(e.body, position(' Remark: ' IN e.body) + length(' Remark: '))), '')
               FROM public.salesweb_message_events e
              WHERE e.message_id = m.id
                AND left(e.body, length('Order issue APPROVED')) = 'Order issue APPROVED'
                AND position(' Remark: ' IN e.body) > 0
              ORDER BY e.created_at DESC LIMIT 1) END)::TEXT,
         (SELECT string_agg(btrim(c.resolution), chr(10) || chr(10) ORDER BY COALESCE(c.resolved_at, c.closed_at, c.created_at))
            FROM public.nelos_cases c
           WHERE c.status IN ('resolved', 'closed')
             AND NULLIF(btrim(COALESCE(c.resolution, '')), '') IS NOT NULL
             AND (c.id = m.nelos_case_id
                  OR (c.source_module = 'salesweb' AND c.source_ref = m.ref)
                  OR c.id IN (SELECT public.salesweb_nelos_find(k.no) FROM unnest(m.nelos_case_nos) k(no))))::TEXT
    FROM public.salesweb_messages m
    LEFT JOIN LATERAL (
      SELECT cb.booking_date, cb.start_time, cb.status
        FROM public.shared_collection_bookings cb
       WHERE m.ex_al_number IS NOT NULL
         AND upper(btrim(cb.al_number)) = upper(btrim(m.ex_al_number))
         AND lower(COALESCE(cb.status, '')) <> 'cancelled'
       ORDER BY cb.booking_date DESC, cb.created_at DESC
       LIMIT 1) b ON TRUE
   WHERE auth.uid() IS NOT NULL
     AND m.user_id = auth.uid()
   ORDER BY m.created_at DESC
$function$;
GRANT EXECUTE ON FUNCTION public.salesweb_my_messages() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'issue_note column ' ||
       (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'salesweb_messages' AND column_name = 'issue_note')
       || ' of 1, my_messages returns solved_note ' ||
       (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_my_messages' AND 'solved_note' = ANY (proargnames))
       || ' of 1' AS result;
