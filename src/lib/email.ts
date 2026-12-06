/**
 * Transactional email helpers.
 * If RESEND_API_KEY is set, emails are sent via Resend.
 * Otherwise they are logged to console (dev/CI mode).
 */

import { formatEstimatedDeliveryDate, getDtdcTrackingUrl } from "./shipping";
import { escapeHtml } from "./security";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

interface EmailPayload {
  to: string;
  subject: string;
  html: string;
}

async function sendEmail(payload: EmailPayload): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.log(`[email stub] To: ${payload.to} | Subject: ${payload.subject}`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: process.env.EMAIL_FROM ?? "Weekdayzz <no-reply@weekdayz.in>",
      to: payload.to,
      subject: payload.subject,
      html: payload.html,
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    console.error(`[email] Failed to send: ${body}`);
  }
}

function formatRupees(cents: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(cents / 100);
}

export const sendWelcomeEmail = createServerFn({ method: "POST" })
  .validator((data) => z.object({
    email: z.string().email().max(255),
    name: z.string().max(100).optional(),
  }).parse(data))
  .handler(async ({ data }) => {
    const safeName = escapeHtml(data.name?.trim() || "there");

    await sendEmail({
      to: data.email,
      subject: "Welcome to Weekdayzz 🔥",
      html: `
        <!DOCTYPE html>
        <html>
          <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
          </head>
          <body style="margin: 0; padding: 0; background-color: #f7f7f7; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #f7f7f7; padding: 40px 10px;">
              <tr>
                <td align="center">
                  <table width="600" border="0" cellpadding="0" cellspacing="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 20px rgba(0,0,0,0.06); border: 1px solid #eaeaea;">
                    <!-- Header -->
                    <tr>
                      <td style="background-color: #0A0A0A; padding: 32px 24px; text-align: center;">
                        <span style="font-size: 26px; font-weight: 900; letter-spacing: 0.2em; color: #ffffff; text-transform: uppercase;">WEEKDAYZZ</span>
                      </td>
                    </tr>

                    <!-- Body -->
                    <tr>
                      <td style="padding: 40px 36px 32px;">
                        <h1 style="margin: 0 0 16px; font-size: 24px; font-weight: 800; color: #111111; letter-spacing: -0.02em;">Welcome, ${safeName}!</h1>
                        <p style="margin: 0 0 20px; font-size: 15px; line-height: 1.6; color: #555555;">
                          Your Weekdayzz account is live. You now have full access to our limited streetwear drops, custom Creator Studio, and order tracking.
                        </p>

                        <!-- Highlights Box -->
                        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #fafafa; border-radius: 8px; border: 1px solid #eeeeee; margin-bottom: 28px;">
                          <tr>
                            <td style="padding: 20px;">
                              <div style="font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #111; margin-bottom: 8px;">What you can do:</div>
                              <ul style="margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.7; color: #444;">
                                <li><strong>Creator Studio:</strong> Design custom tees with custom text and uploads.</li>
                                <li><strong>Exclusive Drops:</strong> Access heavyweight tees with high-density and puff prints.</li>
                                <li><strong>Fast Shipping:</strong> Track your deliveries straight to your door via DTDC.</li>
                              </ul>
                            </td>
                          </tr>
                        </table>

                        <!-- CTA Buttons -->
                        <table width="100%" border="0" cellpadding="0" cellspacing="0">
                          <tr>
                            <td align="center" style="padding-bottom: 12px;">
                              <a href="${process.env.VITE_SITE_URL ?? "https://weekdayzz.in"}/create" style="display: inline-block; background-color: #0A0A0A; color: #ffffff; text-decoration: none; font-size: 13px; font-weight: 800; letter-spacing: 0.1em; text-transform: uppercase; padding: 15px 32px; border-radius: 6px;">Design in Studio &rarr;</a>
                            </td>
                          </tr>
                          <tr>
                            <td align="center">
                              <a href="${process.env.VITE_SITE_URL ?? "https://weekdayzz.in"}" style="display: inline-block; color: #666666; text-decoration: underline; font-size: 13px; font-weight: 600; padding: 6px;">Explore Latest Drops</a>
                            </td>
                          </tr>
                        </table>
                      </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                      <td style="background-color: #fafafa; border-top: 1px solid #eeeeee; padding: 24px 36px; text-align: center;">
                        <p style="margin: 0 0 6px; font-size: 12px; font-weight: 600; color: #777777; letter-spacing: 0.05em; text-transform: uppercase;">Weekdayzz · Built for the always-online generation</p>
                        <p style="margin: 0; font-size: 11px; color: #aaaaaa;">&copy; ${new Date().getFullYear()} Weekdayzz. All rights reserved.</p>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </body>
        </html>
      `,
    });

    return { sent: true };
  });

