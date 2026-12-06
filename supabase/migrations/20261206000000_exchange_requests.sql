-- 3-Day Exchange Policy integration: delivery timestamp + exchange_requests table

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;

DO $$ BEGIN
  CREATE TYPE public.exchange_status AS ENUM (
    'requested',
    'approved',
    'pickup_scheduled',
    'completed',
    'rejected'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS public.exchange_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  item_id UUID REFERENCES public.order_items(id) ON DELETE SET NULL,
  item_title TEXT NOT NULL DEFAULT '',
  current_size TEXT NOT NULL DEFAULT '',
  requested_size TEXT NOT NULL,
  requested_color TEXT,
  reason TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status public.exchange_status NOT NULL DEFAULT 'requested',
  admin_note TEXT NOT NULL DEFAULT '',
  exchange_tracking_number TEXT,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(order_id)
);

GRANT SELECT, INSERT ON public.exchange_requests TO authenticated;
GRANT ALL ON public.exchange_requests TO service_role;

ALTER TABLE public.exchange_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users view own exchange requests" ON public.exchange_requests;
CREATE POLICY "Users view own exchange requests"
  ON public.exchange_requests
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users insert own exchange requests" ON public.exchange_requests;
CREATE POLICY "Users insert own exchange requests"
  ON public.exchange_requests
  FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (
      SELECT 1 FROM public.orders
      WHERE orders.id = exchange_requests.order_id
        AND orders.user_id = auth.uid()
        AND orders.fulfillment_status = 'delivered'
    )
  );

DROP POLICY IF EXISTS "Admins manage all exchange requests" ON public.exchange_requests;
CREATE POLICY "Admins manage all exchange requests"
  ON public.exchange_requests
  FOR ALL
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
