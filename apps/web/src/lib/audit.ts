export type AuditEventView = {
  id: number;
  at: string;
  kind: string;
  actor: { id: string; username: string } | null;
  subject: { id: string; username: string } | null;
  reason: string | null;
  payload: Record<string, unknown>;
};

/** Filter options. Keep in step with core `AUDIT_KINDS`. */
export const kindOptions: { value: string; label: string }[] = [
  { value: "account.signed_up", label: "Signed up" },
  { value: "account.approved", label: "Approved" },
  { value: "account.rejected", label: "Rejected" },
  { value: "account.frozen", label: "Frozen" },
  { value: "account.unfrozen", label: "Unfrozen" },
  { value: "account.password_reset", label: "Password reset" },
  { value: "account.admin_created", label: "Admin created" },
];

/** The headline of an Audit event, e.g. "admin approved bob". Unknown kinds fall back to the raw kind. */
export const describeEvent = (e: AuditEventView): string => {
  const actor = e.actor?.username ?? "someone";
  const subject = e.subject?.username ?? "someone";
  switch (e.kind) {
    case "account.signed_up":
      return `${actor} signed up`;
    case "account.approved":
      return `${actor} approved ${subject}`;
    case "account.rejected":
      return `${actor} rejected ${subject}`;
    case "account.frozen":
      return `${actor} froze ${subject}`;
    case "account.unfrozen":
      return `${actor} unfroze ${subject}`;
    case "account.password_reset":
      return `${actor} reset the password of ${subject}`;
    case "account.admin_created":
      return `${actor} created admin ${subject}`;
    default:
      return `${actor}: ${e.kind}`;
  }
};