export async function sendOrderConfirmation(
  to: string,
  orderId: string,
  totalCents: number,
  estimatedDeliveryDate?: string
): Promise<void> {
  const deliveryStatus = estimatedDeliveryDate
    ? formatEstimatedDeliveryDate(estimatedDeliveryDate)
    : "Arrives in 3–5 business days";

  const safeOrderId = escapeHtml(orderId.slice(0, 8).toUpperCase());
  const safeDeliveryStatus = escapeHtml(deliveryStatus);
  const trackOrderUrl = `${process.env.VITE_SITE_URL ?? "https://weekdayzz.in"}/account?tab=orders`;

  await sendEmail({
    to,
    subject: `Order Confirmed ✅ — #${safeOrderId} | Weekdayzz`,
    html: `
      <!DOCTYPE html>
      <html>
        <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="margin:0;padding:0;background:#f4f4f4;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif">
          <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f4;padding:32px 0">
            <tr><td align="center">
              <table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08)">
                
                <!-- Header -->
                <tr><td style="background:#111111;padding:28px 40px;text-align:center">
                  <p style="margin:0;font-size:22px;font-weight:900;letter-spacing:0.15em;color:#ffffff;text-transform:uppercase">WEEKDAYZZ</p>
                  <p style="margin:6px 0 0;font-size:11px;color:#aaaaaa;letter-spacing:0.2em;text-transform:uppercase">Built for the always-online generation</p>
                </td></tr>

                <!-- Hero Banner -->
                <tr><td style="background:#111111;padding:0 40px 28px;text-align:center">
                  <p style="margin:0;font-size:38px">✅</p>
                  <h1 style="margin:8px 0 4px;font-size:26px;font-weight:900;color:#ffffff;letter-spacing:-0.5px">Order Confirmed!</h1>
                  <p style="margin:0;font-size:14px;color:#aaaaaa">We've received your order and are getting it ready.</p>
                </td></tr>

                <!-- Order Summary -->
                <tr><td style="padding:32px 40px">
                  <table width="100%" cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="padding:16px;background:#f9f9f9;border:1px solid #eeeeee;border-radius:6px">
                        <table width="100%" cellpadding="0" cellspacing="0">
                          <tr>
                            <td style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:0.1em;font-weight:600">Order ID</td>
                            <td align="right" style="font-size:15px;font-weight:900;color:#111;letter-spacing:0.05em">#${safeOrderId}</td>
                          </tr>
                          <tr><td colspan="2" style="height:10px"></td></tr>
                          <tr>
                            <td style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:0.1em;font-weight:600">Amount Paid</td>
                            <td align="right" style="font-size:15px;font-weight:900;color:#111">${formatRupees(totalCents)}</td>
                          </tr>
                          <tr><td colspan="2" style="height:10px"></td></tr>
                          <tr>
                            <td style="font-size:12px;color:#888;text-transform:uppercase;letter-spacing:0.1em;font-weight:600">Delivery</td>
                            <td align="right" style="font-size:13px;font-weight:700;color:#16a34a">${safeDeliveryStatus}</td>
                          </tr>
                        </table>
                      </td>
                    </tr>
                  </table>
                </td></tr>

                <!-- Track Your Order Button -->
                <tr><td style="padding:0 40px 32px;text-align:center">
                  <p style="margin:0 0 16px;font-size:14px;color:#555">You'll receive another email when your order ships with a tracking link. Until then, you can track status from your account.</p>
                  <a href="${trackOrderUrl}" target="_blank" style="display:inline-block;background:#111111;color:#ffffff;text-decoration:none;font-size:13px;font-weight:900;letter-spacing:0.12em;text-transform:uppercase;padding:14px 36px;border-radius:4px">
                    Track Your Order →
                  </a>
                </td></tr>

                <!-- Divider -->
                <tr><td style="padding:0 40px"><hr style="border:none;border-top:1px solid #eeeeee;margin:0"></td></tr>

                <!-- Footer -->
                <tr><td style="padding:24px 40px;text-align:center">
                  <p style="margin:0 0 6px;font-size:12px;color:#888">Questions? Reply to this email or reach us at <a href="mailto:support@weekdayzz.in" style="color:#111;font-weight:600">support@weekdayzz.in</a></p>
                  <p style="margin:0;font-size:11px;color:#aaa">© ${new Date().getFullYear()} Weekdayzz · Lucknow, India</p>
                </td></tr>

              </table>
            </td></tr>
          </table>
        </body>
      </html>
    `,
  });
}


