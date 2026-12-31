/**
 * Next's cache serves an entry of any age once while it refreshes, so on a quiet site the
 * first visitor could get hours-old data. With this number in the key, an entry can only be
 * found in the time slot that stored it, so nothing older than the limit is ever served.
 */
export const timeSlot = (limitSeconds: number, now = Date.now()) => Math.floor(now / (limitSeconds * 1000));
