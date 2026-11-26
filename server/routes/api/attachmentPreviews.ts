import { randomBytes } from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import httpErrors from "http-errors";
import { EmptyResultError } from "sequelize";
import Router from "@koa/router";
import { z } from "zod";
import { AuthenticationType } from "@shared/types";
import env from "@server/env";
import {
  AuthorizationError,
  InvalidRequestError,
  NotFoundError,
} from "@server/errors";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import { User } from "@server/models";
import { authorize, can } from "@server/policies";
import AttachmentPreviewTask from "@server/queues/tasks/AttachmentPreviewTask";
import {
  attachmentPreviewVersion,
  authorizeAttachmentPreview,
  previewIdentityVersion,
} from "@server/security/attachmentPreviews";
import { identityFromContext, recordAudit } from "@server/security/audit";
import Redis from "@server/storage/redis";
import type { APIContext } from "@server/types";
import { validatePreviewPath } from "@server/utils/attachmentPreviewFiles";
import { BaseSchema } from "./schema";

const router = new Router();
const resource = z.object({
  id: z.uuid(),
  documentId: z.uuid().optional(),
  shareId: z.string().min(1).max(255).optional(),
});
const prepareSchema = BaseSchema.extend({
  body: resource.extend({ entry: z.string().max(1024).optional() }),
});
const stateSchema = z.object({
  status: z.enum(["queued", "ready", "failed"]),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  entries: z.array(z.string()).optional(),
  entry: z.string().optional(),
  error: z.string().optional(),
});
const sessionSchema = resource.extend({
  userId: z.uuid(),
  teamId: z.uuid(),
  identityVersion: z.string(),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const tokenSchema = BaseSchema.extend({
  body: z.object({ session: z.string().regex(/^[a-f0-9]{64}$/) }),
});

function previewOrigin() {
  if (!env.RUIMA_PREVIEW_ORIGIN) {
    throw InvalidRequestError("网页预览入口尚未配置");
  }
  const url = new URL(env.RUIMA_PREVIEW_ORIGIN);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.origin === new URL(env.URL).origin ||
    url.username ||
    url.password
  ) {
    throw InvalidRequestError("网页预览必须使用独立来源");
  }
  return url.origin;
}

async function readSession(token: string) {
  const raw = await Redis.defaultClient.get(`ruima:preview:session:${token}`);
  if (!raw) {
    throw AuthorizationError("网页预览已过期，请回到知识库刷新预览");
  }
  const session = sessionSchema.parse(JSON.parse(raw));
  const user = await User.scope("withTeam").findByPk(session.userId, {
    rejectOnEmpty: true,
  });
  if (
    user.teamId !== session.teamId ||
    previewIdentityVersion(user) !== session.identityVersion
  ) {
    throw AuthorizationError();
  }
  const { attachment } = await authorizeAttachmentPreview(user, session);
  if (attachmentPreviewVersion(attachment) !== session.version) {
    throw AuthorizationError("附件已替换，请重新生成预览");
  }
  return { session, user };
}

router.post(
  "attachmentPreviews.prepare",
  auth({ type: AuthenticationType.APP }),
  validate(prepareSchema),
  async (ctx: APIContext<z.infer<typeof prepareSchema>>) => {
    const origin = previewOrigin();
    const { user } = ctx.state.auth;
    const input = ctx.input.body;
    const { attachment, document } = await authorizeAttachmentPreview(
      user,
      input
    );
    const version = attachmentPreviewVersion(attachment);
    const key = `ruima:preview:state:${version}`;
    let raw = await Redis.defaultClient.get(key);
    if (!raw) {
      const queued = { status: "queued", version };
      const acquired = await Redis.defaultClient.set(
        key,
        JSON.stringify(queued),
        "EX",
        600,
        "NX"
      );
      if (acquired) {
        try {
          await new AttachmentPreviewTask().schedule(
            { attachmentId: attachment.id, version },
            { removeOnComplete: true, removeOnFail: true }
          );
        } catch (error) {
          await Redis.defaultClient.del(key);
          throw error;
        }
      }
      raw = (await Redis.defaultClient.get(key)) ?? JSON.stringify(queued);
    }
    const state = stateSchema.parse(JSON.parse(raw));
    if (state.status !== "ready" || !state.digest) {
      ctx.body = {
        data: { ...state, canSelectEntry: can(user, "update", document) },
      };
      return;
    }
    if (
      !(await fs.pathExists(
        path.join(env.RUIMA_PREVIEW_ROOT, state.digest, "manifest.json")
      ))
    ) {
      await Redis.defaultClient.del(key);
      ctx.body = { data: { status: "queued", version } };
      return;
    }
    const entry = input.entry ?? state.entry;
    if (!entry) {
      ctx.body = {
        data: { ...state, canSelectEntry: can(user, "update", document) },
      };
      return;
    }
    if (!state.entries?.includes(entry)) {
      throw InvalidRequestError("请选择包内实际存在的HTML入口");
    }
    const token = randomBytes(32).toString("hex");
    const session = {
      id: attachment.id,
      documentId: document.id,
      shareId: input.shareId,
      userId: user.id,
      teamId: user.teamId,
      identityVersion: previewIdentityVersion(user),
      version,
      digest: state.digest,
    };
    await Redis.defaultClient.set(
      `ruima:preview:session:${token}`,
      JSON.stringify(session),
      "EX",
      600
    );
    const identity = identityFromContext(ctx);
    if (identity) {
      await recordAudit(identity, {
        operation: "attachment.preview",
        result: "allowed",
        targetIds: [attachment.id, document.id],
      });
    }
    ctx.set("Cache-Control", "private, no-store");
    ctx.body = {
      data: {
        ...state,
        canSelectEntry: can(user, "update", document),
        entry,
        session: token,
        url: `${origin}/p/${token}/${entry.split("/").map(encodeURIComponent).join("/")}`,
      },
    };
  }
);

router.post(
  "attachmentPreviews.select",
  auth({ type: AuthenticationType.APP }),
  validate(prepareSchema),
  async (ctx: APIContext<z.infer<typeof prepareSchema>>) => {
    const { user } = ctx.state.auth;
    const { attachment, document } = await authorizeAttachmentPreview(
      user,
      ctx.input.body
    );
    authorize(user, "update", document);
    const key = `ruima:preview:state:${attachmentPreviewVersion(attachment)}`;
    const raw = await Redis.defaultClient.get(key);
    if (!raw) {
      throw NotFoundError();
    }
    const state = stateSchema.parse(JSON.parse(raw));
    if (
      !ctx.input.body.entry ||
      !state.entries?.includes(ctx.input.body.entry)
    ) {
      throw InvalidRequestError("无效的站点入口");
    }
    state.entry = ctx.input.body.entry;
    await attachment.update(
      { websitePreviewEntry: state.entry },
      { silent: true }
    );
    await Redis.defaultClient.set(key, JSON.stringify(state), "EX", 7 * 86400);
    ctx.body = { success: true };
  }
);

router.post(
  "attachmentPreviews.retry",
  auth({ type: AuthenticationType.APP }),
  validate(prepareSchema),
  async (ctx: APIContext<z.infer<typeof prepareSchema>>) => {
    const { attachment } = await authorizeAttachmentPreview(
      ctx.state.auth.user,
      ctx.input.body
    );
    const key = `ruima:preview:state:${attachmentPreviewVersion(attachment)}`;
    const raw = await Redis.defaultClient.get(key);
    if (raw && stateSchema.parse(JSON.parse(raw)).status === "failed") {
      await Redis.defaultClient.del(key);
    }
    ctx.body = { success: true };
  }
);

router.post(
  "attachmentPreviews.renew",
  auth({ type: AuthenticationType.APP }),
  validate(tokenSchema),
  async (ctx: APIContext<z.infer<typeof tokenSchema>>) => {
    const { session } = await readSession(ctx.input.body.session);
    if (session.userId !== ctx.state.auth.user.id) {
      throw AuthorizationError();
    }
    await Redis.defaultClient.expire(
      `ruima:preview:session:${ctx.input.body.session}`,
      600
    );
    ctx.body = { success: true };
  }
);

// Nginx calls this endpoint for every resource; no knowledge-base cookie is forwarded.
router.get("attachmentPreviews.authorize", async (ctx) => {
  previewOrigin();
  const uri = ctx.get("X-Preview-URI");
  const match = /^\/p\/([a-f0-9]{64})\/([^?]*)(?:\?.*)?$/.exec(uri);
  if (!match) {
    throw AuthorizationError();
  }
  try {
    validatePreviewPath(
      decodeURIComponent(match[2]).replace(/\/$/, "") || "index.html"
    );
  } catch {
    throw AuthorizationError();
  }
  const { session } = await readSession(match[1]).catch((error: unknown) => {
    // auth_request accepts only 2xx/401/403; missing or revoked resources are denials.
    if (
      error instanceof EmptyResultError ||
      (httpErrors.isHttpError(error) && error.status < 500)
    ) {
      throw AuthorizationError();
    }
    throw error;
  });
  ctx.set("X-Preview-Digest", session.digest);
  ctx.set("Cache-Control", "private, no-store");
  ctx.status = 204;
});

export default router;
