import type { Next } from "koa";
import type { AppContext } from "@server/types";
import { downloadPath, type DownloadKind } from "@shared/utils/download";

/** Send interactive browser failures to a login-aware entry, preserving API and Range semantics. */
export function downloadLogin() {
  return async (ctx: AppContext, next: Next) => {
    const method = ctx.path.split("/").pop();
    const kind: DownloadKind | undefined =
      method === "fileOperations.redirect"
        ? "file-operation"
        : method === "attachments.redirect"
          ? "attachment"
          : undefined;
    if (!kind) {
      return next();
    }
    try {
      await next();
    } catch (error) {
      const id = ctx.query.id;
      const status =
        error && typeof error === "object" && "status" in error
          ? Number(error.status)
          : 500;
      if (
        ctx.method !== "GET" ||
        ctx.get("Range") ||
        !ctx.get("Accept").includes("text/html") ||
        typeof id !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(id) ||
        ![401, 403, 404].includes(status)
      ) {
        throw error;
      }
      const anonymous = !ctx.state.auth?.user;
      const reason =
        status === 404 ? "unavailable" : anonymous ? "" : "permission";
      ctx.set("Cache-Control", "private, no-store");
      ctx.redirect(downloadPath(kind, id) + (reason ? `?error=${reason}` : ""));
    }
  };
}
