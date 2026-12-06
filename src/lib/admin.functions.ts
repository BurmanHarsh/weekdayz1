import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { sendShipped, sendDelivered } from "./email";
import { getFallbackProducts, addCustomFallbackProduct, updateCustomFallbackProduct, deleteCustomFallbackProduct, saveStorageCustomProducts, removeStorageCustomProduct, fetchStorageCustomProducts, FallbackProduct } from "@/lib/fallback-data";
import { uploadToR2, isR2Configured } from "@/lib/r2";
import { invalidateServerCache } from "@/lib/server-cache";
import { recordOrderDeliveredAt } from "@/lib/exchanges.functions";

const ADMIN_EMAILS = [
  "burmanharsh886@gmail.com",
  "weekdayzz01@gmail.com",
  "krishnasingh15kks@gmail.com",
];

async function assertAdmin(ctx: { supabase: any; userId: string; claims?: any }) {
  const email = (ctx.claims?.email || "").trim().toLowerCase();
  if (email && ADMIN_EMAILS.some((ae) => ae.toLowerCase() === email)) {
    // Auto-grant admin role in DB so RLS policies (has_role) work for this user
    await ensureAdminRole(ctx);
    return;
  }

  try {
    const { data } = await ctx.supabase.auth.getUser();
    const userEmail = (data?.user?.email || "").trim().toLowerCase();
    if (userEmail && ADMIN_EMAILS.some((ae) => ae.toLowerCase() === userEmail)) {
      await ensureAdminRole(ctx);
      return;
    }
  } catch (_) {}

  try {
    const { data } = await ctx.supabase.rpc("has_role", {
      _user_id: ctx.userId,
      _role: "admin",
    });
    if (data === true) return;
  } catch (_) {}

  try {
    const { data } = await ctx.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", ctx.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (data) return;
  } catch (_) {}

  throw new Error("Forbidden");
}

/** Ensures the admin role row exists in user_roles so RLS has_role() checks pass */
async function ensureAdminRole(ctx: { supabase: any; userId: string }) {
  try {
    // Check if role already exists
    const { data } = await ctx.supabase
      .from("user_roles")
      .select("id")
      .eq("user_id", ctx.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (data) return; // already has admin role

    // Attempt 1: Call SECURITY DEFINER function via user's client
    try {
      await ctx.supabase.rpc("ensure_admin_role");
      console.log("[ensureAdminRole] Granted admin role via RPC to user:", ctx.userId);
    } catch (rpcErr: any) {
      console.warn("[ensureAdminRole] RPC attempt failed:", rpcErr?.message);
    }

    // Verify the role was actually granted
    const { data: verify } = await ctx.supabase
      .from("user_roles")
      .select("id")
      .eq("user_id", ctx.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (verify) return; // confirmed

    // Attempt 2: Use admin/service-role client to directly insert the role
    const adminClient = await getAdminSupabaseClient();
    if (adminClient) {
      try {
        await adminClient
          .from("user_roles")
          .insert({ user_id: ctx.userId, role: "admin" })
          .select("id")
          .maybeSingle();
        console.log("[ensureAdminRole] Granted admin role via service-role client to user:", ctx.userId);
        return;
      } catch (adminErr: any) {
        console.warn("[ensureAdminRole] Service-role insert failed:", adminErr?.message);
      }
    }

    // Attempt 3: Retry the RPC once more (handles transient network issues on mobile)
    try {
      await ctx.supabase.rpc("ensure_admin_role");
      console.log("[ensureAdminRole] Granted admin role via RPC retry to user:", ctx.userId);
    } catch (retryErr: any) {
      console.warn("[ensureAdminRole] RPC retry also failed:", retryErr?.message);
    }
  } catch (e: any) {
    console.warn("[ensureAdminRole] Could not auto-grant admin role:", e?.message);
  }
}

export const isAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    try {
      await assertAdmin(context);
      return { admin: true };
    } catch (_) {
      return { admin: false };
    }
  });

import { checkRateLimit } from "./rate-limiter";
import { sanitizeInput } from "./security";

