import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { checkRateLimit } from "./rate-limiter";
import { sanitizeInput } from "./security";
import { sendExchangeRequested, sendExchangeStatusUpdate } from "./email";
import {
  EXCHANGE_REASONS,
  EXCHANGE_STATUSES,
  getExchangeEligibility,
  type ExchangeRequestRecord,
  type ExchangeStatus,
} from "./exchange-policy";

const ADMIN_EMAILS = [
  "burmanharsh886@gmail.com",
  "weekdayzz01@gmail.com",
  "krishnasingh15kks@gmail.com",
];

const PRIVATE_BUCKET = "user-graphics";

async function getAdminClient() {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin ?? null;
  } catch {
    return null;
  }
}

async function assertAdmin(ctx: { supabase: any; userId: string; claims?: any }) {
  const email = (ctx.claims?.email || "").trim().toLowerCase();
  if (email && ADMIN_EMAILS.some((ae) => ae.toLowerCase() === email)) return;

  try {
    const { data } = await ctx.supabase.auth.getUser();
    const userEmail = (data?.user?.email || "").trim().toLowerCase();
    if (userEmail && ADMIN_EMAILS.some((ae) => ae.toLowerCase() === userEmail)) return;
  } catch {}

  const { data: roleRow } = await ctx.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", ctx.userId)
    .eq("role", "admin")
    .maybeSingle();

  if (!roleRow) throw new Error("Forbidden: Admin access required");
}

function isMissingRelationError(err: any): boolean {
  const msg = String(err?.message ?? "");
  return (
    err?.code === "42P01" ||
    err?.code === "PGRST205" ||
    err?.code === "42703" ||
    err?.code === "PGRST204" ||
    /does not exist|could not find the (table|column)/i.test(msg)
  );
}

async function readUserJson<T>(client: any, path: string, fallback: T): Promise<T> {
  try {
    const { data, error } = await client.storage.from(PRIVATE_BUCKET).download(path);
    if (error || !data) return fallback;
    const text = await data.text();
    const parsed = JSON.parse(text);
    return parsed as T;
  } catch {
    return fallback;
  }
}

async function writeUserJson(client: any, path: string, value: unknown): Promise<void> {
  const buffer = Buffer.from(JSON.stringify(value, null, 2), "utf-8");
  const { error } = await client.storage
    .from(PRIVATE_BUCKET)
    .upload(path, buffer, { upsert: true, contentType: "application/json" });
  if (error) {
    throw new Error(error.message);
  }
}

/**
 * Records delivery timestamp for an order (used by admin status updates).
 */
export async function recordOrderDeliveredAt(
  supabase: any,
  orderId: string,
  userId: string,
  deliveredAtIso: string,
): Promise<void> {
  const adminClient = await getAdminClient();
  const writer = adminClient ?? supabase;

  try {
    const { error } = await (writer as any)
      .from("orders")
      .update({ delivered_at: deliveredAtIso })
      .eq("id", orderId);
    if (!error) return;
    if (!isMissingRelationError(error)) {
      console.warn("[recordOrderDeliveredAt] DB update warning:", error.message);
    }
  } catch {}

  // Fallback: persist delivery timestamp in private user-graphics folder
  try {
    const path = `${userId}/delivered-dates.json`;
    const map = await readUserJson<Record<string, string>>(writer, path, {});
    map[orderId] = deliveredAtIso;
    await writeUserJson(writer, path, map);
  } catch (e: any) {
    console.warn("[recordOrderDeliveredAt] Storage fallback warning:", e?.message);
  }
}

/**
 * Loads fallback delivery timestamps map for a user.
 */
export async function getUserDeliveredDatesMap(
  supabase: any,
  userId: string,
): Promise<Record<string, string>> {
  const adminClient = await getAdminClient();
  return readUserJson<Record<string, string>>(
    adminClient ?? supabase,
    `${userId}/delivered-dates.json`,
    {},
  );
}

export const myExchangeRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const adminClient = await getAdminClient();
    const reader = adminClient ?? context.supabase;

    try {
      const { data, error } = await (reader as any)
        .from("exchange_requests")
        .select("*")
        .eq("user_id", context.userId)
        .order("created_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        return data as ExchangeRequestRecord[];
      }
      if (error && !isMissingRelationError(error)) {
        throw new Error(error.message);
      }
    } catch (e: any) {
      if (!isMissingRelationError(e)) {
        console.warn("[myExchangeRequests] DB read warning:", e?.message);
      }
    }

    return readUserJson<ExchangeRequestRecord[]>(
      reader,
      `${context.userId}/exchange-requests.json`,
      [],
    );
  });

