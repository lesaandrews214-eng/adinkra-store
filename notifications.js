function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function normalizePhone(value, countryCode) {
  const raw = String(value || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  if (raw.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('+')) return `+${digits}`;
  if (countryCode === 'GH' && digits.startsWith('0') && digits.length === 10) return `+233${digits.slice(1)}`;
  if (countryCode === 'GH' && digits.startsWith('233') && digits.length >= 12) return `+${digits}`;
  return digits;
}

export function createNotifier(config, logger = console) {
  const settings = config.notifications;
  const enabled = settings.enabled;

  async function fetchWithTimeout(url, options) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), settings.requestTimeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function sendLettr({ to, subject, text, html }) {
    if (!enabled || !settings.lettrApiKey || !settings.lettrFromEmail || !to) return false;
    try {
      const response = await fetchWithTimeout(settings.lettrApiUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${settings.lettrApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: settings.lettrFromEmail,
          to: [to],
          subject,
          text,
          html,
          options: { transactional: true, open_tracking: false, click_tracking: false }
        })
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Lettr HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
      }
      return true;
    } catch (error) {
      logger.error(`Lettr notification failed: ${error.message}`);
      return false;
    }
  }

  async function sendTextBee(phone, message) {
    const recipient = normalizePhone(phone, settings.countryCode);
    if (!enabled || !settings.textbeeApiKey || !recipient) return false;
    try {
      const response = await fetchWithTimeout(settings.textbeeApiUrl, {
        method: 'POST',
        headers: {
          'x-api-key': settings.textbeeApiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ recipients: [recipient], message })
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`TextBee HTTP ${response.status}${detail ? `: ${detail.slice(0, 240)}` : ''}`);
      }
      return true;
    } catch (error) {
      logger.error(`TextBee notification failed: ${error.message}`);
      return false;
    }
  }

  async function notifyOrderPaid({ order, tenants, currency }) {
    if (!enabled) return;
    const shortId = String(order.id).slice(0, 8).toUpperCase();
    const customerName = escapeHtml(order.customer?.name || 'Customer');
    const total = `${currency} ${Number(order.total || 0).toFixed(2)}`;
    const subject = `Payment confirmed — order ${shortId}`;
    const text = `Hi ${order.customer?.name || 'Customer'}, payment for order ${shortId} was confirmed. Total: ${total}.`;
    const html = `<p>Hi ${customerName},</p><p>Your payment for order <strong>${escapeHtml(shortId)}</strong> was confirmed.</p><p><strong>Total:</strong> ${escapeHtml(total)}</p>`;

    const emailTasks = [];
    if (order.customer?.email) {
      emailTasks.push(sendLettr({ to: order.customer.email, subject, text, html }));
    }
    if (order.customer?.phone) {
      emailTasks.push(sendTextBee(order.customer.phone, text));
    }

    for (const tenant of tenants) {
      if (tenant.email) {
        const ownerSubject = `New paid order ${shortId}`;
        const ownerText = `New paid order ${shortId} for ${total}.`;
        emailTasks.push(sendLettr({
          to: tenant.email,
          subject: ownerSubject,
          text: ownerText,
          html: `<p><strong>New paid order ${escapeHtml(shortId)}</strong></p><p>Total: ${escapeHtml(total)}</p>`
        }));
      }
      if (tenant.phone) {
        emailTasks.push(sendTextBee(tenant.phone, `New paid order ${shortId}. Total: ${total}.`));
      }
    }
    await Promise.allSettled(emailTasks);
  }

  async function notifyFulfillment({ order, stage, currency }) {
    if (!enabled) return;
    const shortId = String(order.id).slice(0, 8).toUpperCase();
    const subject = `Order ${shortId}: ${stage}`;
    const text = `Order ${shortId} status changed to ${stage}.`;
    const html = `<p>Order <strong>${escapeHtml(shortId)}</strong> status changed to <strong>${escapeHtml(stage)}</strong>.</p>`;
    const tasks = [];
    if (order.customer?.email) {
      tasks.push(sendLettr({ to: order.customer.email, subject, text, html }));
    }
    if (order.customer?.phone) {
      tasks.push(sendTextBee(order.customer.phone, text));
    }
    await Promise.allSettled(tasks);
  }

  return { notifyOrderPaid, notifyFulfillment };
}
