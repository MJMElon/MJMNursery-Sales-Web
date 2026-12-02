-- ORDER ISSUE CASES: the Contact Us topics, the NELOS link, approve or reject,
-- and the EX replacement AL that closes the case by itself once collected.
--
-- What this does, in order:
--   1. new columns on salesweb_messages: the DO number, up to five photos,
--      the linked NELOS case, the decision, the replacement AL, collected
--   2. nelos_cases.photo_urls so a case can carry more than one photo
--   3. salesweb_submit_case, the new Contact Us door. The five topics, and
--      for Order Issue the order number, the DO number and a photo are
--      required and the order and DO are checked against the database
--   4. salesweb_nelos_options and salesweb_open_nelos_case, so the Messages
--      tab can open a NELOS case without the user holding NELOS itself
--   5. a NELOS case solved or closed ticks the message, and reopening clears it
--   6. salesweb_decide_order_issue: Approve makes an AL numbered EX- plus the
--      case number, Reject records the decision. Both write a note
--   7. once every seedling of an EX AL is on a DO the case solves itself and
--      the note says when the seedlings were collected
--   8. Sales Web staff may put a copy of a case photo into nelos-photos
--
-- The old salesweb_submit_message stays, so a page still on the old form
-- keeps working. Safe to run twice. The last query prints one line per step,
-- and a good result is every line reading OK.

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS do_number TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS photo_paths TEXT[];
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS nelos_case_id BIGINT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS nelos_case_no TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS nelos_solved_at TIMESTAMPTZ;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS nelos_solved_by TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_decision TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_decided_at TIMESTAMPTZ;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_decided_by TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_qty INTEGER;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS ex_al_number TEXT;
ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ;

ALTER TABLE public.salesweb_messages DROP CONSTRAINT IF EXISTS salesweb_messages_issue_decision_chk;
ALTER TABLE public.salesweb_messages ADD CONSTRAINT salesweb_messages_issue_decision_chk
  CHECK (issue_decision IS NULL OR issue_decision IN ('approved', 'rejected'));

ALTER TABLE public.nelos_cases ADD COLUMN IF NOT EXISTS photo_urls JSONB;

-- The ALs of an order, however the order number was written.
CREATE OR REPLACE FUNCTION public.salesweb_order_als(p_order TEXT)
RETURNS SETOF public.shared_al_orders
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT a.* FROM public.shared_al_orders a
   WHERE upper(btrim(COALESCE(p_order, ''))) <> ''
     AND (upper(btrim(COALESCE(a.al_number, ''))) = upper(btrim(p_order))
       OR upper(btrim(COALESCE(a.order_number, ''))) = upper(btrim(p_order))
       OR upper(btrim(COALESCE(a.salesweb_order_number, ''))) = upper(btrim(p_order)))
$$;
REVOKE ALL ON FUNCTION public.salesweb_order_als(TEXT) FROM PUBLIC, anon, authenticated;

-- 3. The new Contact Us door.
CREATE OR REPLACE FUNCTION public.salesweb_submit_case(
  p_name TEXT, p_email TEXT, p_phone TEXT, p_subject TEXT, p_message TEXT,
  p_order_number TEXT DEFAULT NULL, p_do_number TEXT DEFAULT NULL,
  p_photo_paths TEXT[] DEFAULT NULL
) RETURNS TABLE(id UUID, ref TEXT)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_name    TEXT := btrim(COALESCE(p_name, ''));
  v_email   TEXT := lower(btrim(COALESCE(p_email, '')));
  v_phone   TEXT := btrim(COALESCE(p_phone, ''));
  v_digits  TEXT;
  v_subject TEXT := btrim(COALESCE(p_subject, ''));
  v_msg     TEXT := btrim(COALESCE(p_message, ''));
  v_order   TEXT := NULLIF(upper(replace(replace(btrim(COALESCE(p_order_number, '')), '#', ''), ' ', '')), '');
  v_do      TEXT := NULLIF(upper(replace(btrim(COALESCE(p_do_number, '')), ' ', '')), '');
  v_paths   TEXT[] := ARRAY[]::TEXT[];
  v_p       TEXT;
  v_recent  INT;
  v_known   BOOLEAN;
  v_id      UUID;
  v_ref     TEXT;
