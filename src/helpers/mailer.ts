// src/helpers/mailer.ts
import nodemailer from "nodemailer";
import {
  buildApprovalEmailHtml,
  buildWelcomeEmailHtml,
  buildInviteEmailHtml,
  buildEmailTransferVerificationHtml,
} from "@/helpers/emailTemplates";

function createTransport() {
  const host = process.env.MAILTRAP_HOST;
  const port = Number(process.env.MAILTRAP_PORT || 2525);
  const user = process.env.MAILTRAP_USER;
  const pass = process.env.MAILTRAP_PASSWORD;

  if (!host || !user || !pass) {
    throw new Error("Mailtrap credentials are missing in env");
  }

  return nodemailer.createTransport({
    host,
    port,
    auth: { user, pass },
  });
}

const transporter = createTransport();

function getAppBaseUrl() {
  const domain = String(process.env.DOMAIN || "").trim();

  if (domain) {
    return domain.startsWith("http") ? domain : `https://${domain}`;
  }

  return "http://localhost:3000";
}

/**
 * Sends a 6-digit OTP verification email
 */
export async function sendVerificationEmail(email: string, otpCode: string) {
  const from = process.env.ADMIN_EMAIL;

  const mailOptions = {
    from,
    to: email,
    subject: "Your SQRATCH verification code",
    html: `
      <div style="font-family: Arial, sans-serif; color: #111; line-height: 1.6;">
        <h1 style="margin-bottom: 12px;">Verify Your Email</h1>
        <p style="margin: 0 0 16px;">
          Use the 6-digit code below to verify your email address:
        </p>

        <div
          style="
            display: inline-block;
            padding: 14px 22px;
            font-size: 28px;
            font-weight: 700;
            letter-spacing: 8px;
            background: #f3f4f6;
            border: 1px solid #d1d5db;
            border-radius: 10px;
            color: #111827;
            margin: 8px 0 20px;
          "
        >
          ${otpCode}
        </div>

        <p style="margin: 0 0 12px;">
          This code will expire in 10 minutes.
        </p>

        <p style="margin: 0; color: #4b5563;">
          If you did not request this, you can safely ignore this email.
        </p>
      </div>
    `,
    text: `Your SQRATCH verification code is: ${otpCode}\n\nThis code expires in 10 minutes.\n\nIf you did not request this, you can ignore this email.`,
  };

  return transporter.sendMail(mailOptions);
}

/**
 * Sends the OTP email for an admin-initiated email transfer. The link only
 * carries the address; the code is typed into the verify page.
 */
export async function sendEmailTransferVerificationEmail({
  email,
  name,
  code,
  expiresInHours,
}: {
  email: string;
  name?: string | null;
  code: string;
  expiresInHours: number;
}) {
  const from = process.env.ADMIN_EMAIL;
  const safeName = name && name.trim() ? name.trim() : "there";
  const verifyUrl = `${getAppBaseUrl().replace(/\/+$/, "")}/verify-email?email=${encodeURIComponent(email)}`;
  const expiresLabel = `${expiresInHours} hours`;

  return transporter.sendMail({
    from,
    to: email,
    subject: "Verify your new SQRATCH email",
    html: buildEmailTransferVerificationHtml({
      name: safeName,
      email,
      code,
      verifyUrl,
      expiresLabel,
    }),
    text:
      `Hi ${safeName},\n\n` +
      `${email} is now the login email for a SQRATCH account.\n\n` +
      `Your verification code: ${code}\n` +
      `It is valid for ${expiresLabel}.\n\n` +
      `Open the verification page and enter the code: ${verifyUrl}\n\n` +
      "After verifying you will be taken to the login page. If the code stops working, use Resend code on that page. If you were not expecting this email, you can ignore it.\n",
  });
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);
}

/**
 * Sends the password recovery link. The token travels in the URL fragment so it
 * never reaches server logs or a Referer header; the reset page reads it in the
 * browser and removes it from the address bar.
 */
export async function sendPasswordResetEmail({
  email,
  name,
  token,
}: {
  email: string;
  name?: string | null;
  token: string;
}) {
  const from = process.env.ADMIN_EMAIL;
  const safeName = name && name.trim() ? name.trim() : "there";
  const resetUrl = `${getAppBaseUrl().replace(/\/+$/, "")}/reset-password#token=${encodeURIComponent(token)}`;

  return transporter.sendMail({
    from,
    to: email,
    subject: "Reset your SQRATCH password",
    html: `
      <div style="font-family: Arial, sans-serif; color: #111; line-height: 1.6;">
        <h1 style="margin-bottom: 12px;">Reset your password</h1>
        <p style="margin: 0 0 16px;">Hi ${escapeHtml(safeName)}, we received a request to reset the password for your SQRATCH account.</p>
        <p style="margin: 0 0 16px;"><a href="${resetUrl}" style="display: inline-block; padding: 12px 22px; background: #111; color: #fff; text-decoration: none; border-radius: 8px;">Choose a new password</a></p>
        <p style="margin: 0 0 8px; font-size: 14px; color: #555;">This link works once and expires in 30 minutes. Using it signs you out everywhere.</p>
        <p style="margin: 0; font-size: 14px; color: #555;">If you did not ask for this, you can ignore this email; your password has not changed.</p>
      </div>
    `,
    text:
      `Hi ${safeName},\n\n` +
      "We received a request to reset the password for your SQRATCH account.\n\n" +
      `Choose a new password: ${resetUrl}\n\n` +
      "This link works once and expires in 30 minutes. Using it signs you out everywhere.\n" +
      "If you did not ask for this, you can ignore this email; your password has not changed.\n",
  });
}

