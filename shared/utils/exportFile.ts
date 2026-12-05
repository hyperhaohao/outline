import { FileOperationFormat } from "../types/fileOperations";

/** Returns the content type of a generated export file. */
export function exportContentType(format: FileOperationFormat): string {
  return format === FileOperationFormat.DOCX
    ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    : "application/zip";
}

/** Returns the download name without exposing storage paths. */
export function exportFilename(format: FileOperationFormat): string {
  return format === FileOperationFormat.DOCX ? "export.docx" : "export.zip";
}