BEGIN
  v_digits := translate(v_phone, translate(v_phone, '0123456789', ''), '');
  IF length(v_name) < 1 OR length(v_name) > 120 THEN
    RAISE EXCEPTION 'Please enter your full name.';
  END IF;
  IF length(v_digits) < 9 OR length(v_digits) > 15 THEN
    RAISE EXCEPTION 'Please enter a valid phone number.';
  END IF;
  IF v_email <> '' AND (position('@' IN v_email) < 2 OR position('.' IN split_part(v_email, '@', 2)) < 2 OR length(v_email) > 200) THEN
    RAISE EXCEPTION 'Please check your email address, or leave it empty.';
  END IF;
  IF v_subject NOT IN ('Order Issue', 'Billing & Payments', 'Website & Account Support',
                       'Feedback & Suggestions', 'General Enquiry') THEN
    RAISE EXCEPTION 'Please select a topic.';
  END IF;
  IF length(v_msg) < 1 OR length(v_msg) > 5000 THEN
    RAISE EXCEPTION 'Please write your message (up to 5000 characters).';
  END IF;

  FOREACH v_p IN ARRAY COALESCE(p_photo_paths, ARRAY[]::TEXT[]) LOOP
    IF v_p IS NOT NULL AND left(v_p, 9) = 'incoming/' AND NOT (v_p = ANY (v_paths)) THEN
      v_paths := v_paths || v_p;
    END IF;
  END LOOP;
  IF array_length(v_paths, 1) > 5 THEN
    RAISE EXCEPTION 'Up to 5 photos, please.';
  END IF;

  IF v_subject IN ('Order Issue', 'Billing & Payments') THEN
    IF v_order IS NULL THEN
      RAISE EXCEPTION 'Please enter your order number.';
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.salesweb_customer_orders o
                    WHERE upper(o.order_number) = v_order AND o.deleted_at IS NULL)
        OR EXISTS (SELECT 1 FROM public.salesweb_order_als(v_order))
      INTO v_known;
    IF NOT v_known THEN
      RAISE EXCEPTION 'We cannot find order number %. Please check it on your order or DO.', v_order;
    END IF;
  ELSE
    v_order := NULL;
  END IF;

  IF v_subject = 'Order Issue' THEN
    IF v_do IS NULL THEN
      RAISE EXCEPTION 'Please enter the DO number.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.shared_do_records d
                     JOIN public.salesweb_order_als(v_order) a
                       ON upper(btrim(a.al_number)) = upper(btrim(d.al_number))
                    WHERE upper(replace(btrim(d.do_number), ' ', '')) = v_do) THEN
      RAISE EXCEPTION 'DO % is not a DO of order %. Please check both numbers.', v_do, v_order;
    END IF;
    IF COALESCE(array_length(v_paths, 1), 0) < 1 THEN
      RAISE EXCEPTION 'Please attach at least one photo.';
    END IF;
  ELSE
    v_do := NULL;
    IF v_subject <> 'Order Issue' THEN v_paths := ARRAY[]::TEXT[]; END IF;
  END IF;

  SELECT count(*) INTO v_recent
    FROM public.salesweb_messages m
   WHERE m.created_at > NOW() - INTERVAL '1 hour'
     AND CASE WHEN v_email <> '' THEN lower(m.email) = v_email
              ELSE translate(m.phone, translate(m.phone, '0123456789', ''), '') = v_digits END;
  IF v_recent >= 5 THEN
    RAISE EXCEPTION 'Too many messages in the last hour. Please try again later or WhatsApp us.';
  END IF;

  v_ref := 'MSG-' || lpad(nextval('public.salesweb_message_ref_seq')::TEXT, 5, '0') || '-' || public.salesweb_ref_suffix();

  INSERT INTO public.salesweb_messages
    (ref, user_id, name, email, phone, subject, kind, message, order_number,
     do_number, photo_path, photo_paths)
  VALUES
    (v_ref, auth.uid(), v_name, v_email, v_phone, v_subject,
     CASE WHEN v_subject = 'Order Issue' THEN 'complaint' ELSE 'enquiry' END,
     v_msg, v_order, v_do,
     CASE WHEN array_length(v_paths, 1) > 0 THEN v_paths[1] END,
     CASE WHEN array_length(v_paths, 1) > 0 THEN v_paths END)
  RETURNING salesweb_messages.id INTO v_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (v_id, 'created', 'Message received from the website', auth.uid(), v_name);

  RETURN QUERY SELECT v_id::UUID, v_ref::TEXT;
