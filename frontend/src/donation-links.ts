// Public payment destination only. Never put a Telegram bot token in Vite env vars:
// VITE_* values are included in the downloadable frontend bundle.
export function telegramStarsLink(value: string | undefined): string | null {
 if (!value?.trim()) return null;
 try {
  const url = new URL(value.trim());
  if (url.protocol !== 'https:' || url.hostname !== 't.me' || url.username || url.password || url.port) return null;
  // A reusable invoice link or an author's bot that runs the Stars checkout flow.
  if (!/^\/(?:\$[A-Za-z0-9_-]+|invoice\/[A-Za-z0-9_-]+|[A-Za-z0-9_]{2,}bot)\/?$/i.test(url.pathname)) return null;
  return url.href;
 } catch { return null; }
}
export const TELEGRAM_STARS_URL = telegramStarsLink(import.meta.env.VITE_TELEGRAM_STARS_URL);
