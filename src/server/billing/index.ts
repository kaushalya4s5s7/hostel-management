import "server-only";

/** What pages, actions and route handlers may use from billing (ARCHITECTURE.md). */
export {
  continueCycleRun,
  runIdSchema,
  startCycleRun,
  startCycleRunSchema,
  type ContinuedRun,
  type StartedRun,
} from "./runs";
export {
  billingSummary,
  getInvoice,
  getRun,
  invoiceIdSchema,
  listInvoices,
  listBillingProperties,
  listInvoicesSchema,
  listLatestRuns,
  listPendingCorrections,
  type AdjustmentView,
  type BillingProperty,
  type BillingSummary,
  type InvoiceDetail,
  type InvoiceLineView,
  type InvoicePage,
  type InvoiceSummary,
  type PendingCorrectionView,
  type RunView,
} from "./queries";
export { previewCycleRun, type PreviewRow, type RunPreview } from "./preview";
export {
  setBillingSettings,
  setBillingSettingsSchema,
  type BillingSettingsChange,
} from "./settings";
export {
  addStayCharge,
  addStayChargeSchema,
  archiveChargeTemplate,
  archiveChargeTemplateSchema,
  endStayCharge,
  endStayChargeSchema,
  upsertChargeTemplate,
  upsertChargeTemplateSchema,
  type AddedStayCharge,
  type SavedTemplate,
} from "./charges";
export {
  ADHOC_MAX_LINES,
  issueAdhocInvoice,
  issueAdhocInvoiceSchema,
  type IssuedAdhoc,
} from "./adhoc";
export {
  getResidentBilling,
  listChargeTemplates,
  residentBillingSchema,
  searchBillableResidents,
  searchResidentsSchema,
  type BillableResident,
  type BillingStayView,
  type ResidentBilling,
  type StayChargeView,
  type TemplateView,
} from "./resident";
export {
  approveCorrection,
  approveCorrectionSchema,
  createAdjustment,
  createAdjustmentSchema,
  rejectCorrection,
  rejectCorrectionSchema,
  voidInvoice,
  voidInvoiceSchema,
  type CorrectionOutcome,
} from "./corrections";
export { reconcileEndedStay, type ReconciledStay } from "./credits";
// checkout-and-settlement
export { finalizeEndedStay, type FinalBilling } from "./final";
export { invoicePdfSchema, invoicePdfUrl, PDF_URL_SECONDS } from "./invoice-pdf";
export { getOwnInvoice, listOwnInvoices, type OwnInvoiceSummary } from "./portal";
export { amountDue } from "./balance";
export type { BillingDeps } from "./common";
