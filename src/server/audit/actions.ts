/**
 * The audited actions and how the activity page names them (spec identity-and-access "Audit",
 * AC14). The keys are also the allow-list of the page's action filter, so a feature that records
 * a new action adds it here in the same change. Names follow `recordAudit`'s `<entity>.<verb>`.
 */
export const AUDIT_ACTIONS = {
  "organization.created": "Organisation created",
  "invitation.created": "Invitation sent",
  "invitation.resent": "Invitation re-sent",
  "invitation.revoked": "Invitation revoked",
  "invitation.accepted": "Invitation accepted",
  "membership.role_changed": "Member's role changed",
  "membership.revoked": "Member revoked",
  "membership.role_switched": "Active role switched",
  "membership.scope_changed": "Member's properties changed",
  "property.created": "Property created",
  "property.updated": "Property updated",
  "property.archived": "Property archived",
  "block.created": "Block added",
  "block.updated": "Block renamed",
  "floor.created": "Floor added",
  "floor.updated": "Floor changed",
  "room_type.created": "Room type added",
  "room_type.updated": "Room type changed",
  "rate_card.created": "Rate added",
  "room.created": "Room added",
  "bed.added": "Beds added",
  "bed.archived": "Bed archived",
  "bed.condition_changed": "Bed condition changed",
  // --- track A (residents) ---
  "resident.created": "Resident added",
  "resident.updated": "Resident updated",
  "resident.invited": "Resident invited",
  "resident.onboarding_saved": "Onboarding step saved",
  "resident.onboarding_submitted": "Onboarding submitted",
  "resident.verification_changed": "Verification changed",
  "document.uploaded": "Document uploaded",
  "document.viewed": "Identity document viewed",
  "resident.duplicate_confirmed": "Resident added after a duplicate warning",
  // --- end track A ---
  "mfa.enabled": "MFA turned on",
  "mfa.disabled": "MFA turned off",
  "session.ended": "Sessions ended",
  "demo.seeded": "Demo data reset",
  "demo.retired": "Demo organisation retired",
  "subscription.plan_changed": "Plan changed",
  "subscription.trial_extended": "Trial extended",
  "subscription.renewed": "Subscription renewed",
  "subscription.status_set": "Subscription status set",
  "support.case_opened": "Support case opened",
  "support.message_posted": "Support message posted",
  "support.case_status_set": "Support case status set",
  "support.access_granted": "Support access granted",
  "support.access_revoked": "Support access revoked",
  "support.accessed": "Support accessed the organisation",
  // feature 4 (allocation)
  "stay.held": "Bed held",
  "stay.assigned": "Bed assigned",
  "stay.cancelled": "Allocation cancelled",
  "stay.checked_in": "Resident checked in",
  "stay.transferred": "Resident transferred",
  // feature 8 (maintenance)
  "ticket.created": "Ticket raised",
  "ticket.assigned": "Ticket assigned",
  "ticket.priority_changed": "Ticket priority changed",
  "ticket.status_changed": "Ticket status changed",
  "ticket.reopened": "Ticket reopened",
  "ticket.photo_added": "Ticket photo added",
  "task.created": "Task created",
  "task.updated": "Task updated",
  // billing
  "billing_settings.updated": "Billing settings changed",
  "charge_template.saved": "Charge template saved",
  "charge_template.archived": "Charge template archived",
  "stay_charge.added": "Charge added to a stay",
  "stay_charge.ended": "Charge on a stay ended",
  "cycle_run.started": "Billing run started",
  "invoice.issued": "Invoice issued",
  "invoice.adjusted": "Invoice adjusted",
  "invoice.credited": "Invoice credited for days after a stay ended",
  "invoice.late_fee_added": "Late fee added",
  "invoice.voided": "Invoice voided",
  "correction.requested": "Correction requested",
  "correction.approved": "Correction approved",
  "correction.rejected": "Correction rejected",
  // communications
  "announcement.published": "Announcement published",
  "announcement.emails_retried": "Announcement emails retried",
  "notification.preference_changed": "Notification preference changed",
  // subscriptions part 2
  "org_export.requested": "Organisation export requested",
  "org_export.ready": "Organisation export ready",
  "org_export.failed": "Organisation export failed",
  "org_export.downloaded": "Organisation export downloaded",
  "org.closed": "Organisation closed",
  "org.reopened": "Organisation reopened",
  "org.purged": "Organisation data deleted",
  // payments-and-ledger
  "payment.recorded": "Payment recorded",
  "payment.reversed": "Payment reversed",
  "payment.started": "Online payment started",
  "payment.succeeded": "Online payment succeeded",
  "payment.failed": "Payment failed",
  "payment.claimed": "Payment reported by a resident",
  "payment.proof_reviewed": "Payment proof reviewed",
  "provider_settlement.synced": "Provider settlements fetched",
  "provider_settlement.matched": "Provider settlement matched",
  // communications part 2
  "reminders.queued": "Dues reminders queued",
  "reminders.emails_retried": "Reminder emails retried",
  "announcement.scheduled": "Announcement scheduled",
  "announcement.schedule_cancelled": "Scheduled announcement cancelled",
  "announcement.schedule_failed": "Scheduled announcement not published",
  // dashboard-and-reports
  "expense.recorded": "Expense recorded",
  "expense.voided": "Expense voided",
  "expense.receipt_attached": "Expense receipt attached",
  "report_export.requested": "Report export requested",
  "report_export.downloaded": "Report export downloaded",
  // checkout-and-settlement
  "notice.submitted": "Notice given",
  "notice.withdrawn": "Notice withdrawn",
  "stay.exited": "Resident moved out",
  "settlement.prepared": "Settlement prepared",
  "settlement.evidence_added": "Settlement evidence added",
  "settlement.submitted": "Settlement submitted for approval",
  "settlement.disputed": "Settlement disputed",
  "settlement.returned": "Settlement returned",
  "settlement.approved": "Settlement approved",
  "refund.recorded": "Refund recorded",
  // bulk-import
  "import_batch.created": "Import started",
  "import_batch.mapped": "Import columns mapped",
  "import_batch.reviewed": "Import duplicates reviewed",
  "import_batch.cancelled": "Import cancelled",
  "import_batch.commit_started": "Import commit started",
  "import_batch.committed": "Import committed",
  "import_batch.failed": "Import failed",
} as const satisfies Record<string, string>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function isAuditAction(value: string): value is AuditAction {
  return Object.hasOwn(AUDIT_ACTIONS, value);
}

/**
 * An action in words. One not catalogued (yet) still reads as text: `resident.checked_out` →
 * "Resident checked out".
 */
export function actionLabel(action: string): string {
  if (isAuditAction(action)) return AUDIT_ACTIONS[action];
  const words = action.replace(/[._]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