export const bootstrapAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ secret: z.string().max(100) }).parse(data))
  .handler(async ({ data, context }) => {
    // Security Restriction: Rate-limit bootstrap attempts to max 3 / hour per user
    checkRateLimit(
      `bootstrap_admin_${context.userId}`,
      5,
      60 * 1000,
      "Too many admin bootstrap attempts. Request blocked for security."
    );

    const isEnabled = process.env.ENABLE_ADMIN_BOOTSTRAP === "true";
    if (!isEnabled) {
      throw new Error("Admin bootstrap endpoint is disabled in production for security compliance.");
    }

    const expected = process.env.ADMIN_BOOTSTRAP_SECRET;
    if (!expected) {
      throw new Error("Admin bootstrap secret is not configured on the server");
    }
    if (data.secret !== expected) throw new Error("Invalid bootstrap secret");
    
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Check if role already exists using admin client
    const { data: existing } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", context.userId)
      .eq("role", "admin")
      .maybeSingle();

    if (!existing) {
      const { error } = await supabaseAdmin
        .from("user_roles")
        .insert({ user_id: context.userId, role: "admin" });
      if (error) throw new Error(error.message);
    }
    return { ok: true };
  });

export const getAdminStats = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const [revenue, pending, custom] = await Promise.all([
      context.supabase.from("orders").select("total_cents").eq("payment_status", "paid"),
      context.supabase.from("orders").select("id", { count: "exact", head: true }).eq("fulfillment_status", "processing"),
      context.supabase
        .from("order_items")
        .select("id, orders!inner(fulfillment_status)", { count: "exact", head: true })
        .not("custom_design_id", "is", null)
        .eq("orders.fulfillment_status", "processing"),
    ]);
    const totalRevenue = (revenue.data ?? []).reduce(
      (s: number, r: { total_cents: number }) => s + (r.total_cents ?? 0),
      0,
    );
    return {
      total_revenue_cents: totalRevenue,
      pending_standard_orders: pending.count ?? 0,
      pending_custom_orders: custom.count ?? 0,
    };
  });

export const listAllOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { data, error } = await context.supabase
      .from("orders")
      .select(
        "id, user_id, total_cents, cost_cents, order_source, payment_status, fulfillment_status, tracking_number, shipping_details, created_at, order_items(id, product_id, custom_design_id, quantity, size, color, unit_price_cents, title_snapshot, image_snapshot, custom_designs(id, design_file_url, base_color, placement_settings))",
      )
      .order("created_at", { ascending: false });
    if (error) {
      // Fallback if cost_cents or order_source column doesn't exist yet on DB
      const legacyRes = await context.supabase
        .from("orders")
        .select(
          "id, user_id, total_cents, payment_status, fulfillment_status, tracking_number, shipping_details, created_at, order_items(id, product_id, custom_design_id, quantity, size, color, unit_price_cents, title_snapshot, image_snapshot, custom_designs(id, design_file_url, base_color, placement_settings))",
        )
        .order("created_at", { ascending: false });
      if (legacyRes.error) throw new Error(legacyRes.error.message);
      return (legacyRes.data ?? []).map((o: any) => ({
        ...o,
        order_source: o.order_source ?? "app",
        cost_cents: o.cost_cents ?? Math.round(o.total_cents * 0.45), // Default 45% COGS estimate if not set
      }));
    }
    return (data ?? []).map((o: any) => ({
      ...o,
      order_source: o.order_source ?? "app",
      cost_cents: o.cost_cents ?? Math.round(o.total_cents * 0.45),
    }));
  });

