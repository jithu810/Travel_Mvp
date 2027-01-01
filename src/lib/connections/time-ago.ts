/** "5 min ago" for the last week, then a short date. Same wording as the mobile app. */
export function timeAgo(value: string, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(value)) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 10080) return `${Math.floor(minutes / 1440)} d ago`;
  return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(minutes > 525600 && { year: "numeric" }) });
}

export type DayGroup = "Today" | "Yesterday" | "Earlier";
/** Uses the device's own calendar days, so "Yesterday" starts at midnight. */
export function dayGroup(value: string, now = new Date()): DayGroup {
  const time = Date.parse(value);
  if (time >= new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) return "Today";
  return time >= new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime() ? "Yesterday" : "Earlier";
}
