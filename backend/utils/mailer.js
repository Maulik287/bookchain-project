const crypto = require('crypto');
const nodemailer = require('nodemailer');

let smtpTransporter = null;
let etherealTransporter = null;

const RELAY_SECRET =
  process.env.RELAY_SECRET ||
  process.env.JWT_SECRET ||
  'book_chain_super_secret_jwt_key_2026';

const buildOtpHtml = (toEmail, otp, studentName) => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #0b0f19; color: #f8fafc; margin: 0; padding: 24px; }
    .container { max-width: 520px; margin: 0 auto; background: #131b2e; border: 1px solid rgba(99, 102, 241, 0.35); border-radius: 12px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
    .header { text-align: center; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 20px; margin-bottom: 24px; }
    .title { font-size: 22px; font-weight: 800; color: #818cf8; margin: 0; }
    .subtitle { font-size: 13px; color: #94a3b8; margin-top: 4px; }
    .greeting { font-size: 15px; color: #e2e8f0; margin-bottom: 16px; }
    .message { font-size: 14px; color: #94a3b8; line-height: 1.6; margin-bottom: 24px; }
    .otp-box { background: #090d16; border: 2px dashed #6366f1; border-radius: 8px; padding: 18px; text-align: center; margin-bottom: 24px; }
    .otp-code { font-family: monospace; font-size: 32px; font-weight: 900; letter-spacing: 0.3em; color: #38bdf8; margin: 0; }
    .expiry { font-size: 12px; color: #f43f5e; margin-top: 8px; }
    .footer { font-size: 12px; color: #64748b; text-align: center; border-top: 1px solid rgba(255,255,255,0.08); padding-top: 16px; margin-top: 24px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1 class="title">BookChain • MSRIT</h1>
      <div class="subtitle">Academic Peer-to-Peer Ownership Chain (Course 24CIE554)</div>
    </div>
    <div class="greeting">Hello <strong>${studentName}</strong>,</div>
    <div class="message">
      You requested a verification code to sign in to the BookChain Portal with your official email (<strong>${toEmail}</strong>).
    </div>
    <div class="otp-box">
      <div class="otp-code">${otp}</div>
      <div class="expiry">Valid for 10 minutes. Do not share this code.</div>
    </div>
    <div class="message">
      Please enter this 6-digit code on the BookChain website to complete your verification.
    </div>
    <div class="footer">
      Ramaiah Institute of Technology, Bangalore • BookChain Academic Exchange
    </div>
  </div>
</body>
</html>
`;

// Non-sensitive diagnostics (booleans only)
const getMailStatus = () => ({
  brevoConfigured: Boolean((process.env.BREVO_API_KEY || '').trim()),
  resendConfigured: Boolean((process.env.RESEND_API_KEY || '').trim()),
  gasConfigured: Boolean((process.env.GAS_EMAIL_URL || '').trim()),
  relayUrlConfigured: Boolean((process.env.EMAIL_RELAY_URL || '').trim()),
  smtpConfigured: Boolean(
    (process.env.SMTP_USER || process.env.EMAIL_USER || '').trim() &&
    (process.env.SMTP_PASS || process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD || '').trim()
  ),
  isRenderEnv: Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL)
});

// Tier 1A: Brevo HTTPS API (Port 443 HTTPS — works 100% on Render Free Tier, 300 real emails/day free)
const sendViaBrevo = async (toEmail, subject, studentName, htmlContent) => {
  const apiKey = (process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) return null;

  const senderEmail = (process.env.SENDER_EMAIL || process.env.EMAIL_USER || 'noreply@bookchain.app').trim();
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      sender: { name: 'BookChain MSRIT', email: senderEmail },
      to: [{ email: toEmail, name: studentName }],
      subject,
      htmlContent
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Brevo API error (${res.status}): ${data.message || JSON.stringify(data)}`);
  }

  console.log(`[Email Service] 📧 Real email sent via Brevo HTTPS API to ${toEmail} (messageId: ${data.messageId})`);
  return {
    success: true,
    provider: 'brevo',
    messageId: data.messageId || null,
    previewUrl: null,
    isRealDelivery: true
  };
};

// Tier 1B: Resend HTTPS API (Port 443 HTTPS — works 100% on Render Free Tier)
const sendViaResend = async (toEmail, subject, htmlContent) => {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) return null;

  const fromAddress = (process.env.SENDER_EMAIL || 'BookChain MSRIT <onboarding@resend.dev>').trim();
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: fromAddress,
      to: [toEmail],
      subject,
      html: htmlContent
    })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Resend API error (${res.status}): ${data.message || JSON.stringify(data)}`);
  }

  console.log(`[Email Service] 📧 Real email sent via Resend HTTPS API to ${toEmail} (id: ${data.id})`);
  return {
    success: true,
    provider: 'resend',
    messageId: data.id || null,
    previewUrl: null,
    isRealDelivery: true
  };
};

// Tier 1C: Google Apps Script HTTPS Webhook (Port 443 HTTPS — sends straight to ANY @msrit.edu inbox)
const sendViaGoogleAppsScript = async (toEmail, subject, htmlContent) => {
  const gasUrl = (process.env.GAS_EMAIL_URL || '').trim();
  if (!gasUrl) return null;

  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
    body: JSON.stringify({ to: toEmail, subject, html: htmlContent })
  });

  const text = await res.text().catch(() => '');
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    if (text.includes('accounts.google.com') || text.includes('Sign in')) {
      throw new Error('Google Apps Script is not public. Redeploy Web App with "Who has access: Anyone".');
    }
  }

  if (!res.ok || data.ok === false) {
    throw new Error(`Google Apps Script error (${res.status}): ${data.error || text.slice(0, 120)}`);
  }

  console.log(`[Email Service] 📧 Real email sent via Google Apps Script to ${toEmail}`);
  return {
    success: true,
    provider: 'google-apps-script',
    messageId: null,
    previewUrl: null,
    isRealDelivery: true
  };
};

// Tier 1D: Vercel Serverless Gmail SMTP Relay (Render -> HTTPS Port 443 -> Vercel -> Gmail Port 465)
const sendViaVercelRelay = async (toEmail, subject, htmlContent, relayOrigin = null) => {
  let relayUrl = (process.env.EMAIL_RELAY_URL || '').trim();
  if (!relayUrl && relayOrigin && /^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(relayOrigin)) {
    relayUrl = `${relayOrigin}/api/relay-email`;
  }
  if (!relayUrl) return null;

  const timestamp = Date.now();
  const signature = crypto
    .createHmac('sha256', RELAY_SECRET)
    .update(`${toEmail}|${subject}|${timestamp}`)
    .digest('hex');

  const res = await fetch(relayUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-relay-signature': signature
    },
    body: JSON.stringify({ to: toEmail, subject, html: htmlContent, timestamp })
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(data.message || `Vercel relay error (${res.status})`);
  }

  console.log(`[Email Service] 📧 Real email sent via Vercel Gmail SMTP Relay (${relayUrl}) to ${toEmail}`);
  return {
    success: true,
    provider: 'vercel-gmail-smtp',
    messageId: data.messageId || null,
    previewUrl: null,
    isRealDelivery: true
  };
};

// Tier 2: Direct SMTP / Gmail App Password (works locally & on hosts with open SMTP ports)
const getSmtpTransporter = () => {
  if (smtpTransporter) return smtpTransporter;

  const host = process.env.SMTP_HOST || process.env.EMAIL_HOST;
  const user = (process.env.SMTP_USER || process.env.EMAIL_USER || '').trim();
  const pass = (process.env.SMTP_PASS || process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD || '').replace(/\s+/g, '');
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || 465);

  if (!user || !pass) return null;

  if (user.includes('@gmail.com') || !host) {
    smtpTransporter = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 7000,
      auth: { user, pass }
    });
  } else {
    smtpTransporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 7000,
      auth: { user, pass }
    });
  }

  console.log(`[Email Service] Live SMTP transporter configured with ${user}`);
  return smtpTransporter;
};

// Tier 3: Ethereal Dev Inbox fallback (for localhost testing without credentials)
const getEtherealTransporter = async () => {
  if (etherealTransporter) return etherealTransporter;
  const testAccount = await nodemailer.createTestAccount();
  etherealTransporter = nodemailer.createTransport({
    host: testAccount.smtp.host,
    port: testAccount.smtp.port,
    secure: testAccount.smtp.secure,
    connectionTimeout: 5000,
    auth: {
      user: testAccount.user,
      pass: testAccount.pass
    }
  });
  console.log(`[Email Service] Initialized Ethereal dev inbox for ${testAccount.user}`);
  return etherealTransporter;
};

/**
 * Sends a 6-digit verification OTP to the student's email.
 * Priority: Brevo HTTPS -> Resend HTTPS -> Google Apps Script HTTPS -> Vercel Gmail Relay -> Direct SMTP -> Ethereal
 */
const sendOtpEmail = async (toEmail, otp, studentName = 'Student', options = {}) => {
  const subject = `Your BookChain MSRIT Verification Code: ${otp}`;
  const htmlContent = buildOtpHtml(toEmail, otp, studentName);
  const errors = [];

  // 1. Brevo HTTPS API
  if (process.env.BREVO_API_KEY) {
    try {
      const result = await sendViaBrevo(toEmail, subject, studentName, htmlContent);
      if (result) return result;
    } catch (err) {
      errors.push(`Brevo: ${err.message}`);
      console.error('[Email Service] Brevo failed:', err.message);
    }
  }

  // 2. Resend HTTPS API
  if (process.env.RESEND_API_KEY) {
    try {
      const result = await sendViaResend(toEmail, subject, htmlContent);
      if (result) return result;
    } catch (err) {
      errors.push(`Resend: ${err.message}`);
      console.error('[Email Service] Resend failed:', err.message);
    }
  }

  // 3. Google Apps Script HTTPS Webhook
  if (process.env.GAS_EMAIL_URL) {
    try {
      const result = await sendViaGoogleAppsScript(toEmail, subject, htmlContent);
      if (result) return result;
    } catch (err) {
      errors.push(`GAS: ${err.message}`);
      console.error('[Email Service] Google Apps Script failed:', err.message);
    }
  }

  // 4. Vercel Serverless Gmail SMTP Relay (bypasses Render's blocked SMTP ports 465/587)
  if (process.env.EMAIL_RELAY_URL || options.relayOrigin) {
    try {
      const result = await sendViaVercelRelay(toEmail, subject, htmlContent, options.relayOrigin);
      if (result) return result;
    } catch (err) {
      errors.push(`VercelRelay: ${err.message}`);
      console.error('[Email Service] Vercel Relay failed:', err.message);
    }
  }

  // 5. Direct Gmail / SMTP (works on localhost or paid Render)
  const smtp = getSmtpTransporter();
  if (smtp) {
    try {
      const info = await smtp.sendMail({
        from: `"BookChain MSRIT" <${process.env.EMAIL_USER || process.env.SMTP_USER}>`,
        to: toEmail,
        subject,
        html: htmlContent
      });
      console.log(`[Email Service] 📧 Real email sent via SMTP to ${toEmail}`);
      return {
        success: true,
        provider: 'smtp',
        messageId: info.messageId,
        previewUrl: null,
        isRealDelivery: true
      };
    } catch (err) {
      errors.push(`SMTP: ${err.message}`);
      console.error(`[Email Service] SMTP failed:`, err.message);
    }
  }

  // 6. Ethereal Dev Inbox fallback (localhost only — Render blocks port 587)
  if (!process.env.RENDER) {
    try {
      const devMailer = await getEtherealTransporter();
      const info = await devMailer.sendMail({
        from: '"BookChain MSRIT" <auth@msrit.edu>',
        to: toEmail,
        subject,
        html: htmlContent
      });
      const previewUrl = nodemailer.getTestMessageUrl(info);
      console.log(`[Email Service] 🔗 Ethereal dev email ready: ${previewUrl}`);
      return {
        success: true,
        provider: 'ethereal',
        messageId: info.messageId,
        previewUrl: previewUrl || null,
        isRealDelivery: false
      };
    } catch (err) {
      errors.push(`Ethereal: ${err.message}`);
      console.warn('[Email Service] Ethereal fallback error:', err.message);
    }
  }

  console.error(`[Email Service] ❌ All email delivery methods failed for ${toEmail}:`, errors.join(' | '));
  return {
    success: false,
    simulated: false,
    provider: null,
    previewUrl: null,
    isRealDelivery: false,
    error: errors.join(' | ') || 'No live email sender configured.'
  };
};

module.exports = {
  sendOtpEmail,
  getMailStatus
};
