import crypto from 'crypto';
import nodemailer from 'nodemailer';

const RELAY_SECRET =
  process.env.RELAY_SECRET ||
  process.env.JWT_SECRET ||
  'book_chain_super_secret_jwt_key_2026';

export default async function handler(req, res) {
  // Non-sensitive status check for verifying Vercel Email Relay setup
  if (req.method === 'GET') {
    const emailUser = (process.env.EMAIL_USER || process.env.SMTP_USER || '').trim();
    const emailPass = (process.env.EMAIL_PASS || process.env.SMTP_PASS || '').replace(/\s+/g, '');
    return res.status(200).json({
      ok: true,
      relay: 'vercel-smtp-relay',
      configured: Boolean(emailUser && emailPass),
      hasEmailUser: Boolean(emailUser),
      hasEmailPass: Boolean(emailPass)
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  try {
    const { to, subject, html, timestamp } = req.body || {};
    const signature = req.headers['x-relay-signature'];

    if (!to || !subject || !html || !timestamp || !signature) {
      return res.status(400).json({ success: false, message: 'Missing required relay parameters.' });
    }

    // Verify request timestamp within 5 minutes
    const ageMs = Math.abs(Date.now() - Number(timestamp));
    if (Number.isNaN(ageMs) || ageMs > 5 * 60 * 1000) {
      return res.status(401).json({ success: false, message: 'Expired relay request timestamp.' });
    }

    // Verify HMAC-SHA256 signature from Render backend
    const expectedSig = crypto
      .createHmac('sha256', RELAY_SECRET)
      .update(`${to}|${subject}|${timestamp}`)
      .digest('hex');

    const sigBuf = Buffer.from(String(signature), 'utf8');
    const expBuf = Buffer.from(expectedSig, 'utf8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return res.status(403).json({ success: false, message: 'Invalid relay signature.' });
    }

    const user = (process.env.EMAIL_USER || process.env.SMTP_USER || '').trim();
    const pass = (process.env.EMAIL_PASS || process.env.SMTP_PASS || process.env.EMAIL_PASSWORD || '').replace(/\s+/g, '');

    if (!user || !pass) {
      return res.status(503).json({
        success: false,
        code: 'VERCEL_SMTP_NOT_CONFIGURED',
        message: 'Add EMAIL_USER (your Gmail) and EMAIL_PASS (your 16-char Google App Password) in Vercel -> Settings -> Environment Variables, then Redeploy.'
      });
    }

    // Vercel Node.js serverless functions allow outbound SMTP on port 465 and 587
    const port = Number(process.env.SMTP_PORT || 465);
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port,
      secure: port === 465,
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 10000,
      auth: { user, pass }
    });

    const info = await transporter.sendMail({
      from: `"BookChain MSRIT" <${user}>`,
      to,
      subject,
      html
    });

    return res.status(200).json({
      success: true,
      provider: 'vercel-gmail-smtp',
      messageId: info.messageId
    });
  } catch (err) {
    console.error('[Vercel Email Relay] Gmail SMTP error:', err.message);
    return res.status(502).json({
      success: false,
      message: 'Gmail SMTP rejected login or failed: ' + err.message
    });
  }
}
