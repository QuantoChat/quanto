/**
 * Telegram app credentials from my.telegram.org/apps. They are public by design:
 * every Telegram web client ships them in its code. Empty until the app is registered.
 */
const API_ID = 0;
const API_HASH = "";

export const TG_API_ID = Number(import.meta.env.VITE_TG_API_ID) || API_ID;
export const TG_API_HASH = String(import.meta.env.VITE_TG_API_HASH || API_HASH);
/** Telegram's separate test servers (test accounts only), for automated tests. */
export const TG_TEST = import.meta.env.VITE_TG_TEST === "1";
export const tgConfigured = TG_API_ID > 0 && /^[0-9a-f]{32}$/i.test(TG_API_HASH);