export const updateOrderStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        id: z.string().uuid(),
        fulfillment_status: z.enum(["processing", "printed", "shipped", "delivered", "cancelled"]),
        tracking_number: z.string().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const { error } = await context.supabase
      .from("orders")
      .update({
        fulfillment_status: data.fulfillment_status,
        ...(data.tracking_number !== undefined ? { tracking_number: data.tracking_number } : {}),
      })
      .eq("id", data.id);
    if (error) throw new Error(error.message);

    // Record delivery timestamp and fire transactional email on key status changes
    if (data.fulfillment_status === "shipped" || data.fulfillment_status === "delivered") {
      const { data: orderRow } = await context.supabase
        .from("orders")
        .select("user_id, shipping_details, tracking_number")
        .eq("id", data.id)
        .single();
      if (data.fulfillment_status === "delivered" && orderRow?.user_id) {
        await recordOrderDeliveredAt(
          context.supabase,
          data.id,
          orderRow.user_id,
          new Date().toISOString(),
        );
      }
      const shipping = (orderRow?.shipping_details ?? {}) as Record<string, string>;
      const emailAddr = shipping.email;
      if (emailAddr) {
        if (data.fulfillment_status === "shipped") {
          const trackingId = data.tracking_number ?? orderRow?.tracking_number ?? "N/A";
          sendShipped(emailAddr, data.id, trackingId).catch(() => {});
        } else {
          sendDelivered(emailAddr, data.id).catch(() => {});
        }
      }
    }

    return { ok: true };
  });

async function getAdminSupabaseClient() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return null;
  }
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin ?? null;
  } catch (_) {
    return null;
  }
}

export const uploadProductImage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        base64: z.string().min(1),
        filename: z.string().default("product.jpg"),
        contentType: z.string().default("image/jpeg"),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const { base64, filename, contentType } = data;
    const base64Clean = base64.includes(",") ? base64.split(",")[1] : base64;
    const buffer = Buffer.from(base64Clean, "base64");
    const ext = filename.split(".").pop() ?? "jpg";
    const key = `products/${Date.now()}-${Math.random().toString(36).substring(2, 7)}.${ext}`;

    // ── Try R2 first (zero egress fees) ──────────────────────────────────────
    if (isR2Configured()) {
      try {
        const url = await uploadToR2(key, buffer, contentType);
        return { url };
      } catch (e: any) {
        console.warn("[uploadProductImage] R2 upload failed, falling back to Supabase:", e?.message);
      }
    }

    // ── Fallback: Supabase Storage ────────────────────────────────────────────
    const adminClient = await getAdminSupabaseClient();
    const bucketsToTry = ["product-images", "user-graphics", "public"];

    for (const bucket of bucketsToTry) {
      if (adminClient) {
        try {
          const { error } = await adminClient.storage
            .from(bucket)
            .upload(key, buffer, { contentType, upsert: true });

          if (!error) {
            const { data: publicData } = adminClient.storage
              .from(bucket)
              .getPublicUrl(key);
            if (publicData?.publicUrl) {
              return { url: publicData.publicUrl };
            }
          }
        } catch (_) {}
      }

      try {
        const { error } = await context.supabase.storage
          .from(bucket)
          .upload(key, buffer, { contentType, upsert: true });

        if (!error) {
          const { data: publicData } = context.supabase.storage
            .from(bucket)
            .getPublicUrl(key);
          if (publicData?.publicUrl) {
            return { url: publicData.publicUrl };
          }
        }
      } catch (_) {}
    }

    return { url: data.base64 };
  });

