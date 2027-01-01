/** The mobile app's reasons (travel-mvp-mobile/src/components/safety/report-form.tsx), as the database accepts them. */
export const reportReasons = [
  { value: 'spam', label: 'Spam' }, { value: 'harassment', label: 'Harassment' },
  { value: 'inappropriate', label: 'Inappropriate' }, { value: 'other', label: 'Something else' },
] as const;
export type ReportReason = (typeof reportReasons)[number]['value'];
export const reportDetailsLimit = 500;