END $$;
GRANT EXECUTE ON FUNCTION public.salesweb_submit_case(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[]) TO anon, authenticated;

-- 4. What the NELOS popup offers, read as the Sales Web staff member.
CREATE OR REPLACE FUNCTION public.salesweb_nelos_options()
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE v JSONB;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'modules', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', m.key, 'label', m.label) ORDER BY m.sort_order, m.label)
                           FROM public.nelos_modules m WHERE COALESCE(m.active, TRUE)), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', c.name, 'module', c.module_key) ORDER BY c.sort_order, c.name)
                              FROM public.nelos_categories c WHERE COALESCE(c.active, TRUE)), '[]'::jsonb),
    'people', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'email', p.email) ORDER BY p.full_name)
                          FROM mjm_private.nelos_assignable_users() p), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.salesweb_nelos_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_nelos_options() TO authenticated;

CREATE OR REPLACE FUNCTION public.salesweb_open_nelos_case(
  p_id UUID, p_title TEXT, p_description TEXT, p_category TEXT, p_priority TEXT,
  p_module TEXT, p_assignee UUID, p_due DATE, p_photo_urls TEXT[]
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  m        public.salesweb_messages%ROWTYPE;
  v_who    TEXT;
  v_aname  TEXT;
  v_case   BIGINT;
  v_no     TEXT;
  v_urls   TEXT[] := COALESCE(p_photo_urls, ARRAY[]::TEXT[]);
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.nelos_case_id IS NOT NULL THEN
    RAISE EXCEPTION 'This case is already linked to NELOS case %', COALESCE(m.nelos_case_no, m.nelos_case_id::TEXT);
  END IF;
  IF btrim(COALESCE(p_title, '')) = '' THEN RAISE EXCEPTION 'Please give the NELOS case a title.'; END IF;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();
  IF p_assignee IS NOT NULL THEN
    SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_aname FROM public.shared_profiles WHERE shared_profiles.id = p_assignee;
  END IF;

  INSERT INTO public.nelos_cases
    (title, description, category, priority, status, source_module, source_ref,
     assigned_module, assignee_id, assignee_name, due_date,
     raised_by, raised_by_id, photo_url, photo_urls)
  VALUES
    (btrim(p_title), NULLIF(btrim(COALESCE(p_description, '')), ''), NULLIF(btrim(COALESCE(p_category, '')), ''),
     CASE WHEN p_priority IN ('low', 'normal', 'high', 'urgent') THEN p_priority ELSE 'normal' END,
     'open', 'salesweb', m.ref,
     NULLIF(btrim(COALESCE(p_module, '')), ''), p_assignee, v_aname, p_due,
     v_who, auth.uid(),
     CASE WHEN array_length(v_urls, 1) > 0 THEN v_urls[1] END,
     CASE WHEN array_length(v_urls, 1) > 0 THEN to_jsonb(v_urls) END)
  RETURNING nelos_cases.id, nelos_cases.case_no INTO v_case, v_no;

  UPDATE public.salesweb_messages
     SET nelos_case_id = v_case, nelos_case_no = v_no,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'nelos', 'NELOS case ' || COALESCE(v_no, v_case::TEXT) || ' opened'
                         || COALESCE(' for ' || v_aname, '')
                         || CASE WHEN array_length(v_urls, 1) > 0 THEN ' with ' || array_length(v_urls, 1) || ' photo(s)' ELSE '' END,
          auth.uid(), v_who);
  RETURN COALESCE(v_no, v_case::TEXT);