/**
 * Tells an account holder that their address was used to sign up again. The
 * signup response itself never says whether an account exists.
 */
export async function sendExistingAccountEmail(email: string) {
  const base = getAppBaseUrl().replace(/\/+$/, "");
  return transporter.sendMail({
    from: process.env.ADMIN_EMAIL,
    to: email,
    subject: "You already have a SQRATCH account",
    html: `
      <div style="font-family: Arial, sans-serif; color: #111; line-height: 1.6;">
        <h1 style="margin-bottom: 12px;">You already have an account</h1>
        <p style="margin: 0 0 16px;">Someone, probably you, tried to sign up with this address. No new account was created and nothing changed.</p>
        <p style="margin: 0 0 16px;"><a href="${base}/login">Sign in</a> or <a href="${base}/forgot-password">reset your password</a>.</p>
        <p style="margin: 0; font-size: 14px; color: #555;">If your address is not verified yet, choose "resend code" on the verification page.</p>
      </div>
    `,
    text:
      "Someone, probably you, tried to sign up with this address. No new account was created and nothing changed.\n\n" +
      `Sign in: ${base}/login\nReset your password: ${base}/forgot-password\n\n` +
      'If your address is not verified yet, choose "resend code" on the verification page.\n',
  });
}

/**
 * Sends a invite email that contains the campaign invite URL.
 */
export async function sendInviteEmail(
  email: string,
  inviteUrl: string,
  campaignName: string,
  name?: string,
) {
  const from = process.env.ADMIN_EMAIL;
  const safeName = (name ?? "").trim() || "there";

  const html = buildInviteEmailHtml({
    name: safeName,
    campaignName,
    inviteUrl,
    heroImageUrl:
      "https://sqratch.com/assets/homepage/email_template_header.jpg",
  });

  const text =
    `You're invited to join ${campaignName} on SQRATCH.\n\n` +
    `Join here: ${inviteUrl}\n\n` +
    `If you didn’t request this, ignore this email.\n`;

  return transporter.sendMail({
    from,
    to: email,
    subject: `You're invited to join ${campaignName}!`,
    html,
    text,
  });
}

export async function sendWelcomeEmail({
  email,
  name,
}: {
  email: string;
  name?: string | null;
}) {
  const from = process.env.ADMIN_EMAIL;

  const safeName = name && name.trim() ? name.trim() : "there";
  const ctaUrl = `${getAppBaseUrl().replace(/\/+$/, "")}/login`;

  const html = buildWelcomeEmailHtml({
    name: safeName,
    ctaUrl,
  });
  const mailOptions = {
    from,
    to: email,
    subject: "Welcome to SQRATCH!",
    html,
    text:
      `Welcome to SQRATCH!\n\n` +
      `Hi ${safeName},\n\n` +
      "Welcome to SQRATCH. Explore experiences unlocked through participating campaigns, learn from creators, join conversations, ask questions, collect points, and discover rewards connected to the brands and communities you engage with.\n\n" +
      `Log in to SQRATCH: ${ctaUrl}\n\n` +
      "If you did not create a SQRATCH account, you can safely ignore this email.\n",
  };

  return transporter.sendMail(mailOptions);
}

export async function sendApprovalEmail(
  email: string,
  accountType: "creator" | "brand",
  name?: string,
) {
  const from = process.env.ADMIN_EMAIL;
  const safeName = name && name.trim() ? name.trim() : "there";
  const loginUrl = `${getAppBaseUrl().replace(/\/+$/, "")}/login`;
  const accountTypeLabel =
    accountType === "creator" ? "creator" : "brand administrator";

  const html = buildApprovalEmailHtml({
    name: safeName,
    accountTypeLabel,
    loginUrl,
  });

  const text =
    `Hello ${safeName},\n\n` +
    `Your SQRATCH ${accountTypeLabel} account request has been approved.\n` +
    `You can now log in here: ${loginUrl}\n\n` +
    `If you did not request access to SQRATCH, you can safely ignore this email.\n`;

  return transporter.sendMail({
    from,
    to: email,
    subject: "Your SQRATCH account has been approved",
    html,
    text,
  });
}
