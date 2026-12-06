/**
 * Wall clock in milliseconds since the Unix epoch, high resolution.
 * Comparable across frames, including the cross-origin YouTube iframe (PRODUCT.md §6.4).
 */
export const wallNowMs = (): number => performance.timeOrigin + performance.now();

/** An event's timeStamp (relative to this frame's time origin) as wall-clock ms. */
export const eventWallMs = (e: Event): number => performance.timeOrigin + e.timeStamp;
