// Which subscription covers a field of the `instagram` webhook object.
// With Facebook Login the application subscribes the linked Page, not the Instagram account:
// docs: instagram-platform/webhooks/setup.md#enable-subscriptions
// The Page edge knows some of these fields under its own names:
// docs: business-messaging/messenger-platform/webhooks.md
const PAGE_FIELD_NAMES: Readonly<Record<string, string>> = {
  messaging_seen: 'message_reads',
  message_edit: 'message_edits',
};

export function coversInstagramField(subscribedFields: readonly string[], field: string, viaPage: boolean): boolean {
  if (subscribedFields.includes(field)) return true;
  const pageName = viaPage ? PAGE_FIELD_NAMES[field] : undefined;
  return pageName !== undefined && subscribedFields.includes(pageName);
}