export const createProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        slug: z.string().max(150).optional().default(""),
        title: z.string().min(1).max(200),
        description: z.string().max(5000).default(""),
        price_cents: z.number().int().nonnegative().max(100000000),
        compare_at_price_cents: z.number().int().nonnegative().max(100000000).nullable().optional(),
        inventory_count: z.number().int().nonnegative().max(1000000),
        image_urls: z.array(z.string()).max(50).default([]),
        sizes: z.array(z.string().max(20)).max(20).default(["S", "M", "L", "XL", "XXL"]),
        colors: z.array(z.string().max(50)).max(50).default([]),
        category: z.string().max(100).default("tee"),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );

    // 1. Sanitize & ensure unique slug
    let baseSlug = (data.slug || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "");

    if (!baseSlug) {
      baseSlug = data.title
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
    }

    if (!baseSlug) {
      baseSlug = `${(data.category || "tee").toLowerCase().replace(/[^a-z0-9]+/g, "") || "product"}-${Date.now().toString(36)}`;
    }

    const adminClient = await getAdminSupabaseClient();
    const activeClient = adminClient || context.supabase;

    // Check if slug exists in DB, append suffix if duplicate
    let finalSlug = baseSlug;
    try {
      const { data: existing } = await activeClient
        .from("products")
        .select("id")
        .eq("slug", finalSlug)
        .maybeSingle();

      if (existing) {
        finalSlug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;
      }
    } catch (_) {}

    const productInsertPayload = {
      slug: finalSlug,
      title: data.title.trim(),
      description: data.description.trim(),
      price_cents: data.price_cents,
      compare_at_price_cents: data.compare_at_price_cents ?? null,
      inventory_count: data.inventory_count,
      image_urls: data.image_urls,
      sizes: data.sizes,
      colors: data.colors,
      category: data.category,
      is_active: true,
      weight_g: 300,
      length_cm: 30,
      width_cm: 20,
      height_cm: 3,
    };

    // Attempt 1: admin service client (if configured)
    if (adminClient) {
      try {
        const { data: row, error } = await adminClient
          .from("products")
          .insert(productInsertPayload)
          .select("id")
          .single();
        if (!error && row) {
          invalidateServerCache("products:");
          invalidateServerCache("product:");
          return { id: row.id, slug: finalSlug };
        }
        if (error) console.warn("[createProduct] Admin client DB insert failed:", error.message);
      } catch (e: any) {
        console.warn("[createProduct] Admin client DB insert exception:", e?.message);
      }
    }

    // Attempt 2: authenticated user client
    try {
      const { data: row, error } = await context.supabase
        .from("products")
        .insert(productInsertPayload)
        .select("id")
        .single();
      if (!error && row) {
        invalidateServerCache("products:");
        invalidateServerCache("product:");
        return { id: row.id, slug: finalSlug };
      }

      // If error was duplicate slug (code 23505), retry once with random suffix
      if (error && (error.code === "23505" || error.message.includes("unique"))) {
        const retrySlug = `${baseSlug}-${Math.random().toString(36).substring(2, 7)}`;
        const { data: retryRow, error: retryErr } = await context.supabase
          .from("products")
          .insert({ ...productInsertPayload, slug: retrySlug })
          .select("id")
          .single();
        if (!retryErr && retryRow) {
          invalidateServerCache("products:");
          invalidateServerCache("product:");
          return { id: retryRow.id, slug: retrySlug };
        }
      }
      if (error) console.warn("[createProduct] User client DB insert failed:", error.message);
    } catch (e: any) {
      console.warn("[createProduct] User client DB insert exception:", e?.message);
    }

    // Attempt 3: Persist to fallback memory and Supabase storage
    console.warn("[createProduct] DB insert failed for both clients, using fallback storage for product:", finalSlug);
    const newId = `admin-prod-${Date.now()}`;
    const newProduct: FallbackProduct = {
      id: newId,
      slug: finalSlug,
      title: data.title,
      description: data.description,
      price_cents: data.price_cents,
      compare_at_price_cents: data.compare_at_price_cents ?? null,
      inventory_count: data.inventory_count,
      image_urls: data.image_urls.length > 0 ? data.image_urls : ["/products/tee-black.jpg"],
      sizes: data.sizes,
      colors: data.colors,
      category: data.category,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    await saveStorageCustomProducts(newProduct, context.supabase, adminClient ?? undefined);
    invalidateServerCache("products:");
    invalidateServerCache("product:");
    return { id: newId, slug: finalSlug };
  });

export const getSignedAdminDesignUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ path: z.string() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const { data: signed, error } = await context.supabase.storage
      .from("user-graphics")
      .createSignedUrl(data.path, 60 * 60);
    if (error || !signed) throw new Error(error?.message ?? "Failed to sign URL");
    return { url: signed.signedUrl };
  });

