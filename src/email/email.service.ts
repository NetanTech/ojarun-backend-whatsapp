import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { formatRun } from '../webhooks/delivery.util';

export type NewOrderEmailPayload = {
  orderId: string;
  customerName: string | null;
  whatsappNumber: string;
  channel: 'web' | 'whatsapp';
  /** lineTotal is the naira value of the line; 0 or missing when unpriced. */
  items: { name: string; quantity: number; unit: string; lineTotal?: number }[];
  deliveryAddress: string | null;
  /** Delivery run the customer chose (or the earliest). */
  deliveryAt: Date | null;
  /** e.g. "Pay on delivery", "Card — awaiting payment". */
  paymentLabel: string;
  note?: string | null;
  subtotal: number;
  serviceFee: number;
  deliveryFee: number;
  discount: number;
  total: number;
  createdAt: Date;
};

// Deliberately using ZeptoMail's HTTP API instead of SMTP. Render's free
// tier blocks outbound traffic on SMTP ports (25/465/587) as of Sep 2025 —
// this sidesteps that entirely since it's a plain HTTPS call (port 443),
// which isn't restricted.
const ZEPTOMAIL_API_URL = 'https://api.zeptomail.com/v1.1/email';
const FETCH_TIMEOUT_MS = 15_000;

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);

  constructor(private readonly config: ConfigService) {}

  /**
   * Fire-and-forget from the caller's perspective — all failures are caught
   * and logged here so a broken mail provider never blocks or delays the
   * customer-facing reply.
   *
   * EMAIL_ADMIN_TO may hold several addresses, comma-separated. The subject
   * carries the key facts so a phone notification is enough to act on.
   */
  async sendNewOrderNotification(payload: NewOrderEmailPayload): Promise<void> {
    const recipients = (this.config.get<string>('email.adminTo') ?? '')
      .split(',')
      .map((address) => address.trim())
      .filter(Boolean);
    const fromEmail = this.config.get<string>('email.from');
    const fromName = this.config.get<string>('email.fromName') || 'OjaRun';
    const apiToken = this.config.get<string>('email.zeptoApiToken');
    const adminAppUrl = (this.config.get<string>('adminAppUrl') ?? '').replace(/\/$/, '');

    if (recipients.length === 0) {
      this.logger.warn('EMAIL_ADMIN_TO is not configured — skipping new order notification email');
      return;
    }
    if (!apiToken) {
      this.logger.warn('ZEPTOMAIL_API_TOKEN is not configured — skipping new order notification email');
      return;
    }

    const shortId = payload.orderId.slice(0, 8).toUpperCase();
    const customer = payload.customerName ?? payload.whatsappNumber;
    const delivery = payload.deliveryAt ? deliveryLabel(payload.deliveryAt) : 'Not set';
    const channel = payload.channel === 'web' ? 'Website' : 'WhatsApp';

    const subject =
      `🛒 New order #${shortId}: ${naira(payload.total)}, deliver ${delivery}` +
      ` (${channel})`;

    const cell = 'padding: 10px 0; border-bottom: 1px solid #EDE8DD; font-size: 15px; color: #2F2A20;';
    const itemRows = payload.items
      .map(
        (item) => `
          <tr>
            <td style="${cell}">${escapeHtml(item.name)}<br><span style="font-size: 13px; color: #8A8474;">${item.quantity} ${escapeHtml(item.unit)}</span></td>
            <td style="${cell} text-align: right; white-space: nowrap;">${item.lineTotal ? naira(item.lineTotal) : '<span style="color: #8A5A00;">No price</span>'}</td>
          </tr>`,
      )
      .join('');

    const moneyRow = (label: string, value: string, strong = false) => `
          <tr>
            <td style="padding: 4px 0; font-size: ${strong ? 17 : 14}px; color: ${strong ? '#1F3820' : '#5C5646'};${strong ? ' font-weight: 700;' : ''}">${label}</td>
            <td style="padding: 4px 0; font-size: ${strong ? 17 : 14}px; color: ${strong ? '#1F3820' : '#5C5646'}; text-align: right;${strong ? ' font-weight: 700;' : ''}">${value}</td>
          </tr>`;
    const moneyRows = [
      moneyRow('Items', naira(payload.subtotal)),
      moneyRow('Service fee', naira(payload.serviceFee)),
      moneyRow('Delivery fee', naira(payload.deliveryFee)),
      payload.discount > 0 ? moneyRow('Discount', `−${naira(payload.discount)}`) : '',
      moneyRow('Total', naira(payload.total), true),
    ].join('');

    const addressBlock = payload.deliveryAddress
      ? `<p style="margin: 0; font-size: 15px; color: #2F2A20;">${escapeHtml(payload.deliveryAddress)}</p>`
      : `<div style="background: #FFF6E9; border: 1px solid #F0C674; padding: 12px 16px; border-radius: 8px; margin: 0;">
           <p style="margin: 0; font-size: 14px; color: #8A5A00;">⚠️ Not provided yet — the customer will need to be asked for it.</p>
         </div>`;

    const noteBlock = payload.note?.trim()
      ? section(
          'Customer note',
          `<p style="margin: 0; font-size: 15px; color: #2F2A20; white-space: pre-wrap;">${escapeHtml(payload.note.trim())}</p>`,
        )
      : '';

    const button = adminAppUrl
      ? `<p style="margin: 8px 0 0 0; text-align: center;">
           <a href="${escapeHtml(adminAppUrl)}/orders"
              style="display: inline-block; background: #004A19; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 16px; padding: 14px 28px; border-radius: 8px;">
             View order #${shortId}
           </a>
         </p>`
      : '';

    const html = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
        </head>
        <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #F4F1EA;">
          <div style="max-width: 560px; margin: 0 auto; padding: 24px 16px;">

            <!-- Header -->
            <div style="background: #E8F0DC; border-radius: 12px 12px 0 0; padding: 28px 30px;">
              <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; color: #2F5233; text-transform: uppercase;">OjaRun · ${channel} order</p>
              <h1 style="margin: 0 0 4px 0; font-size: 24px; color: #1F3820; font-weight: 700;">New order #${shortId} 🛒</h1>
              <p style="margin: 0; font-size: 15px; color: #3F5A3F;"><strong>${naira(payload.total)}</strong> · deliver <strong>${escapeHtml(delivery)}</strong></p>
            </div>

            <!-- Body -->
            <div style="background: #FFFFFF; padding: 30px;">
              ${section('Customer', `<p style="margin: 0; font-size: 15px; color: #2F2A20;">${escapeHtml(customer)}${payload.customerName ? ` — ${escapeHtml(payload.whatsappNumber)}` : ''}</p>`)}
              ${section('Delivery time', `<p style="margin: 0; font-size: 15px; color: #2F2A20;">${escapeHtml(delivery)}</p>`)}
              ${section('Delivery address', addressBlock)}
              ${section('Payment', `<p style="margin: 0; font-size: 15px; color: #2F2A20;">${escapeHtml(payload.paymentLabel)}</p>`)}
              ${noteBlock}

              <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 12px;">
                <tr>
                  <td colspan="2" style="padding-bottom: 4px; font-size: 12px; font-weight: 700; color: #8A8474; text-transform: uppercase; letter-spacing: 0.5px;">Items (${payload.items.length})</td>
                </tr>
                ${itemRows}
              </table>

              <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 24px;">
                ${moneyRows}
              </table>

              ${button}

              <p style="margin: 24px 0 0 0; font-size: 13px; color: #A39D8C;">Placed ${payload.createdAt.toLocaleString('en-NG', { timeZone: 'Africa/Lagos' })}</p>
            </div>

            <!-- Footer -->
            <div style="background: #1F3820; border-radius: 0 0 12px 12px; padding: 16px 30px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #C7D6C1;">OjaRun order notifications — sent automatically</p>
            </div>

          </div>
        </body>
      </html>
    `;

    try {
      await this.send({
        to: recipients,
        toName: 'OjaRun Admin',
        fromEmail: fromEmail ?? '',
        fromName,
        apiToken,
        subject,
        html,
      });
    } catch (err) {
      this.logger.error('Failed to send new order notification email', err as Error);
    }
  }

  async sendAdminInvite(opts: {
    to: string;
    name: string;
    roleLabel: string;
    inviteUrl: string;
    message?: string | null;
  }): Promise<void> {
    const fromEmail = this.config.get<string>('email.from');
    const fromName = this.config.get<string>('email.fromName') || 'OjaRun';
    const apiToken = this.config.get<string>('email.zeptoApiToken');

    if (!fromEmail || !apiToken) {
      this.logger.warn(
        'EMAIL_FROM / ZEPTOMAIL_API_TOKEN not configured — logging invite link in dev only',
      );
      this.logger.warn(`Admin invite for ${opts.to}: ${opts.inviteUrl}`);
      return;
    }

    const personalNote = opts.message?.trim()
      ? `<p style="margin: 0 0 16px 0; font-size: 15px; color: #2F2A20; white-space: pre-wrap;">${escapeHtml(opts.message.trim())}</p>`
      : '';

    const html = `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"></head>
        <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #F4F1EA;">
          <div style="max-width: 560px; margin: 0 auto; padding: 24px 16px;">
            <div style="background: #E8F0DC; border-radius: 12px 12px 0 0; padding: 28px 30px;">
              <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; color: #2F5233; text-transform: uppercase;">OjaRun</p>
              <h1 style="margin: 0; font-size: 24px; color: #1F3820; font-weight: 700;">You're invited</h1>
            </div>
            <div style="background: #FFFFFF; padding: 30px;">
              <p style="margin: 0 0 16px 0; font-size: 15px; color: #2F2A20;">
                Hi ${escapeHtml(opts.name)}, you've been invited to join the OjaRun admin as
                <strong>${escapeHtml(opts.roleLabel)}</strong>.
              </p>
              ${personalNote}
              <p style="margin: 0 0 24px 0;">
                <a href="${escapeHtml(opts.inviteUrl)}"
                   style="display: inline-block; background: #004A19; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
                  Accept invite
                </a>
              </p>
              <p style="margin: 0; font-size: 13px; color: #A39D8C;">
                This link expires in 7 days. If you did not expect this invite, you can ignore this email.
              </p>
            </div>
            <div style="background: #1F3820; border-radius: 0 0 12px 12px; padding: 16px 30px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #C7D6C1;">OjaRun admin invitations</p>
            </div>
          </div>
        </body>
      </html>
    `;

    await this.send({
      to: opts.to,
      toName: opts.name,
      fromEmail,
      fromName,
      apiToken,
      subject: "You're invited to OjaRun admin",
      html,
    });
  }

  async sendPasswordResetOtp(to: string, code: string): Promise<void> {
    const fromEmail = this.config.get<string>('email.from');
    const fromName = this.config.get<string>('email.fromName') || 'OjaRun';
    const apiToken = this.config.get<string>('email.zeptoApiToken');

    if (!fromEmail || !apiToken) {
      this.logger.warn(
        'EMAIL_FROM / ZEPTOMAIL_API_TOKEN not configured — logging OTP in dev only',
      );
      this.logger.warn(`Password reset OTP for ${to}: ${code}`);
      return;
    }

    const html = `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"></head>
        <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #F4F1EA;">
          <div style="max-width: 560px; margin: 0 auto; padding: 24px 16px;">
            <div style="background: #E8F0DC; border-radius: 12px 12px 0 0; padding: 28px 30px;">
              <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; color: #2F5233; text-transform: uppercase;">OjaRun</p>
              <h1 style="margin: 0; font-size: 24px; color: #1F3820; font-weight: 700;">Password reset code</h1>
            </div>
            <div style="background: #FFFFFF; padding: 30px;">
              <p style="margin: 0 0 16px 0; font-size: 15px; color: #2F2A20;">
                Use this code to reset your admin password. It expires in 10 minutes.
              </p>
              <p style="margin: 0; font-size: 32px; letter-spacing: 8px; font-weight: 700; color: #1F3820; text-align: center;">
                ${escapeHtml(code)}
              </p>
            </div>
            <div style="background: #1F3820; border-radius: 0 0 12px 12px; padding: 16px 30px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #C7D6C1;">If you did not request this, you can ignore this email.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    await this.send({
      to,
      toName: 'OjaRun Admin',
      fromEmail,
      fromName,
      apiToken,
      subject: 'Your OjaRun password reset code',
      html,
    });
  }

  async sendCustomerEmailVerificationOtp(to: string, code: string): Promise<void> {
    const fromEmail = this.config.get<string>('email.from');
    const fromName = this.config.get<string>('email.fromName') || 'OjaRun';
    const apiToken = this.config.get<string>('email.zeptoApiToken');

    if (!fromEmail || !apiToken) {
      this.logger.warn(
        'EMAIL_FROM / ZEPTOMAIL_API_TOKEN not configured — logging OTP in dev only',
      );
      this.logger.warn(`Email verification OTP for ${to}: ${code}`);
      return;
    }

    const html = `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"></head>
        <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #F4F1EA;">
          <div style="max-width: 560px; margin: 0 auto; padding: 24px 16px;">
            <div style="background: #E8F0DC; border-radius: 12px 12px 0 0; padding: 28px 30px;">
              <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; color: #2F5233; text-transform: uppercase;">OjaRun</p>
              <h1 style="margin: 0; font-size: 24px; color: #1F3820; font-weight: 700;">Verify your email</h1>
            </div>
            <div style="background: #FFFFFF; padding: 30px;">
              <p style="margin: 0 0 16px 0; font-size: 15px; color: #2F2A20;">
                Use this code to verify your Ojarun account. It expires in 5 minutes.
              </p>
              <p style="margin: 0; font-size: 32px; letter-spacing: 8px; font-weight: 700; color: #1F3820; text-align: center;">
                ${escapeHtml(code)}
              </p>
            </div>
            <div style="background: #1F3820; border-radius: 0 0 12px 12px; padding: 16px 30px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #C7D6C1;">If you did not create this account, you can ignore this email.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    await this.send({
      to,
      toName: 'Ojarun Customer',
      fromEmail,
      fromName,
      apiToken,
      subject: 'Verify your Ojarun account',
      html,
    });
  }

  async sendCustomerPasswordResetOtp(to: string, code: string): Promise<void> {
    const fromEmail = this.config.get<string>('email.from');
    const fromName = this.config.get<string>('email.fromName') || 'OjaRun';
    const apiToken = this.config.get<string>('email.zeptoApiToken');

    if (!fromEmail || !apiToken) {
      this.logger.warn(
        'EMAIL_FROM / ZEPTOMAIL_API_TOKEN not configured — logging OTP in dev only',
      );
      this.logger.warn(`Customer password reset OTP for ${to}: ${code}`);
      return;
    }

    const html = `
      <!DOCTYPE html>
      <html>
        <head><meta charset="utf-8"></head>
        <body style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; margin: 0; padding: 0; background-color: #F4F1EA;">
          <div style="max-width: 560px; margin: 0 auto; padding: 24px 16px;">
            <div style="background: #E8F0DC; border-radius: 12px 12px 0 0; padding: 28px 30px;">
              <p style="margin: 0 0 6px 0; font-size: 13px; font-weight: 700; letter-spacing: 0.5px; color: #2F5233; text-transform: uppercase;">OjaRun</p>
              <h1 style="margin: 0; font-size: 24px; color: #1F3820; font-weight: 700;">Password reset code</h1>
            </div>
            <div style="background: #FFFFFF; padding: 30px;">
              <p style="margin: 0 0 16px 0; font-size: 15px; color: #2F2A20;">
                Use this code to reset your Ojarun password. It expires in 10 minutes.
              </p>
              <p style="margin: 0; font-size: 32px; letter-spacing: 8px; font-weight: 700; color: #1F3820; text-align: center;">
                ${escapeHtml(code)}
              </p>
            </div>
            <div style="background: #1F3820; border-radius: 0 0 12px 12px; padding: 16px 30px; text-align: center;">
              <p style="margin: 0; font-size: 12px; color: #C7D6C1;">If you did not request this, you can ignore this email.</p>
            </div>
          </div>
        </body>
      </html>
    `;

    await this.send({
      to,
      toName: 'Ojarun Customer',
      fromEmail,
      fromName,
      apiToken,
      subject: 'Your Ojarun password reset code',
      html,
    });
  }

  private async send(opts: {
    to: string | string[];
    toName: string;
    fromEmail: string;
    fromName: string;
    apiToken: string;
    subject: string;
    html: string;
  }): Promise<void> {
    const recipients = Array.isArray(opts.to) ? opts.to : [opts.to];
    const toLabel = recipients.join(', ');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    const trimmedToken = opts.apiToken.trim();
    const authHeader = trimmedToken.toLowerCase().startsWith('zoho-enczapikey')
      ? trimmedToken
      : `Zoho-enczapikey ${trimmedToken}`;

    try {
      const res = await fetch(ZEPTOMAIL_API_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify({
          from: { address: opts.fromEmail, name: opts.fromName },
          to: recipients.map((address) => ({
            email_address: { address, name: opts.toName },
          })),
          subject: opts.subject,
          htmlbody: opts.html,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`ZeptoMail API error ${res.status}: ${errText}`);
      }

      this.logger.log(`Email sent to ${toLabel}: ${opts.subject}`);
    } catch (err) {
      this.logger.error(`Failed to send email to ${toLabel}`, err as Error);
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }
}

function naira(amount: number): string {
  return `₦${Math.round(amount).toLocaleString('en-NG')}`;
}

/** WAT date as YYYY-MM-DD. */
function watDate(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(at);
}

/** "today 3 pm", "tomorrow 9 am", or "Tue 2 Dec, 3 pm" further out. */
function deliveryLabel(at: Date, now = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Lagos',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(at),
  );
  const time = hour === 12 ? '12 pm' : hour > 12 ? `${hour - 12} pm` : `${hour} am`;
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  if (watDate(at) === watDate(now)) return `today ${time}`;
  if (watDate(at) === watDate(tomorrow)) return `tomorrow ${time}`;
  return `${formatRun(at)}`;
}

/** Labelled block in the order email. */
function section(label: string, body: string): string {
  return `
              <table cellpadding="0" cellspacing="0" width="100%" style="margin-bottom: 20px;">
                <tr>
                  <td style="padding-bottom: 6px; font-size: 12px; font-weight: 700; color: #8A8474; text-transform: uppercase; letter-spacing: 0.5px;">${label}</td>
                </tr>
                <tr>
                  <td>${body}</td>
                </tr>
              </table>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