export const requestOrderExchange = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data) =>
    z
      .object({
        order_id: z.string().uuid(),
        item_id: z.string().uuid().optional(),
        reason: z.enum(EXCHANGE_REASONS),
        requested_size: z.string().min(1).max(20),
        requested_color: z.string().max(50).optional(),
        notes: z.string().max(500).optional().default(""),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;

    checkRateLimit(
      `exchange_req_${userId}`,
      5,
      60 * 60 * 1000,
      "Too many exchange requests. Please try again later.",
    );

    const adminClient = await getAdminClient();
    const reader = adminClient ?? supabase;

    // 1. Load order (with fallback if delivered_at column is not migrated yet)
    let orderRow: any = null;
    const withDelivered = await (reader as any)
      .from("orders")
      .select(
        "id, user_id, fulfillment_status, created_at, delivered_at, shipping_details, order_items(id, title_snapshot, size, color)",
      )
      .eq("id", data.order_id)
      .eq("user_id", userId)
      .maybeSingle();

    if (withDelivered.error && isMissingRelationError(withDelivered.error)) {
      const legacy = await reader
        .from("orders")
        .select(
          "id, user_id, fulfillment_status, created_at, shipping_details, order_items(id, title_snapshot, size, color)",
        )
        .eq("id", data.order_id)
        .eq("user_id", userId)
        .maybeSingle();
      if (legacy.error) throw new Error(legacy.error.message);
      orderRow = legacy.data;
    } else if (withDelivered.error) {
      throw new Error(withDelivered.error.message);
    } else {
      orderRow = withDelivered.data;
    }

    if (!orderRow) {
      throw new Error("Order not found.");
    }

    // Resolve delivered_at from DB or private storage fallback
    let deliveredAt: string | null = orderRow.delivered_at ?? null;
    if (!deliveredAt && orderRow.fulfillment_status === "delivered") {
      const datesMap = await getUserDeliveredDatesMap(reader, userId);
      deliveredAt = datesMap[orderRow.id] ?? null;
    }

    // Check existing exchange requests for this order
    let existingList: ExchangeRequestRecord[] = [];
    let useStorageFallback = false;

    try {
      const { data: rows, error } = await (reader as any)
        .from("exchange_requests")
        .select("*")
        .eq("order_id", data.order_id);
      if (error) {
        if (isMissingRelationError(error)) {
          useStorageFallback = true;
        } else {
          throw new Error(error.message);
        }
      } else {
        existingList = (rows ?? []) as ExchangeRequestRecord[];
      }
    } catch (e: any) {
      if (isMissingRelationError(e)) {
        useStorageFallback = true;
      } else {
        throw e;
      }
    }

    if (useStorageFallback) {
      existingList = await readUserJson<ExchangeRequestRecord[]>(
        reader,
        `${userId}/exchange-requests.json`,
        [],
      );
    }

    const existing = existingList.find((r) => r.order_id === data.order_id) ?? null;
    const eligibility = getExchangeEligibility(
      {
        fulfillment_status: orderRow.fulfillment_status,
        delivered_at: deliveredAt,
        created_at: orderRow.created_at,
      },
      existing,
    );

    if (!eligibility.eligible) {
      throw new Error(eligibility.reason ?? "This order is not eligible for a 3-day exchange.");
    }

    const orderItems = (orderRow.order_items ?? []) as any[];
    const selectedItem =
      (data.item_id ? orderItems.find((i) => i.id === data.item_id) : null) ?? orderItems[0];

    const nowIso = new Date().toISOString();
    const record: ExchangeRequestRecord = {
      id: crypto.randomUUID(),
      order_id: data.order_id,
      user_id: userId,
      item_id: selectedItem?.id ?? null,
      item_title: selectedItem?.title_snapshot || "Order Item",
      current_size: selectedItem?.size || "",
      requested_size: sanitizeInput(data.requested_size),
      requested_color: data.requested_color ? sanitizeInput(data.requested_color) : null,
      reason: data.reason,
      notes: sanitizeInput(data.notes ?? ""),
      status: "requested",
      admin_note: "",
      exchange_tracking_number: null,
      delivered_at: eligibility.deliveredAt,
      created_at: nowIso,
      updated_at: nowIso,
    };

    if (!useStorageFallback) {
      const { data: inserted, error: insertErr } = await (reader as any)
        .from("exchange_requests")
        .insert({
          id: record.id,
          order_id: record.order_id,
          user_id: record.user_id,
          item_id: record.item_id,
          item_title: record.item_title,
          current_size: record.current_size,
          requested_size: record.requested_size,
          requested_color: record.requested_color,
          reason: record.reason,
          notes: record.notes,
          status: record.status,
          admin_note: record.admin_note,
          delivered_at: record.delivered_at,
        })
        .select("*")
        .single();

      if (insertErr) {
        if (isMissingRelationError(insertErr)) {
          useStorageFallback = true;
        } else {
          throw new Error(insertErr.message);
        }
      } else if (inserted) {
        Object.assign(record, inserted);
      }
    }

    if (useStorageFallback) {
      const nextList = [record, ...existingList];
      await writeUserJson(supabase, `${userId}/exchange-requests.json`, nextList);
    }

    // Send confirmation email (non-blocking)
    const shipping = (orderRow.shipping_details ?? {}) as Record<string, string>;
    if (shipping.email) {
      sendExchangeRequested(
        shipping.email,
        data.order_id,
        record.reason,
        record.requested_size,
      ).catch(() => {});
    }

    return record;
  });

