import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { sendOrderConfirmation } from "./email";
import { verifySignature } from "./razorpay.functions";
import { decrementFallbackInventory } from "./fallback-data";

import { checkRateLimit } from "./rate-limiter";
import { sanitizeInput } from "./security";
import { invalidateServerCache } from "./server-cache";
import { getUserDeliveredDatesMap } from "./exchanges.functions";
import { lookupAndValidatePromo } from "./promos.functions";
import { calculateShippingCost } from "./shipping";
import {
  computeFirstOrderDiscount,
  computeLoyaltyProgress,
  LOYALTY_PROMO_CODE,
} from "./loyalty";

const OrderItemSchema = z.object({
  product_id: z.string().uuid().nullable().optional(),
  custom_design_id: z.string().uuid().nullable().optional(),
  quantity: z.number().int().positive().max(100),
  size: z.string().min(1).max(20),
  color: z.string().max(50).nullable().optional(),
  unit_price_cents: z.number().int().nonnegative().max(10000000),
  title_snapshot: z.string().max(200).default(""),
  image_snapshot: z.string().max(1000).nullable().optional(),
});

const ShippingDetailsSchema = z.object({
  full_name: z.string().min(1).max(100),
  email: z.string().email().max(255),
  phone: z.string().max(20),
  line1: z.string().min(1).max(200),
  line2: z.string().max(200).optional(),
  city: z.string().min(1).max(100),
  state: z.string().min(1).max(100),
  postal_code: z.string().min(1).max(20),
  country: z.string().min(1).max(100).default("India"),
});

const PlaceOrderSchema = z.object({
  items: z.array(OrderItemSchema).min(1).max(50),
  total_cents: z.number().int().nonnegative().max(100000000),
  promo_code: z.string().max(64).optional(),
  shipping_details: ShippingDetailsSchema.passthrough(),
  razorpay_order_id: z.string().min(5).max(100),
  razorpay_payment_id: z.string().min(5).max(100),
  razorpay_signature: z.string().min(10).max(255),
});

const PlaceFreeLoyaltyOrderSchema = z.object({
  items: z.array(OrderItemSchema).min(1).max(50),
  shipping_details: ShippingDetailsSchema.passthrough(),
});

export async function internalPlaceOrder(supabase: any, userId: string, data: any) {
    // 1. Insert order record into database
    // Note: shipping_details may be absent when called from the Razorpay webhook
    // (the webhook payload only carries total_cents + items from Razorpay notes).
    const { data: order, error } = await supabase
      .from("orders")
      .insert({
        user_id: userId,
        total_cents: data.total_cents,
        payment_status: "paid",
        fulfillment_status: "processing",
        ...(data.shipping_details ? { shipping_details: data.shipping_details } : {}),
      })
      .select("id")
      .single();

    if (error || !order) throw new Error(error?.message ?? "Failed to create order in database");

    // 2. Insert order items
    const items = data.items.map((i: any) => ({
      order_id: order.id,
      product_id: i.product_id ?? null,
      custom_design_id: i.custom_design_id ?? null,
      quantity: i.quantity,
      size: i.size,
      color: i.color ?? null,
      unit_price_cents: i.unit_price_cents,
      title_snapshot: i.title_snapshot,
      image_snapshot: i.image_snapshot ?? null,
    }));

    let { error: itemsErr } = await supabase.from("order_items").insert(items);

    // Fallback if Supabase database schema does not have 'color' column yet
    if (itemsErr && (itemsErr.message.includes("color") || itemsErr.code === "PGRST204")) {
      const legacyItems = items.map(({ color, ...rest }: any) => rest);
      const retryRes = await supabase.from("order_items").insert(legacyItems);
      itemsErr = retryRes.error;
    }

    if (itemsErr) throw new Error(itemsErr.message);

    // 3. Atomically decrement inventory for each product in the order
    const productItems = data.items.filter((i: any) => i.product_id);
    await Promise.all(
      productItems.map(async (i: any) => {
        if (!i.product_id) return;
        try {
          const { error: rpcErr } = await supabase.rpc("decrement_inventory", {
            p_product_id: i.product_id as string,
            p_qty: i.quantity,
          });

          if (rpcErr) {
            const { data: prod } = await supabase
              .from("products")
              .select("inventory_count")
              .eq("id", i.product_id)
              .maybeSingle();

            if (prod) {
              const updatedCount = Math.max(0, (prod.inventory_count ?? 0) - i.quantity);
              await supabase
                .from("products")
                .update({ inventory_count: updatedCount })
                .eq("id", i.product_id);
            }
          }
        } catch (_) {}

        decrementFallbackInventory(i.product_id, i.quantity);
      })
    );
    if (productItems.length > 0) {
      invalidateServerCache("products:");
      invalidateServerCache("product:");
    }

    // 4. Set estimated delivery date (DTDC standard: 5–7 business days)
    const estimatedDelivery = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);

    await supabase
      .from("orders")
      .update({
        estimated_delivery_date: estimatedDelivery.toISOString(),
      })
      .eq("id", order.id);

    // 5. Trigger transactional email
    const shippingDetails = data.shipping_details as Record<string, string>;
    const email = shippingDetails.email;
    if (email) {
      sendOrderConfirmation(email, order.id, data.total_cents, estimatedDelivery.toISOString()).catch(
        (err) => console.error("Email delivery failed:", err)
      );
    }

    return { id: order.id };
}