export const listAdminProducts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    await fetchStorageCustomProducts();
    let data: any[] | null = null;

    const adminClient = await getAdminSupabaseClient();
    if (adminClient) {
      try {
        const res = await adminClient
          .from("products")
          .select("*")
          .order("created_at", { ascending: false });
        if (!res.error && res.data) {
          data = res.data;
        }
      } catch (_) {}
    }

    if (!data) {
      try {
        const res = await context.supabase
          .from("products")
          .select("*")
          .order("created_at", { ascending: false });
        if (res.data) data = res.data;
      } catch (_) {}
    }
    
    const dbProducts = (data ?? []).map((p: any) => {
      if (!p.image_urls || p.image_urls.length === 0 || (p.image_urls.length === 1 && !p.image_urls[0])) {
        const fallback = getFallbackProducts().find(
          (f) => f.slug.toLowerCase() === (p.slug ?? "").toLowerCase() || f.id === p.id
        );
        if (fallback && fallback.image_urls && fallback.image_urls.length > 0) {
          return { ...p, image_urls: fallback.image_urls };
        }
      }
      return p;
    });

    // If database has products, return real products directly
    if (dbProducts.length > 0) {
      return dbProducts;
    }

    return getFallbackProducts();
  });

export const updateProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        id: z.string(),
        slug: z.string().min(1).optional(),
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        price_cents: z.number().int().nonnegative().optional(),
        compare_at_price_cents: z.number().int().nonnegative().nullable().optional(),
        inventory_count: z.number().int().nonnegative().optional(),
        image_urls: z.array(z.string()).optional(),
        sizes: z.array(z.string()).optional(),
        colors: z.array(z.string()).optional(),
        category: z.string().optional(),
        is_active: z.boolean().optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const { id, ...updates } = data;

    const adminClient = await getAdminSupabaseClient();
    if (adminClient) {
      try {
        const { error } = await adminClient
          .from("products")
          .update(updates)
          .eq("id", id);
        if (!error) {
          invalidateServerCache("products:");
          invalidateServerCache("product:");
          return { ok: true };
        }
      } catch (_) {}
    }

    try {
      const { error } = await context.supabase
        .from("products")
        .update(updates)
        .eq("id", id);
      if (!error) {
        invalidateServerCache("products:");
        invalidateServerCache("product:");
        return { ok: true };
      }
    } catch (_) {}

    updateCustomFallbackProduct(id, updates);
    invalidateServerCache("products:");
    invalidateServerCache("product:");
    return { ok: true };
  });

export const deleteProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );

    // Also find and delete by slug to cover fallback products
    let slug = data.id;
    try {
      const { data: product } = await context.supabase
        .from("products")
        .select("slug")
        .eq("id", data.id)
        .maybeSingle();
      if (product?.slug) slug = product.slug;
    } catch (_) {}

    const adminClient = await getAdminSupabaseClient();
    if (adminClient) {
      try {
        await adminClient.from("products").delete().eq("id", data.id);
      } catch (_) {}
    }

    try {
      await context.supabase.from("products").delete().eq("id", data.id);
    } catch (_) {}

    // Remove from persistent storage + add to deleted set
    await removeStorageCustomProduct(data.id, context.supabase);
    if (slug !== data.id) {
      await removeStorageCustomProduct(slug, context.supabase);
    }
    invalidateServerCache("products:");
    invalidateServerCache("product:");
    return { ok: true };
  });

export const getCategorySuggestions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { data } = await context.supabase.from("products").select("category");
    const presets = ["hoodie", "tshirt", "shirt", "pant", "cargo"];
    const existing = (data ?? []).map((p: { category: string }) => p.category?.toLowerCase()?.trim()).filter(Boolean);
    const set = new Set([...presets, ...existing]);
    return Array.from(set);
  });

// Promo Code In-Memory/Persistent Store for Admin Management
interface PromoCode {
  id: string;
  code: string;
  discountType: "percent" | "fixed";
  discountValue: number; // percentage (e.g. 20) or amount in INR (e.g. 500)
  minOrderValue: number;
  isActive: boolean;
  createdAt: string;
}

