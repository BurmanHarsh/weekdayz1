import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { isMaintenanceMode, renderMaintenancePage } from "./lib/maintenance";
import { verifyWebhookSignature } from "./lib/razorpay.functions";
import { internalPlaceOrder } from "./lib/orders.functions";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://checkout.razorpay.com https://*.razorpay.com https://va.vercel-scripts.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https: *.supabase.co *.razorpay.com *.unsplash.com; connect-src 'self' https: *.supabase.co *.razorpay.com api.razorpay.com lumberjack.razorpay.com *.resend.com nominatim.openstreetmap.org; frame-src 'self' https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com;",
  "X-Frame-Options": "SAMEORIGIN",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

const PUBLIC_CACHEABLE_PATH_PREFIXES = [
  "/shop",
  "/collections/",
  "/product/",
  "/bulk-orders",
  "/privacy",
  "/terms",
  "/refunds",
  "/shipping-policy",
];

function isPublicCacheablePage(pathname: string): boolean {
  if (pathname === "/") return true;
  return PUBLIC_CACHEABLE_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

async function applySecurityHeaders(
  response: Response,
  request?: Request,
  pathname?: string,
): Promise<Response> {
  const newHeaders = new Headers(response.headers);
  Object.entries(SECURITY_HEADERS).forEach(([key, value]) => {
    newHeaders.set(key, value);
  });

  if (
    request?.method === "GET" &&
    response.status === 200 &&
    pathname &&
    isPublicCacheablePage(pathname) &&
    !newHeaders.has("Set-Cookie") &&
    (newHeaders.get("content-type") ?? "").includes("text/html")
  ) {
    newHeaders.set(
      "Cache-Control",
      "public, max-age=60, s-maxage=300, stale-while-revalidate=600",
    );
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders,
  });
}

async function handleRazorpayWebhook(request: Request): Promise<Response> {
  try {
    const signature = request.headers.get("X-Razorpay-Signature");
    if (!signature) {
      return new Response("Missing signature", { status: 400 });
    }

    const body = await request.text();
    if (!verifyWebhookSignature(body, signature)) {
      return new Response("Invalid signature", { status: 400 });
    }

    const payload = JSON.parse(body);

    // Always return 200 for events we don't handle — Razorpay retries on non-2xx.
    if (payload.event !== "payment.captured") {
      return new Response("Event acknowledged", { status: 200 });
    }

    const notes = payload.payload?.payment?.entity?.notes;
    if (!notes?.userId || !notes?.orderData) {
      console.error("Webhook: payment.captured missing userId/orderData in notes", { notes });
      return new Response("Missing order notes", { status: 200 }); // 200 so Razorpay doesn't retry indefinitely
    }

    if (!supabaseAdmin.from) {
      console.error("Webhook: supabaseAdmin is not initialized — SUPABASE_SERVICE_ROLE_KEY may be missing");
      return new Response("Internal Server Error", { status: 500 });
    }

    const userId = notes.userId;
    const orderData = JSON.parse(notes.orderData);

    await internalPlaceOrder(supabaseAdmin, userId, orderData);

    return new Response("Webhook processed", { status: 200 });
  } catch (error) {
    console.error("Webhook error:", error);
    return new Response("Internal Server Error", { status: 500 });
  }
}

async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const MAINTENANCE_PASSTHROUGH_PREFIXES = [
  "/assets/",
  "/products/",
  "/models/",
  "/_vercel/",
];

const MAINTENANCE_PASSTHROUGH_PATHS = new Set([
  "/logo.png",
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
]);

function isMaintenanceAsset(pathname: string): boolean {
  if (MAINTENANCE_PASSTHROUGH_PATHS.has(pathname)) return true;
  return MAINTENANCE_PASSTHROUGH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    const url = new URL(request.url);
    if (url.pathname === "/api/razorpay-webhook") {
      return await handleRazorpayWebhook(request);
    }

    if (isMaintenanceMode() && !isMaintenanceAsset(url.pathname)) {
      if (url.pathname.startsWith("/_serverFn")) {
        return await applySecurityHeaders(
          new Response(JSON.stringify({ error: "Site is currently under maintenance." }), {
            status: 503,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "retry-after": "3600",
              "cache-control": "no-store",
            },
          }),
        );
      }

      return await applySecurityHeaders(
        new Response(renderMaintenancePage(), {
          status: 503,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "retry-after": "3600",
            "cache-control": "no-store",
          },
        }),
      );
    }

    try {
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      const normalizedResponse = await normalizeCatastrophicSsrResponse(response);
      return await applySecurityHeaders(normalizedResponse, request, url.pathname);
    } catch (error) {
      console.error(error);
      return await applySecurityHeaders(new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      }));
    }
  },
};