export const listAdminExchangeRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const adminClient = await getAdminClient();
    const reader = adminClient ?? context.supabase;

    try {
      const { data, error } = await (reader as any)
        .from("exchange_requests")
        .select("*")
        .order("created_at", { ascending: false });
      if (!error && Array.isArray(data)) {
        return data as ExchangeRequestRecord[];
      }
      if (error && !isMissingRelationError(error)) {
        throw new Error(error.message);
      }
    } catch (e: any) {
      if (!isMissingRelationError(e)) {
        console.warn("[listAdminExchangeRequests] DB warning:", e?.message);
      }
    }

    // Fallback: gather exchange-requests.json files across user folders in private bucket
    const { data: orders } = await reader.from("orders").select("user_id");
    const userIds = Array.from(
      new Set((orders ?? []).map((o: any) => o.user_id).filter(Boolean)),
    ) as string[];

    const results = await Promise.all(
      userIds.map((uid) =>
        readUserJson<ExchangeRequestRecord[]>(reader, `${uid}/exchange-requests.json`, []),
      ),
    );

    return results
      .flat()
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  });

export const updateExchangeRequestStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data) =>
    z
      .object({
        id: z.string().uuid(),
        user_id: z.string().uuid(),
        order_id: z.string().uuid(),
        status: z.enum(EXCHANGE_STATUSES),
        admin_note: z.string().max(500).optional(),
        exchange_tracking_number: z.string().max(100).optional(),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    checkRateLimit(
      `admin_action_${context.userId}`,
      20,
      60 * 1000,
      "Too many administrative actions. Please wait a minute before trying again.",
    );

    const adminClient = await getAdminClient();
    const writer = adminClient ?? context.supabase;
    const nowIso = new Date().toISOString();
    const cleanNote = data.admin_note !== undefined ? sanitizeInput(data.admin_note) : undefined;
    const cleanTracking =
      data.exchange_tracking_number !== undefined
        ? sanitizeInput(data.exchange_tracking_number)
        : undefined;

    let updatedInDb = false;
    try {
      const { error } = await (writer as any)
        .from("exchange_requests")
        .update({
          status: data.status as ExchangeStatus,
          ...(cleanNote !== undefined ? { admin_note: cleanNote } : {}),
          ...(cleanTracking !== undefined ? { exchange_tracking_number: cleanTracking } : {}),
          updated_at: nowIso,
        })
        .eq("id", data.id);

      if (!error) {
        updatedInDb = true;
      } else if (!isMissingRelationError(error)) {
        throw new Error(error.message);
      }
    } catch (e: any) {
      if (!isMissingRelationError(e)) throw e;
    }

    if (!updatedInDb) {
      const path = `${data.user_id}/exchange-requests.json`;
      const list = await readUserJson<ExchangeRequestRecord[]>(writer, path, []);
      const next = list.map((r) =>
        r.id === data.id
          ? {
              ...r,
              status: data.status,
              admin_note: cleanNote !== undefined ? cleanNote : r.admin_note,
              exchange_tracking_number:
                cleanTracking !== undefined ? cleanTracking : r.exchange_tracking_number,
              updated_at: nowIso,
            }
          : r,
      );
      await writeUserJson(writer, path, next);
    }

    // Notify customer by email (non-blocking)
    try {
      const { data: orderRow } = await writer
        .from("orders")
        .select("shipping_details")
        .eq("id", data.order_id)
        .maybeSingle();
      const shipping = (orderRow?.shipping_details ?? {}) as Record<string, string>;
      if (shipping.email) {
        sendExchangeStatusUpdate(
          shipping.email,
          data.order_id,
          data.status,
          cleanNote,
          cleanTracking,
        ).catch(() => {});
      }
    } catch {}

    return { ok: true };
  });
