export interface VynfySendOptions {
  recipients: string[]; // Phone numbers
  message: string;
  senderId?: string;
}

export interface VynfySendResult {
  success: boolean;
  messageId?: string;
  status: string;
  recipientCount: number;
  rawResponse?: any;
  error?: string;
}

// User-provided Vynfy API key
const VYNFY_API_KEY = process.env.VYNFY_API_KEY || 'a5a9ec5fb9c6612a0df7f953b53f4507';
const DEFAULT_SENDER_ID = process.env.VYNFY_SENDER_ID || 'CACI-FWC AS';

/**
 * Normalize phone numbers to international Ghana format (e.g. 233241234567)
 */
export function formatGhanaPhoneNumber(phone: string): string {
  if (!phone) return '';
  let clean = phone.replace(/[^0-9]/g, '');
  if (clean.startsWith('00233')) {
    clean = '233' + clean.substring(5);
  }
  if (clean.startsWith('2330') && clean.length === 13) {
    clean = '233' + clean.substring(4);
  } else if (clean.startsWith('0') && clean.length === 10) {
    clean = '233' + clean.substring(1);
  }
  return clean;
}

/**
 * Check if a phone number is a valid Ghana phone number (including 025, 02x, 05x, 03x)
 */
export function isValidGhanaPhoneNumber(phone: string): boolean {
  if (!phone) return false;
  const normalized = formatGhanaPhoneNumber(phone);
  return /^233(2[0-9]|5[0-9]|3[0-9])[0-9]{7}$/.test(normalized);
}

/**
 * Dispatch SMS via official Vynfy SMS Gateway (https://sms.vynfy.com/api/v1/send)
 * Includes smart matching for portal sender IDs (with or without trailing spaces).
 */
export async function sendVynfySMS(options: VynfySendOptions): Promise<VynfySendResult> {
  const formattedRecipients = options.recipients
    .filter(isValidGhanaPhoneNumber)
    .map(formatGhanaPhoneNumber)
    .filter(p => p.startsWith('233') && p.length === 12);

  if (formattedRecipients.length === 0) {
    return {
      success: false,
      status: 'FAILED',
      recipientCount: 0,
      error: 'No valid Ghana phone numbers provided'
    };
  }

  const baseSender = (options.senderId || DEFAULT_SENDER_ID).trim();
  const message = options.message;

  // Use the exact trimmed sender first; only try uppercase if Vynfy explicitly rejects the Sender ID
  const candidateSenders = Array.from(new Set([baseSender, baseSender.toUpperCase()]));

  let lastResponseData: any = null;
  let lastStatus = 500;
  let senderIdMissing = false;

  for (const senderAttempt of candidateSenders) {
    try {
      const payload = {
        sender: senderAttempt,
        recipients: formattedRecipients,
        message: message
      };

      console.log(`[Vynfy SMS] Dispatching to ${formattedRecipients.length} recipients via https://sms.vynfy.com/api/v1/send with sender ID "${senderAttempt}"`);

      const response = await fetch('https://sms.vynfy.com/api/v1/send', {
        method: 'POST',
        headers: {
          'X-API-Key': VYNFY_API_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      const responseText = await response.text();
      let responseData: any = {};
      try {
        responseData = JSON.parse(responseText);
      } catch {
        responseData = { message: responseText };
      }

      if (response.ok && responseData.success !== false) {
        console.log(`[Vynfy SMS] Successfully sent via Vynfy (${senderAttempt}):`, responseData);
        return {
          success: true,
          messageId: responseData.data?.task_id || responseData.task_id || responseData.id || 'vynfy-' + Date.now(),
          status: 'DELIVERED',
          recipientCount: formattedRecipients.length,
          rawResponse: responseData
        };
      }

      lastStatus = response.status;
      lastResponseData = responseData;
      const errMsg = String(responseData?.message || responseData?.error || '');
      const isSenderIdError = response.status === 403 && /sender\s*id/i.test(errMsg);
      console.warn(`[Vynfy SMS Gateway] Attempt with "${senderAttempt}" returned ${response.status}:`, responseData);

      // Stop immediately on any real error (e.g. insufficient credits, invalid message, rate limit, auth error)
      if (!isSenderIdError) {
        senderIdMissing = false;
        break;
      }

      senderIdMissing = true;
    } catch (err: any) {
      console.error(`[Vynfy SMS] Exception with "${senderAttempt}":`, err.message);
      lastResponseData = { message: err.message };
      senderIdMissing = false;
      break;
    }
  }

  return {
    success: false,
    status: senderIdMissing ? 'SENDER_ID_APPROVAL_REQUIRED' : 'GATEWAY_ERROR',
    recipientCount: formattedRecipients.length,
    error: lastResponseData?.message || lastResponseData?.error || `Vynfy Gateway Error (${lastStatus})`,
    rawResponse: lastResponseData
  };
}
