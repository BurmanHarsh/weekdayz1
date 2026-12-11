import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { getPublicClient } from "@/lib/supabase-server";
import { computeLoyaltyProgress, LOYALTY_PROMO_CODE } from "@/lib/loyalty";
import type { Database } from "@/integrations/supabase/types";

export interface AppliedPromo {
  code: string;
  discountType: "percent" | "fixed";
  discountValue: number;
  minOrderValue: number;
}

/**
 * Computes discount in paise (cents) for a given subtotal and promo rule.
 */
export function computePromoDiscount(
  subtotalCents: number,
  promo: AppliedPromo | null | undefined,
): number {
  if (!promo || subtotalCents <= 0) return 0;
  const minOrderCents = Math.round((promo.minOrderValue ?? 0) * 100);
  if (subtotalCents < minOrderCents) return 0;

  if (promo.discountType === "percent") {
    const pct = Math.min(100, Math.max(0, promo.discountValue));
    return Math.min(subtotalCents, Math.round((subtotalCents * pct) / 100));
  }

  const fixedCents = Math.round(Math.max(0, promo.discountValue) * 100);
  return Math.min(subtotalCents, fixedCents);
}

/**
 * Looks up and validates a promo code from Supabase `promo_codes`.
 */
export async function lookupAndValidatePromo(
  rawCode: string,
  subtotalCents: number,
  client?: any,
): Promise<AppliedPromo & { discountCents: number }> {
  const normalized = rawCode.trim().toUpperCase();
  if (!normalized) {
    throw new Error("Please enter a promo code.");
  }

  if (normalized === LOYALTY_PROMO_CODE) {
    throw new Error("STAMP6FREE is validated against your 5-order loyalty progress.");
  }

  let supabase = client;
  if (!supabase) {
    if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
      try {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        if (supabaseAdmin?.from) supabase = supabaseAdmin;
      } catch {}
    }
    if (!supabase) supabase = getPublicClient();
  }

  const { data: row, error } = await (supabase as any)
    .from("promo_codes")
    .select("id, code, discount_type, discount_value, min_order_value, is_active")
    .ilike("code", normalized)
    .maybeSingle();

  if (error) {
    throw new Error("Unable to verify promo code right now. Please try again.");
  }

  if (!row) {
    throw new Error(`Promo code "${normalized}" is not valid.`);
  }

  if (!row.is_active) {
    throw new Error(`Promo code "${row.code}" is currently inactive.`);
  }

  const promo: AppliedPromo = {
    code: String(row.code).toUpperCase(),
    discountType: row.discount_type === "fixed" ? "fixed" : "percent",
    discountValue: Number(row.discount_value),
    minOrderValue: Number(row.min_order_value ?? 0),
  };

  const minOrderCents = Math.round(promo.minOrderValue * 100);
  if (subtotalCents < minOrderCents) {
    throw new Error(
      `Minimum order of ₹${promo.minOrderValue.toLocaleString("en-IN")} required for ${promo.code}.`,
    );
  }

  const discountCents = computePromoDiscount(subtotalCents, promo);
  return { ...promo, discountCents };
}

export const validatePromoCode = createServerFn({ method: "POST" })
  .validator((data) =>
    z
      .object({
        code: z.string().min(1).max(64),
        subtotal_cents: z.number().int().nonnegative().max(100000000),
      })
      .parse(data),
  )
  .handler(async ({ data }) => {
    const normalized = data.code.trim().toUpperCase();

    if (normalized === LOYALTY_PROMO_CODE) {
      const request = getRequest();
      const authHeader = request?.headers?.get("authorization");
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        throw new Error("Please sign in to apply STAMP6FREE (free 6th order after 5 orders).");
      }
      const token = authHeader.replace("Bearer ", "");
      const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
      const key =
        process.env.SUPABASE_PUBLISHABLE_KEY ||
        process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        process.env.VITE_SUPABASE_ANON_KEY;

      if (!url || !key) {
        throw new Error("Unable to verify loyalty eligibility right now.");
      }

      const authClient = createClient<Database>(url, key, {
        global: { headers: { Authorization: `Bearer ${token}`, apikey: key } },
        auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
      });

      const { data: claimsData, error: claimsErr } = await authClient.auth.getClaims(token);
      const userId = claimsData?.claims?.sub;
      if (claimsErr || !userId) {
        throw new Error("Please sign in to apply STAMP6FREE.");
      }

      const { data: orders, error: ordersErr } = await authClient
        .from("orders")
        .select("payment_status, fulfillment_status, total_cents, created_at, shipping_details")
        .eq("user_id", userId);

      if (ordersErr) {
        throw new Error("Could not check your order history for STAMP6FREE.");
      }

      const progress = computeLoyaltyProgress(orders ?? []);
      if (!progress.eligibleForFreeOrder) {
        throw new Error(
          `Complete ${progress.ordersNeeded} more ${progress.ordersNeeded === 1 ? "order" : "orders"} to unlock STAMP6FREE (your 6th order is free!).`,
        );
      }

      return {
        code: LOYALTY_PROMO_CODE,
        discountType: "percent" as const,
        discountValue: 100,
        minOrderValue: 0,
        discountCents: data.subtotal_cents,
      };
    }

    return await lookupAndValidatePromo(data.code, data.subtotal_cents);
  });