END $$;
REVOKE ALL ON FUNCTION public.salesweb_open_nelos_case(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, DATE, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_open_nelos_case(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, UUID, DATE, TEXT[]) TO authenticated;

-- 5. A NELOS case solved or closed ticks its message, reopening clears it.
CREATE OR REPLACE FUNCTION public.salesweb_follow_nelos()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_msg UUID;
BEGIN
  SELECT m.id INTO v_msg FROM public.salesweb_messages m WHERE m.nelos_case_id = NEW.id LIMIT 1;
  IF v_msg IS NULL THEN RETURN NEW; END IF;
  IF NEW.status IN ('resolved', 'closed') AND OLD.status NOT IN ('resolved', 'closed') THEN
    UPDATE public.salesweb_messages
       SET nelos_solved_at = COALESCE(NEW.resolved_at, NEW.closed_at, NOW()),
           nelos_solved_by = COALESCE(NEW.resolved_by, NEW.closed_by)
     WHERE id = v_msg;
    INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_name)
    VALUES (v_msg, 'nelos', 'NELOS case ' || COALESCE(NEW.case_no, NEW.id::TEXT) || ' solved'
                            || COALESCE(' by ' || COALESCE(NEW.resolved_by, NEW.closed_by), '')
                            || COALESCE(': ' || NULLIF(btrim(COALESCE(NEW.resolution, NEW.close_remark)), ''), ''),
            COALESCE(NEW.resolved_by, NEW.closed_by, 'NELOS'));
  ELSIF NEW.status NOT IN ('resolved', 'closed') AND OLD.status IN ('resolved', 'closed') THEN
    UPDATE public.salesweb_messages SET nelos_solved_at = NULL, nelos_solved_by = NULL WHERE id = v_msg;
    INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_name)
    VALUES (v_msg, 'nelos', 'NELOS case ' || COALESCE(NEW.case_no, NEW.id::TEXT) || ' reopened', 'NELOS');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS salesweb_follow_nelos ON public.nelos_cases;
CREATE TRIGGER salesweb_follow_nelos AFTER UPDATE OF status ON public.nelos_cases
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.salesweb_follow_nelos();

