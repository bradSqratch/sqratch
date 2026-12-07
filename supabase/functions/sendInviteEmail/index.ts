// supabase/functions/sendInviteEmail/index.ts
/// <reference lib="deno.ns" />
import { serve } from "https://deno.land/std/http/server.ts";
import nodemailer from "npm:nodemailer";

// Simple secret check so only our DB job can call this function
function requireCronSecret(req: Request) {
  const header = req.headers.get("x-cron-secret");
  const expected = Deno.env.get("CRON_SECRET");
  const isValid = Boolean(header && expected && header === expected);
  // Never log the received or expected secret.
  console.log("🔐 Checking x-cron-secret:", { isValid });
  return isValid;
}

serve(async (req: Request): Promise<Response> => {
  try {
    console.log("📩 sendInviteEmail triggered:", new Date().toISOString());

    if (!requireCronSecret(req)) {
      console.error("❌ Unauthorized: Invalid or missing x-cron-secret");
      return new Response("Unauthorized", { status: 401 });
    }

    const { email, id, subject, text, html } = await req.json();
    // Do not log the recipient address or request metadata (IP, user agent).
    console.log("📧 Email payload:", { id, subject });

    // Create Mailtrap transporter
    const transporter = nodemailer.createTransport({
      host: Deno.env.get("MAILTRAP_HOST"),
      port: Number(Deno.env.get("MAILTRAP_PORT") || 2525),
      auth: {
        user: Deno.env.get("MAILTRAP_USER"),
        pass: Deno.env.get("MAILTRAP_PASSWORD"),
      },
    });

    await transporter.sendMail({
      from: Deno.env.get("ADMIN_EMAIL"),
      to: email,
      subject: subject ?? "Reminder from SQRATCH",
      text: text ?? `This is your scheduled email for record ${id}.`,
      html:
        html ??
        `<p>This is your scheduled email for record <strong>${id}</strong>.</p>`,
    });

    console.log("✅ Email sent for record:", id);

    return new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    // Mail errors can quote the recipient address: log the kind of failure only.
    console.error("💥 sendInviteEmail error:", e instanceof Error ? e.name : "unknown");
    return new Response("Internal Error", { status: 500 });
  }
});
