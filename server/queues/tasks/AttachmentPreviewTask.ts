import { Readable } from "node:stream";
import { toError } from "@shared/utils/error";
import type { AttachmentPreviewState } from "@shared/types/attachmentPreviews";
import env from "@server/env";
import { Attachment } from "@server/models";
import Logger from "@server/logging/Logger";
import { attachmentPreviewVersion } from "@server/security/attachmentPreviews";
import Redis from "@server/storage/redis";
import {
  buildAttachmentPreview,
  previewLimits,
} from "@server/utils/attachmentPreviewFiles";
import { BaseTask } from "./base/BaseTask";

interface Props {
  attachmentId: string;
  version: string;
}

/** Build immutable website resources on the isolated worker queue. */
export default class AttachmentPreviewTask extends BaseTask<Props> {
  protected jobId({ version }: Props) {
    return `attachment-preview:${version}`;
  }

  /** Read a bounded source stream and atomically publish its derived website. */
  public async perform({ attachmentId, version }: Props) {
    const key = `ruima:preview:state:${version}`;
    try {
      const attachment = await Attachment.findByPk(attachmentId, {
        rejectOnEmpty: true,
      });
      if (
        attachmentPreviewVersion(attachment) !== version ||
        Number(attachment.size) > previewLimits.upload
      ) {
        throw new Error("Attachment changed or exceeds the preview limit");
      }
      const stream = await attachment.stream;
      if (!stream) {
        throw new Error("Attachment source is unavailable");
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of stream) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buffer.length;
          if (size > previewLimits.upload) {
            throw new Error("Attachment exceeds 50 MiB");
          }
          chunks.push(buffer);
        }
      } finally {
        if (stream instanceof Readable) {
          stream.destroy();
        }
      }
      const result = await buildAttachmentPreview(
        env.RUIMA_PREVIEW_ROOT,
        attachment.name,
        Buffer.concat(chunks)
      );
      await attachment.reload();
      if (attachmentPreviewVersion(attachment) !== version) {
        throw new Error("Attachment changed during preview preparation");
      }
      const state: AttachmentPreviewState = {
        status: "ready",
        version,
        ...result,
        entry:
          attachment.websitePreviewEntry &&
          result.entries.includes(attachment.websitePreviewEntry)
            ? attachment.websitePreviewEntry
            : result.entry,
      };
      await Redis.defaultClient.set(
        key,
        JSON.stringify(state),
        "EX",
        7 * 86400
      );
    } catch (error) {
      Logger.error("Attachment website preparation failed", toError(error), {
        attachmentId,
        version,
      });
      const state: AttachmentPreviewState = {
        status: "failed",
        version,
        error:
          "无法生成网页预览，请检查文件类型、资源大小和ZIP路径，或下载原文件查看。",
      };
      await Redis.defaultClient.set(key, JSON.stringify(state), "EX", 600);
      throw error;
    }
  }
}
