/** State of an immutable, derived attachment website. */
export interface AttachmentPreviewState {
  status: "queued" | "ready" | "failed";
  version: string;
  digest?: string;
  entries?: string[];
  entry?: string;
  error?: string;
}
