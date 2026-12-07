import { randomUUID } from "node:crypto";
import { Readable, Transform } from "node:stream";
import sanitizeFilename from "sanitize-filename";
import { FileOperationFormat } from "@shared/types";
import { exportContentType, exportFilename } from "@shared/utils/exportFile";
import { identityFromContext, recordAudit } from "./audit";
import { exportAuditMetadata } from "./exportAuditMetadata";
import type { APIContext } from "@server/types";
import {
  AuthorizationError,
  InvalidRequestError,
  NotFoundError,
} from "@server/errors";
import { Document, type FileOperation } from "@server/models";
import FileStorage from "@server/storage/files";
import { sequelize } from "@server/storage/database";
import {
  authorizeApprovalCredential,
  validateApprovedFileOperation,
} from "./exportApprovalAuthorization";

/** Resolves the suggested filename for an authorized export. */
async function getDownloadFilename(operation: FileOperation): Promise<string> {
  const fallback = exportFilename(operation.format);
  if (operation.format !== FileOperationFormat.DOCX || !operation.documentId) {
    return fallback;
  }

  const document = await Document.unscoped().findOne({
    where: { id: operation.documentId, teamId: operation.teamId },
    attributes: ["title"],
  });
  const title = sanitizeFilename(
    (document?.title ?? "").trim().replace(/\.docx$/i, ""),
    { replacement: "_" }
  );
  if (!title) {
    return fallback;
  }

  // Reserve five bytes for ".docx" and keep multibyte characters intact.
  const stem = Buffer.alloc(250);
  const { written } = new TextEncoder().encodeInto(title, stem);
  return `${stem.toString("utf8", 0, written)}.docx`;
}

/** 单次下载会话绑定当前账号及文件，在十分钟内允许Range重试，不生成匿名签名URL。 */
export async function sendApprovedDownload(
  ctx: APIContext,
  operation: FileOperation
): Promise<void> {
  if (!ctx.state.auth.user.isAdmin || operation.options?.approvalId) {
    await sequelize.transaction(async (transaction) => {
      const approved = await validateApprovedFileOperation(
        ctx.state.auth.user,
        operation
      );
      await authorizeApprovalCredential(ctx, approved.resourceType);
      await approved.reload({ transaction, lock: transaction.LOCK.UPDATE });
      await validateApprovedFileOperation(ctx.state.auth.user, operation);
      if (
        approved.downloadStartedAt &&
        Date.now() - approved.downloadStartedAt.getTime() > 10 * 60 * 1000
      ) {
        throw AuthorizationError("本次下载会话已结束，请重新申请");
      }
      if (!approved.downloadStartedAt) {
        await approved.update(
          { downloadStartedAt: new Date() },
          { transaction }
        );
      }
    });
  }
  let start = 0;
  let end = operation.size - 1;
  const range = ctx.get("Range");
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
      throw InvalidRequestError("仅支持单一字节范围");
    }
    if (!match[1]) {
      start = Math.max(0, operation.size - Number(match[2]));
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(end, Number(match[2])) : end;
    }
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start > end ||
      start < 0 ||
      start >= operation.size
    ) {
      ctx.status = 416;
      ctx.set("Content-Range", `bytes */${operation.size}`);
      return;
    }
    ctx.status = 206;
    ctx.set("Content-Range", `bytes ${start}-${end}/${operation.size}`);
  }
  const filename = await getDownloadFilename(operation);
  const stream = await FileStorage.getFileStream(
    operation.key,
    range ? { start, end } : undefined
  );
  if (!stream) {
    throw NotFoundError();
  }
  ctx.set("Cache-Control", "private, no-store");
  ctx.set("Accept-Ranges", "bytes");
  ctx.set("Content-Length", String(end - start + 1));
  ctx.type = exportContentType(operation.format);
  ctx.attachment(filename);
  const identity = identityFromContext(ctx)!;
  const metadata = {
    ...exportAuditMetadata(operation),
    transferId: randomUUID(),
    phase: range ? "range" : "full",
  };
  try {
    await recordAudit(
      identity,
      {
        ...metadata,
        operation: "export.download",
        result: "allowed",
        returnedBytes: 0,
      },
      true
    );
  } catch (error) {
    if (stream instanceof Readable) {
      stream.destroy();
    } else {
      stream.unpipe();
    }
    throw error;
  }
  let bytes = 0;
  let ended = false;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      callback(null, chunk);
    },
  });
  const finish = (complete: boolean) => {
    if (ended) {
      return;
    }
    ended = true;
    if (!complete) {
      if (stream instanceof Readable) {
        stream.destroy();
      } else {
        stream.unpipe();
      }
    }
    void recordAudit(identity, {
      ...metadata,
      operation: "export.download",
      result: complete ? "complete" : "failed",
      returnedBytes: bytes,
      reason: complete ? "response_finished" : "response_interrupted",
    });
  };
  stream.once("error", (error) => {
    counter.destroy(error);
    finish(false);
  });
  counter.once("error", () => finish(false));
  ctx.res.once("finish", () => finish(ctx.res.writableFinished));
  ctx.res.once("close", () => {
    if (!ctx.res.writableFinished) {
      finish(false);
    }
  });
  ctx.body = stream.pipe(counter);
}
