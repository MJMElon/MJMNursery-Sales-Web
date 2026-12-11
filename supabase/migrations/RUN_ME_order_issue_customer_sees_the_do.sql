-- ORDER ISSUE: THE CUSTOMER SEES THE SIGNED DO OF THE REPLACEMENT
--
-- An approved Order Issue is collected on a DO against the replacement AL
-- (EA-). The customer could not see that DO, because it belongs to no Sales
-- Web order and the customer cannot read the DO table. salesweb_my_messages
-- now also returns ex_dos, every DO on the replacement AL that is not
-- cancelled, with its date, quantity, status, seals, loading photo, the
-- signed copy the office uploaded (manual_signed_url) and the path of the DO
-- PDF the FC Portal files at issue (order-attachments, do-pdfs/AL/DO.pdf).
-- The customer portal draws them the way an order shows its DOs.
--
-- Safe to run twice. The check at the foot should read
-- "my_messages returns ex_dos 1 of 1".

DROP FUNCTION IF EXISTS public.salesweb_my_messages();
CREATE FUNCTION public.salesweb_my_messages()
 RETURNS TABLE(ref text, subject text, kind text, message text, order_number text, has_photo boolean, status text, assigned_name text, assigned_phone text, created_at timestamp with time zone, resolved_at timestamp with time zone, issue_decision text, ex_al_number text, issue_qty integer, reject_reason text, booking_date date, booking_start text, booking_status text, collected_at timestamp with time zone, photo_paths text[], decision_note text, solved_note text, ex_dos jsonb)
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
                  OR c.id IN (SELECT public.salesweb_nelos_find(k.no) FROM unnest(m.nelos_case_nos) k(no))))::TEXT,
         (SELECT jsonb_agg(jsonb_build_object(
                   'do_number', d.do_number, 'delivery_date', d.delivery_date, 'total_qty', d.total_qty,
                   'status', d.status, 'created_at', d.created_at, 'image_url', d.image_url,
                   'seal_ranges', d.seal_ranges, 'seal_qty', d.seal_qty,
                   'signed_url', NULLIF(btrim(COALESCE(d.manual_signed_url, '')), ''),
                   'pdf_path', (SELECT o.name FROM storage.objects o
                                 WHERE o.bucket_id = 'order-attachments'
                                   AND o.name = 'do-pdfs/' || d.al_number || '/' || replace(replace(d.do_number, '/', '_'), chr(92), '_') || '.pdf'
                                 LIMIT 1))
                   ORDER BY d.created_at)
            FROM public.shared_do_records d
           WHERE m.ex_al_number IS NOT NULL
             AND upper(btrim(d.al_number)) = upper(btrim(m.ex_al_number))
             AND COALESCE(d.status, '') <> 'Cancelled'
             AND position('[CANCELLED]' IN COALESCE(d.remark, '')) = 0)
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

SELECT 'my_messages returns ex_dos ' ||
       (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_my_messages' AND 'ex_dos' = ANY (proargnames))
       || ' of 1' AS result;