export const placeOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data) => PlaceOrderSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    // 0. Rate limiting: max 100 order placements per minute per user
    checkRateLimit(
      `place_order_${userId}`,
      100,
      60 * 1000,
      "Order placement rate limit reached. Please wait a moment before trying again."
    );

    // 1. Verify Razorpay Payment Signature
    const isPaymentVerified = verifySignature(
      data.razorpay_order_id,
      data.razorpay_payment_id,
      data.razorpay_signature
    );

    if (!isPaymentVerified) {
      throw new Error("Security Alert: Payment signature verification failed. Order placement aborted.");
    }

    // 1b. Server-side validation of product prices & promo discount against DB
    const dbProductIds = data.items.map((i) => i.product_id).filter(Boolean) as string[];
    const priceMap = new Map<string, number>();
    if (dbProductIds.length > 0) {
      const { data: dbProds } = await supabase
        .from("products")
        .select("id, price_cents")
        .in("id", dbProductIds);
      for (const p of dbProds ?? []) {
        priceMap.set(p.id, p.price_cents);
      }
    }

    let serverSubtotalCents = 0;
    for (const item of data.items) {
      if (item.product_id && priceMap.has(item.product_id)) {
        const expectedPrice = priceMap.get(item.product_id)!;
        if (item.unit_price_cents !== expectedPrice) {
          throw new Error(`Security Alert: Price mismatch detected for product. Order rejected.`);
        }
        serverSubtotalCents += expectedPrice * item.quantity;
      } else {
        serverSubtotalCents += item.unit_price_cents * item.quantity;
      }
    }

    let verifiedDiscountCents = 0;
    let verifiedPromoCode: string | undefined;
    let verifiedFirstOrderDiscountCents = 0;
    if (data.promo_code) {
      const promo = await lookupAndValidatePromo(data.promo_code, serverSubtotalCents, supabase);
      verifiedDiscountCents = promo.discountCents;
      verifiedPromoCode = promo.code;
    }

    const firstOrderDiscount = computeFirstOrderDiscount(serverSubtotalCents);
    if (verifiedDiscountCents < firstOrderDiscount) {
      const { data: userOrders } = await supabase
        .from("orders")
        .select("payment_status, fulfillment_status, total_cents, created_at, shipping_details")
        .eq("user_id", userId);
      if (computeLoyaltyProgress(userOrders ?? []).isFirstOrder) {
        verifiedDiscountCents = firstOrderDiscount;
        verifiedFirstOrderDiscountCents = firstOrderDiscount;
        verifiedPromoCode = undefined;
      }
    }

    const expectedShippingCents = calculateShippingCost(
      { country: data.shipping_details.country || "IN" },
      serverSubtotalCents,
    );
    const minimumAllowedCents = Math.max(
      100,
      serverSubtotalCents - verifiedDiscountCents + expectedShippingCents,
    );
    if (data.total_cents < minimumAllowedCents) {
      throw new Error(
        "Security Alert: Order total does not match verified item prices, shipping, and promo discount.",
      );
    }

    const enrichedPayload = {
      ...data,
      shipping_details: {
        ...data.shipping_details,
        shipping_cents: expectedShippingCents,
        ...(verifiedPromoCode
          ? {
              promo_code: verifiedPromoCode,
              discount_cents: verifiedDiscountCents,
            }
          : {}),
        ...(verifiedFirstOrderDiscountCents > 0
          ? {
              first_order_discount_cents: verifiedFirstOrderDiscountCents,
              discount_cents: verifiedFirstOrderDiscountCents,
            }
          : {}),
      },
    };

    return await internalPlaceOrder(supabase, userId, enrichedPayload);
  });

