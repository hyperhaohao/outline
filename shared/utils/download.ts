export type DownloadKind = "file-operation" | "attachment";

/** Return a local resumable download entry without credentials or arbitrary redirects. */
export function downloadPath(kind: DownloadKind, id: string): string {
  return `/downloads/${kind}/${encodeURIComponent(id)}`;
}

/** Return the authenticated API endpoint for an allowlisted download kind. */
export function downloadApiPath(kind: DownloadKind, id: string): string {
  const method =
    kind === "attachment" ? "attachments.redirect" : "fileOperations.redirect";
  return `/api/${method}?id=${encodeURIComponent(id)}`;
}