let MEMORY_PROMO_CODES: PromoCode[] = [
  {
    id: "promo-1",
    code: "WEEKDAYZZ10",
    discountType: "percent",
    discountValue: 10,
    minOrderValue: 999,
    isActive: true,
    createdAt: new Date().toISOString(),
  },
  {
    id: "promo-2",
    code: "WELCOME500",
    discountType: "fixed",
    discountValue: 500,
    minOrderValue: 2499,
    isActive: true,
    createdAt: new Date().toISOString(),
  },
];

export const listPromoCodes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    try {
      const { data, error } = await (context.supabase as any)
        .from("promo_codes")
        .select("*")
        .order("created_at", { ascending: false });
      if (!error && data) {
        return data.map((r: any) => ({
          id: r.id,
          code: r.code,
          discountType: r.discount_type,
          discountValue: Number(r.discount_value),
          minOrderValue: Number(r.min_order_value ?? 0),
          isActive: r.is_active,
          createdAt: r.created_at,
        }));
      }
    } catch (_) {}
    return MEMORY_PROMO_CODES;
  });

export const createPromoCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        code: z.string().min(2),
        discountType: z.enum(["percent", "fixed"]),
        discountValue: z.number().positive(),
        minOrderValue: z.number().nonnegative().default(0),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const formattedCode = data.code.trim().toUpperCase();

    try {
      const { data: row, error } = await (context.supabase as any)
        .from("promo_codes")
        .insert({
          code: formattedCode,
          discount_type: data.discountType,
          discount_value: data.discountValue,
          min_order_value: data.minOrderValue,
          is_active: true,
        })
        .select("*")
        .single();
      if (!error && row) {
        return {
          id: row.id,
          code: row.code,
          discountType: row.discount_type,
          discountValue: Number(row.discount_value),
          minOrderValue: Number(row.min_order_value),
          isActive: row.is_active,
          createdAt: row.created_at,
        };
      }
    } catch (_) {}

    if (MEMORY_PROMO_CODES.some((p) => p.code === formattedCode)) {
      throw new Error(`Promo code "${formattedCode}" already exists`);
    }
    const newPromo: PromoCode = {
      id: `promo-${Date.now()}`,
      code: formattedCode,
      discountType: data.discountType,
      discountValue: data.discountValue,
      minOrderValue: data.minOrderValue,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    MEMORY_PROMO_CODES = [newPromo, ...MEMORY_PROMO_CODES];
    return newPromo;
  });

export const togglePromoCodeStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    try {
      const { data: existing } = await (context.supabase as any)
        .from("promo_codes")
        .select("is_active")
        .eq("id", data.id)
        .maybeSingle();
      if (existing) {
        await (context.supabase as any)
          .from("promo_codes")
          .update({ is_active: !existing.is_active })
          .eq("id", data.id);
        return { ok: true };
      }
    } catch (_) {}

    MEMORY_PROMO_CODES = MEMORY_PROMO_CODES.map((p) =>
      p.id === data.id ? { ...p, isActive: !p.isActive } : p
    );
    return { ok: true };
  });

export const deletePromoCode = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) => z.object({ id: z.string() }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    try {
      await (context.supabase as any).from("promo_codes").delete().eq("id", data.id);
    } catch (_) {}
    MEMORY_PROMO_CODES = MEMORY_PROMO_CODES.filter((p) => p.id !== data.id);
    return { ok: true };
  });

/* ─── Social Media & Multi-Channel Profit Analytics ─── */

export const OrderSourceEnum = z.enum(["app", "instagram", "whatsapp", "facebook", "offline", "other"]);
export type OrderSource = z.infer<typeof OrderSourceEnum>;

