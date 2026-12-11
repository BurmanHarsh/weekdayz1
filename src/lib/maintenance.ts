const DEFAULT_MAINTENANCE_MODE = false;

/**
 * Returns whether site-wide maintenance mode is currently active.
 * Toggle via `MAINTENANCE_MODE` / `VITE_MAINTENANCE_MODE` ("true" | "false")
 * or by updating `DEFAULT_MAINTENANCE_MODE`.
 */
export function isMaintenanceMode(): boolean {
  const serverFlag =
    typeof process !== "undefined" ? process.env?.MAINTENANCE_MODE : undefined;
  const clientFlag =
    typeof import.meta !== "undefined"
      ? (import.meta as any).env?.VITE_MAINTENANCE_MODE
      : undefined;

  const raw = serverFlag ?? clientFlag;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return false;
}

export function renderMaintenancePage(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>WEEKDAYZZ — Under Maintenance</title>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 1.5rem;
        background: #FAF8F5;
        color: #1a1a1a;
        font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .card {
        width: 100%;
        max-width: 34rem;
        background: #ffffff;
        border: 1px solid #e4e4e2;
        padding: 2.5rem 2rem;
        text-align: center;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.04);
      }
      .logo {
        height: 3.5rem;
        width: auto;
        margin: 0 auto 1.25rem;
        display: block;
      }
      .badge {
        display: inline-block;
        border: 1px solid #1a1a1a;
        padding: 0.25rem 0.75rem;
        font-size: 0.6875rem;
        font-weight: 800;
        letter-spacing: 0.2em;
        text-transform: uppercase;
        margin-bottom: 1.25rem;
      }
      h1 {
        margin: 0 0 0.75rem;
        font-size: clamp(1.75rem, 4vw, 2.35rem);
        font-weight: 900;
        letter-spacing: -0.03em;
        line-height: 1.05;
        text-transform: uppercase;
      }
      p {
        margin: 0 auto 1.75rem;
        max-width: 26rem;
        color: #6b6b6b;
        font-size: 0.9375rem;
        line-height: 1.6;
      }
      .info {
        border-top: 1px solid #e4e4e2;
        padding-top: 1.5rem;
        font-size: 0.8125rem;
        color: #6b6b6b;
      }
      .actions {
        display: flex;
        gap: 0.75rem;
        justify-content: center;
        flex-wrap: wrap;
        margin-top: 1.25rem;
      }
      a {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 0.75rem 1.25rem;
        font-size: 0.75rem;
        font-weight: 700;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        text-decoration: none;
        border: 1px solid #1a1a1a;
      }
      .primary {
        background: #1a1a1a;
        color: #ffffff;
      }
      .secondary {
        background: #ffffff;
        color: #1a1a1a;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <img src="/logo.png" alt="WEEKDAYZZ" class="logo" />
      <div class="badge">Scheduled Maintenance</div>
      <h1>We'll Be Right Back</h1>
      <p>
        WEEKDAYZZ is currently undergoing scheduled maintenance and upgrades.
        We'll be back online shortly with faster browsing and fresh drops.
      </p>
      <div class="info">
        Need help with an existing order or bulk inquiry? Reach out to our team:
        <div class="actions">
          <a class="primary" href="mailto:weekdayzz01@gmail.com">Email Support</a>
          <a class="secondary" href="tel:+919236150810">+91 92361 50810</a>
        </div>
      </div>
    </main>
  </body>
</html>`;
}