export const getMyLoyaltyStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("orders")
      .select("payment_status, fulfillment_status, total_cents, created_at, shipping_details")
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return computeLoyaltyProgress(data ?? []);
  });

export const placeFreeLoyaltyOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data) => PlaceFreeLoyaltyOrderSchema.parse(data))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    checkRateLimit(
      `place_free_order_${userId}`,
      10,
      60 * 1000,
      "Too many requests. Please wait a moment before trying again.",
    );

    const { data: userOrders, error: ordersErr } = await supabase
      .from("orders")
      .select("payment_status, fulfillment_status, total_cents, created_at, shipping_details")
      .eq("user_id", userId);
    if (ordersErr) throw new Error(ordersErr.message);

    const progress = computeLoyaltyProgress(userOrders ?? []);
    if (!progress.eligibleForFreeOrder) {
      throw new Error(
        `Complete ${progress.ordersNeeded} more ${progress.ordersNeeded === 1 ? "order" : "orders"} to unlock your free 6th order.`,
      );
    }

    const dbProductIds = data.items.map((i) => i.product_id).filter(Boolean) as string[];
    const priceMap = new Map<string, number>();
    if (dbProductIds.length > 0) {
      const { data: dbProds } = await supabase
        .from("products")
        .select("id, price_cents")
        .in("id", dbProductIds);
      for (const p of dbProds ?? []) {
        priceMap.set(p.id, p.price_cents);
      }
    }

    let serverSubtotalCents = 0;
    for (const item of data.items) {
      if (item.product_id && priceMap.has(item.product_id)) {
        const expectedPrice = priceMap.get(item.product_id)!;
        if (item.unit_price_cents !== expectedPrice) {
          throw new Error("Security Alert: Price mismatch detected for product. Order rejected.");
        }
        serverSubtotalCents += expectedPrice * item.quantity;
      } else {
        serverSubtotalCents += item.unit_price_cents * item.quantity;
      }
    }

    const freeOrderPayload = {
      ...data,
      total_cents: 0,
      shipping_details: {
        ...data.shipping_details,
        loyalty_reward: LOYALTY_PROMO_CODE,
        promo_code: LOYALTY_PROMO_CODE,
        discount_cents: serverSubtotalCents,
        shipping_cents: 0,
      },
    };

    return await internalPlaceOrder(supabase, userId, freeOrderPayload);
  });

export const myOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    let data: any[] | null = null;
    const withDelivered = await (context.supabase as any)
      .from("orders")
      .select("id, total_cents, payment_status, fulfillment_status, created_at, delivered_at, tracking_number, estimated_delivery_date, shipping_details, order_items(id, product_id, title_snapshot, image_snapshot, quantity, size, color, unit_price_cents)")
      .order("created_at", { ascending: false });

    if (withDelivered.error) {
      const legacy = await context.supabase
        .from("orders")
        .select("id, total_cents, payment_status, fulfillment_status, created_at, tracking_number, estimated_delivery_date, shipping_details, order_items(id, product_id, title_snapshot, image_snapshot, quantity, size, color, unit_price_cents)")
        .order("created_at", { ascending: false });
      if (legacy.error) throw new Error(legacy.error.message);
      data = legacy.data ?? [];
    } else {
      data = withDelivered.data ?? [];
    }

    const needsFallbackDates = (data ?? []).some(
      (o: any) => o.fulfillment_status === "delivered" && !o.delivered_at,
    );
    const deliveredMap = needsFallbackDates
      ? await getUserDeliveredDatesMap(context.supabase, context.userId)
      : {};

    // Enrich order items with product slugs for linking
    const productIds = new Set<string>();
    for (const order of data ?? []) {
      for (const item of (order as any).order_items ?? []) {
        if (item.product_id) productIds.add(item.product_id);
      }
    }

    let slugMap: Record<string, string> = {};
    if (productIds.size > 0) {
      try {
        const { data: products } = await context.supabase
          .from("products")
          .select("id, slug")
          .in("id", Array.from(productIds));
        if (products) {
          slugMap = Object.fromEntries(products.map((p) => [p.id, p.slug]));
        }
      } catch (_) {}
    }

    return (data ?? []).map((order: any) => ({
      ...order,
      delivered_at: order.delivered_at ?? deliveredMap[order.id] ?? null,
      order_items: (order.order_items ?? []).map((item: any) => ({
        ...item,
        product_slug: slugMap[item.product_id] ?? null,
      })),
    }));
  });