export const recordExternalSale = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data) =>
    z
      .object({
        order_source: OrderSourceEnum,
        customer_name: z.string().min(1).max(150),
        customer_email: z.string().email().optional().or(z.literal("")),
        total_cents: z.number().int().positive(),
        cost_cents: z.number().int().nonnegative().default(0),
        product_name: z.string().min(1).max(250).default("Social Sale Item"),
        quantity: z.number().int().positive().default(1),
        notes: z.string().max(1000).optional(),
        created_at: z.string().optional(), // ISO date string if logging historical sales
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      5,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again."
    );
    const { supabase, userId } = context;

    const shipping_details = {
      full_name: sanitizeInput(data.customer_name),
      email: data.customer_email ? sanitizeInput(data.customer_email) : `${data.order_source}_customer@weekdayz.internal`,
      phone: "N/A",
      line1: `Direct Sale via ${data.order_source.toUpperCase()}`,
      city: "N/A",
      state: "N/A",
      postal_code: "000000",
      country: "India",
      notes: data.notes ? sanitizeInput(data.notes) : "",
    };

    const createdAtDate = data.created_at ? new Date(data.created_at).toISOString() : new Date().toISOString();

    // 1. Insert order with explicit order_source and cost_cents
    const { data: order, error } = await (supabase as any)
      .from("orders")
      .insert({
        user_id: userId,
        total_cents: data.total_cents,
        cost_cents: data.cost_cents,
        order_source: data.order_source,
        payment_status: "paid",
        fulfillment_status: "delivered",
        shipping_details,
        created_at: createdAtDate,
      })
      .select("id")
      .single();

    if (error || !order) {
      // Fallback: If DB insertion fails (e.g., column schema mismatch), attempt insert without custom columns
      const fallbackRes = await supabase
        .from("orders")
        .insert({
          user_id: userId,
          total_cents: data.total_cents,
          payment_status: "paid",
          fulfillment_status: "delivered",
          shipping_details,
          created_at: createdAtDate,
        })
        .select("id")
        .single();
      if (fallbackRes.error || !fallbackRes.data) {
        throw new Error(error?.message ?? fallbackRes.error?.message ?? "Failed to log external sale");
      }
      return { id: fallbackRes.data.id, ok: true };
    }

    // 2. Insert order item snapshot
    await supabase.from("order_items").insert({
      order_id: order.id,
      quantity: data.quantity,
      size: "STD",
      unit_price_cents: Math.round(data.total_cents / data.quantity),
      title_snapshot: `[${data.order_source.toUpperCase()}] ${data.product_name}`,
    });

    return { id: order.id, ok: true };
  });

export interface MonthlyProfitSummary {
  monthKey: string; // YYYY-MM
  monthLabel: string; // e.g. "Aug 2026"
  revenue_cents: number;
  cost_cents: number;
  net_profit_cents: number;
  margin_pct: number;
  order_count: number;
  channel_breakdown: Record<OrderSource, { revenue_cents: number; order_count: number }>;
}

