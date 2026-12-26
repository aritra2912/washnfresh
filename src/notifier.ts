import type { VehicleType } from './types.ts';
import { phoneDigitsForWhatsApp } from './validate.ts';

export interface ReadyNotificationPayload {
  phone: string;
  name: string | null;
  vehicleType: VehicleType;
  shopName: string;
  tokenNo: number;
  messageTemplate: string;
}

export interface NotificationResult {
  mode: 'whatsapp_link';
  url: string;
  message: string;
}

export interface Notifier {
  prepareReadyAlert(payload: ReadyNotificationPayload): NotificationResult;
}

function vehicleTypeLabel(vehicleType: VehicleType): string {
  return vehicleType === '2w' ? '2-wheeler' : '4-wheeler';
}

export function renderReadyMessage(payload: ReadyNotificationPayload): string {
  const customerName = payload.name?.trim() || 'Customer';
  return payload.messageTemplate
    .replaceAll('{name}', customerName)
    .replaceAll('{vehicle_type}', vehicleTypeLabel(payload.vehicleType))
    .replaceAll('{shop_name}', payload.shopName)
    .replaceAll('{token}', String(payload.tokenNo));
}

export function buildWhatsAppUrl(phone: string, message: string): string {
  const digits = phoneDigitsForWhatsApp(phone);
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/**
 * Default v1 notifier: generates a pre-filled WhatsApp click-to-chat link.
 * Staff tap the link and press Send inside WhatsApp.
 * Keep behind this interface so an automated sender can be swapped in later.
 */
export const whatsAppLinkNotifier: Notifier = {
  prepareReadyAlert(payload: ReadyNotificationPayload): NotificationResult {
    const message = renderReadyMessage(payload);
    const url = buildWhatsAppUrl(payload.phone, message);
    return { mode: 'whatsapp_link', url, message };
  },
};