-- 6. Approve or reject an Order Issue.
CREATE OR REPLACE FUNCTION public.salesweb_decide_order_issue(
  p_id UUID, p_decision TEXT, p_qty INTEGER, p_note TEXT
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  m       public.salesweb_messages%ROWTYPE;
  a       public.shared_al_orders%ROWTYPE;
  o       RECORD;
  v_who   TEXT;
  v_ex    TEXT;
  v_cust  TEXT;
  v_prod  TEXT;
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

  v_ex := 'EX-' || split_part(m.ref, '-', 2);
  IF EXISTS (SELECT 1 FROM public.shared_al_orders x WHERE upper(x.al_number) = upper(v_ex)) THEN
    RAISE EXCEPTION 'AL % already exists', v_ex;
  END IF;

  SELECT * INTO a FROM public.salesweb_order_als(m.order_number) ORDER BY created_at DESC LIMIT 1;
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
END $$;
REVOKE ALL ON FUNCTION public.salesweb_decide_order_issue(UUID, TEXT, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_decide_order_issue(UUID, TEXT, INTEGER, TEXT) TO authenticated;

-- 7. The EX AL collected in full solves its case.
CREATE OR REPLACE FUNCTION public.salesweb_ex_check(p_al TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  m       public.salesweb_messages%ROWTYPE;
  v_order BIGINT;
  v_done  BIGINT;
  v_last  TIMESTAMPTZ;
  v_dos   TEXT;
BEGIN
  IF p_al IS NULL OR upper(left(btrim(p_al), 3)) <> 'EX-' THEN RETURN; END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE upper(ex_al_number) = upper(btrim(p_al)) LIMIT 1;
  IF NOT FOUND OR m.status IN ('Resolved', 'Closed') THEN RETURN; END IF;
  SELECT quantity_ordered INTO v_order FROM public.shared_al_orders WHERE upper(al_number) = upper(btrim(p_al)) LIMIT 1;
  IF v_order IS NULL OR v_order < 1 THEN RETURN; END IF;

  SELECT COALESCE(sum(d.total_qty), 0), max(d.created_at), string_agg(d.do_number, ', ' ORDER BY d.created_at)
    INTO v_done, v_last, v_dos
    FROM public.shared_do_records d
   WHERE upper(btrim(d.al_number)) = upper(btrim(p_al))
     AND COALESCE(d.status, '') <> 'Cancelled'
     AND position('[CANCELLED]' IN COALESCE(d.remark, '')) = 0;
  IF v_done < v_order THEN RETURN; END IF;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_name)
  VALUES (m.id, 'note', 'Seedlings collected on ' || to_char(v_last AT TIME ZONE 'Asia/Kuala_Lumpur', 'DD Mon YYYY')
                        || ': ' || v_done || ' of ' || v_order || ' on DO ' || COALESCE(v_dos, '-')
                        || ' against replacement AL ' || p_al || '. Case solved automatically.', 'System');
  UPDATE public.salesweb_messages SET collected_at = v_last, status = 'Resolved' WHERE id = m.id;
END $$;
REVOKE ALL ON FUNCTION public.salesweb_ex_check(TEXT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.salesweb_ex_on_do()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF TG_OP <> 'DELETE' THEN PERFORM public.salesweb_ex_check(NEW.al_number); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS salesweb_ex_on_do ON public.shared_do_records;
CREATE TRIGGER salesweb_ex_on_do AFTER INSERT OR UPDATE ON public.shared_do_records
  FOR EACH ROW EXECUTE FUNCTION public.salesweb_ex_on_do();

CREATE OR REPLACE FUNCTION public.salesweb_ex_on_al()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  PERFORM public.salesweb_ex_check(NEW.al_number);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS salesweb_ex_on_al ON public.shared_al_orders;
CREATE TRIGGER salesweb_ex_on_al AFTER UPDATE OF balance_quantity ON public.shared_al_orders
  FOR EACH ROW WHEN (upper(left(COALESCE(NEW.al_number, ''), 3)) = 'EX-')
  EXECUTE FUNCTION public.salesweb_ex_on_al();

-- 8. Sales Web staff may copy a case photo into nelos-photos, under salesweb/ only.
DROP POLICY IF EXISTS "salesweb staff nelos photo" ON storage.objects;
CREATE POLICY "salesweb staff nelos photo" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'nelos-photos' AND (storage.foldername(name))[1] = 'salesweb'
              AND public.salesweb_is_message_staff());

NOTIFY pgrst, 'reload schema';

SELECT 1 AS step, 'message columns' AS what,
       CASE WHEN count(*) = 12 THEN 'OK' ELSE 'NOT OK: ' || count(*) || ' of 12' END AS result
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'salesweb_messages'
   AND column_name IN ('do_number','photo_paths','nelos_case_id','nelos_case_no','nelos_solved_at','nelos_solved_by',
                       'issue_decision','issue_decided_at','issue_decided_by','issue_qty','ex_al_number','collected_at')
UNION ALL
SELECT 2, 'nelos_cases.photo_urls',
       CASE WHEN count(*) = 1 THEN 'OK' ELSE 'NOT OK' END
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'nelos_cases' AND column_name = 'photo_urls'
UNION ALL
SELECT 3, 'functions',
       CASE WHEN count(*) = 6 THEN 'OK' ELSE 'NOT OK: ' || count(*) || ' of 6' END
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('salesweb_submit_case','salesweb_nelos_options','salesweb_open_nelos_case',
                     'salesweb_decide_order_issue','salesweb_ex_check','salesweb_order_als')
UNION ALL
SELECT 4, 'triggers',
       CASE WHEN count(*) = 3 THEN 'OK' ELSE 'NOT OK: ' || count(*) || ' of 3' END
  FROM pg_trigger WHERE tgname IN ('salesweb_follow_nelos','salesweb_ex_on_do','salesweb_ex_on_al')
UNION ALL
SELECT 5, 'nelos photo policy',
       CASE WHEN count(*) = 1 THEN 'OK' ELSE 'NOT OK' END
  FROM pg_policies WHERE schemaname = 'storage' AND policyname = 'salesweb staff nelos photo'
ORDER BY 1;