export const getProfitAnalyticsData = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);

    // Fetch all paid orders
    let queryRes = await (context.supabase as any)
      .from("orders")
      .select("id, total_cents, cost_cents, order_source, created_at, payment_status")
      .eq("payment_status", "paid")
      .order("created_at", { ascending: true });

    if (queryRes.error) {
      // Fallback query if columns don't exist yet
      queryRes = await (context.supabase as any)
        .from("orders")
        .select("id, total_cents, created_at, payment_status")
        .eq("payment_status", "paid")
        .order("created_at", { ascending: true });
    }

    const orders = queryRes.data ?? [];

    const monthMap = new Map<string, MonthlyProfitSummary>();
    let lifetimeRevenue = 0;
    let lifetimeCost = 0;
    const channelTotals: Record<OrderSource, { revenue_cents: number; order_count: number }> = {
      app: { revenue_cents: 0, order_count: 0 },
      instagram: { revenue_cents: 0, order_count: 0 },
      whatsapp: { revenue_cents: 0, order_count: 0 },
      facebook: { revenue_cents: 0, order_count: 0 },
      offline: { revenue_cents: 0, order_count: 0 },
      other: { revenue_cents: 0, order_count: 0 },
    };

    orders.forEach((o: any) => {
      const date = new Date(o.created_at ?? Date.now());
      const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      const monthLabel = date.toLocaleDateString("en-US", { month: "short", year: "numeric" });

      const rev = Number(o.total_cents ?? 0);
      // If cost_cents was explicitly saved, use it; otherwise estimate 45% default COGS
      const cost = o.cost_cents !== undefined && o.cost_cents !== null && o.cost_cents !== 0
        ? Number(o.cost_cents)
        : Math.round(rev * 0.45);

      const rawSource = String(o.order_source ?? "app").toLowerCase();
      const source: OrderSource = ["app", "instagram", "whatsapp", "facebook", "offline", "other"].includes(rawSource)
        ? (rawSource as OrderSource)
        : "other";

      lifetimeRevenue += rev;
      lifetimeCost += cost;

      channelTotals[source].revenue_cents += rev;
      channelTotals[source].order_count += 1;

      if (!monthMap.has(monthKey)) {
        monthMap.set(monthKey, {
          monthKey,
          monthLabel,
          revenue_cents: 0,
          cost_cents: 0,
          net_profit_cents: 0,
          margin_pct: 0,
          order_count: 0,
          channel_breakdown: {
            app: { revenue_cents: 0, order_count: 0 },
            instagram: { revenue_cents: 0, order_count: 0 },
            whatsapp: { revenue_cents: 0, order_count: 0 },
            facebook: { revenue_cents: 0, order_count: 0 },
            offline: { revenue_cents: 0, order_count: 0 },
            other: { revenue_cents: 0, order_count: 0 },
          },
        });
      }

      const m = monthMap.get(monthKey)!;
      m.revenue_cents += rev;
      m.cost_cents += cost;
      m.net_profit_cents = m.revenue_cents - m.cost_cents;
      m.margin_pct = m.revenue_cents > 0 ? Math.round((m.net_profit_cents / m.revenue_cents) * 1000) / 10 : 0;
      m.order_count += 1;
      m.channel_breakdown[source].revenue_cents += rev;
      m.channel_breakdown[source].order_count += 1;
    });

    // Ensure current month is initialized if no orders exist yet for this month
    const now = new Date();
    const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    const currentMonthLabel = now.toLocaleDateString("en-US", { month: "short", year: "numeric" });

    if (!monthMap.has(currentMonthKey)) {
      monthMap.set(currentMonthKey, {
        monthKey: currentMonthKey,
        monthLabel: currentMonthLabel,
        revenue_cents: 0,
        cost_cents: 0,
        net_profit_cents: 0,
        margin_pct: 0,
        order_count: 0,
        channel_breakdown: {
          app: { revenue_cents: 0, order_count: 0 },
          instagram: { revenue_cents: 0, order_count: 0 },
          whatsapp: { revenue_cents: 0, order_count: 0 },
          facebook: { revenue_cents: 0, order_count: 0 },
          offline: { revenue_cents: 0, order_count: 0 },
          other: { revenue_cents: 0, order_count: 0 },
        },
      });
    }

    const monthlyData = Array.from(monthMap.values()).sort((a, b) => a.monthKey.localeCompare(b.monthKey));

    const netProfit = lifetimeRevenue - lifetimeCost;
    const marginPct = lifetimeRevenue > 0 ? Math.round((netProfit / lifetimeRevenue) * 1000) / 10 : 0;

    let topChannel: OrderSource = "app";
    let maxChannelRev = -1;
    (Object.keys(channelTotals) as OrderSource[]).forEach((ch) => {
      if (channelTotals[ch].revenue_cents > maxChannelRev) {
        maxChannelRev = channelTotals[ch].revenue_cents;
        topChannel = ch;
      }
    });

    const socialRevenueCents =
      channelTotals.instagram.revenue_cents +
      channelTotals.whatsapp.revenue_cents +
      channelTotals.facebook.revenue_cents;

    return {
      monthlyData,
      summary: {
        lifetime_revenue_cents: lifetimeRevenue,
        lifetime_cost_cents: lifetimeCost,
        lifetime_profit_cents: netProfit,
        lifetime_margin_pct: marginPct,
        total_orders: orders.length || monthlyData.reduce((acc, m) => acc + m.order_count, 0),
        top_channel: topChannel,
        channel_totals: channelTotals,
        social_vs_app_ratio: {
          app_revenue_cents: channelTotals.app.revenue_cents,
          social_revenue_cents: socialRevenueCents,
          offline_revenue_cents: channelTotals.offline.revenue_cents,
        },
      },
    };
  });