export async function sendShipped(
  to: string,
  orderId: string,
  trackingId: string
): Promise<void> {
  const safeOrderId = escapeHtml(orderId.slice(0, 8).toUpperCase());
  const safeTrackingId = escapeHtml(trackingId);
  const trackingUrl = getDtdcTrackingUrl(trackingId);

  await sendEmail({
    to,
    subject: `Your order shipped — Track #${safeTrackingId}`,
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h1 style="font-size:28px;margin-bottom:8px">It's on its way 📦</h1>
        <p>Order <strong>#${safeOrderId}</strong> has shipped via DTDC Express.</p>
        <p>Tracking ID: <strong>${safeTrackingId}</strong></p>
        <p style="margin:16px 0;">
          <a href="${trackingUrl}" target="_blank" style="background-color:#000;color:#fff;padding:12px 24px;text-decoration:none;font-weight:bold;display:inline-block;">Track on DTDC</a>
        </p>
        <p style="color:#888">Should arrive in 5–7 business days.</p>
        <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
        <p style="font-size:12px;color:#888">Weekdayzz · Built for the always-online generation</p>
      </div>
    `,
  });
}

export async function sendDelivered(
  to: string,
  orderId: string
): Promise<void> {
  const safeOrderId = escapeHtml(orderId.slice(0, 8).toUpperCase());
  const accountUrl = `${process.env.VITE_SITE_URL ?? "https://weekdayzz.in"}/account?tab=orders`;
  await sendEmail({
    to,
    subject: `Delivered! Order #${safeOrderId}`,
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h1 style="font-size:28px;margin-bottom:8px">Delivered 🎉</h1>
        <p>Order <strong>#${safeOrderId}</strong> has been delivered. Hope you love it!</p>
        <p>Drop a review — it means the world to us.</p>
        <p style="margin-top:16px;padding:12px;background:#f9f9f9;border:1px solid #eee;font-size:13px;color:#444;">
          <strong>3-Day Exchange Policy:</strong> Need a different size or spotted a print issue? You can request an exchange within <strong>3 days of delivery</strong> from <a href="${accountUrl}" style="color:#111;font-weight:bold;">Your Account → Orders</a>.
        </p>
        <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
        <p style="font-size:12px;color:#888">Weekdayzz · Built for the always-online generation</p>
      </div>
    `,
  });
}

export async function sendExchangeRequested(
  to: string,
  orderId: string,
  reason: string,
  requestedSize: string
): Promise<void> {
  const safeOrderId = escapeHtml(orderId.slice(0, 8).toUpperCase());
  const safeReason = escapeHtml(reason);
  const safeSize = escapeHtml(requestedSize);
  const accountUrl = `${process.env.VITE_SITE_URL ?? "https://weekdayzz.in"}/account?tab=orders`;

  await sendEmail({
    to,
    subject: `Exchange Request Received — Order #${safeOrderId} | Weekdayzz`,
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h1 style="font-size:24px;margin-bottom:8px">3-Day Exchange Request Received</h1>
        <p>We've received your exchange request for order <strong>#${safeOrderId}</strong>.</p>
        <p style="font-size:14px;color:#444;">
          <strong>Reason:</strong> ${safeReason}<br/>
          <strong>Requested Size:</strong> ${safeSize}
        </p>
        <p style="font-size:13px;color:#666;">Our team will review your request and schedule pickup shortly. You can track your exchange status anytime under <a href="${accountUrl}" style="color:#111;font-weight:bold;">Your Account → Orders</a>.</p>
        <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
        <p style="font-size:12px;color:#888">Weekdayzz · 3-Day Exchange Policy</p>
      </div>
    `,
  });
}

export async function sendExchangeStatusUpdate(
  to: string,
  orderId: string,
  status: string,
  adminNote?: string,
  trackingId?: string | null
): Promise<void> {
  const safeOrderId = escapeHtml(orderId.slice(0, 8).toUpperCase());
  const safeStatus = escapeHtml(status.replace(/_/g, " ").toUpperCase());
  const safeNote = adminNote ? escapeHtml(adminNote) : "";
  const safeTracking = trackingId ? escapeHtml(trackingId) : "";

  await sendEmail({
    to,
    subject: `Exchange Update (${safeStatus}) — Order #${safeOrderId} | Weekdayzz`,
    html: `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h1 style="font-size:24px;margin-bottom:8px">Exchange Status: ${safeStatus}</h1>
        <p>Your 3-day exchange request for order <strong>#${safeOrderId}</strong> has been updated to <strong>${safeStatus}</strong>.</p>
        ${safeTracking ? `<p><strong>Exchange Tracking ID:</strong> ${safeTracking}</p>` : ""}
        ${safeNote ? `<p style="padding:12px;background:#f9f9f9;border:1px solid #eee;font-size:13px;color:#444;"><strong>Note from team:</strong> ${safeNote}</p>` : ""}
        <hr style="border:none;border-top:1px solid #eee;margin:24px 0">
        <p style="font-size:12px;color:#888">Weekdayzz · 3-Day Exchange Policy</p>
      </div>
    `,
  });
}
