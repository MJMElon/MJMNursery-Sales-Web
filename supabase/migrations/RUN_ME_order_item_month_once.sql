-- Order lines saved between June and October 2026 carry the month twice,
-- for example Oil Palm Seedling — December 2026 — December 2026.
-- The checkout no longer does this (place_order adds the month only when
-- the product name does not already carry it), so this is a one-off tidy.
--
-- It takes the second copy off, and only where the last two parts of the
-- name, split on the long dash, are exactly the same. Any other name is
-- left alone. No figure, quantity or price is touched.
--
-- Safe to run twice: a second run finds nothing to change.
-- A good result reads: still doubled = 0.

UPDATE public.salesweb_order_items
   SET product_name = split_part(product_name, ' — ', 1) || ' — ' || split_part(product_name, ' — ', 2)
 WHERE split_part(product_name, ' — ', 3) <> ''
   AND split_part(product_name, ' — ', 4) = ''
   AND split_part(product_name, ' — ', 2) = split_part(product_name, ' — ', 3);

UPDATE public.salesweb_quotation_items
   SET product_name = split_part(product_name, ' — ', 1) || ' — ' || split_part(product_name, ' — ', 2)
 WHERE split_part(product_name, ' — ', 3) <> ''
   AND split_part(product_name, ' — ', 4) = ''
   AND split_part(product_name, ' — ', 2) = split_part(product_name, ' — ', 3);

SELECT
  (SELECT count(*) FROM public.salesweb_order_items
    WHERE split_part(product_name, ' — ', 3) <> ''
      AND split_part(product_name, ' — ', 2) = split_part(product_name, ' — ', 3)) AS "still doubled",
  (SELECT count(*) FROM public.salesweb_order_items WHERE product_name LIKE 'Oil Palm Seedling — %') AS "seedling lines";
