-- Fix promo_codes SELECT RLS for anonymous shoppers (anon role lacks EXECUTE on has_role)
DROP POLICY IF EXISTS "Anyone can view active promo codes" ON public.promo_codes;

CREATE POLICY "Anyone can view active promo codes"
  ON public.promo_codes
  FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE);

CREATE POLICY "Admins view all promo codes"
  ON public.promo_codes
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
