// Notification links come from the server, so only these are followed. Any other link gets no button.
export type NotificationLink = { label: string; href: string };

const journeyPath = /^\/journey\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** "/app-update" is for the mobile app only and has no button here. */
export function notificationLink(link: string | null): NotificationLink | null {
  if (link === "/discover") return { label: "Explore journeys", href: link };
  if (link === "/create") return { label: "Create a journey", href: link };
  return link && journeyPath.test(link) ? { label: "View journey", href: link } : null;
}
