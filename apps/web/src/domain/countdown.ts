/**
 * AC-14-6: time left until expiresAt on the server's clock. The response carries serverTime;
 * the client clock only measures how long ago the response arrived, so a wrong client clock
 * does not change the countdown.
 */
export function remainingMs(
  order: { expiresAt: string; serverTime: string },
  receivedAtMs: number,
  nowMs: number,
): number {
  const serverNow = Date.parse(order.serverTime) + (nowMs - receivedAtMs);
  return Math.max(0, Date.parse(order.expiresAt) - serverNow);
}

/** 475000 → "7:55". Rounds up, so "0:00" means the window has really closed. */
export function formatRemaining(ms: number): string {
  const totalSeconds = Math.ceil(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}
