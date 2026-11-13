import Router from "@koa/router";
import { z } from "zod";
import { AuthenticationType } from "@shared/types";
import { loadAuthorizedNavigation } from "@server/commands/authorizedNavigation";
import auth from "@server/middlewares/authentication";
import validate from "@server/middlewares/validate";
import type { APIContext } from "@server/types";
import { BaseSchema } from "./schema";

const schema = BaseSchema.extend({
  body: z.object({ collectionId: z.string().uuid().optional() }).strict(),
});
const router = new Router();

router.post(
  "navigation.collections",
  auth({ type: AuthenticationType.APP }),
  validate(schema),
  async (ctx: APIContext<z.infer<typeof schema>>) => {
    ctx.set("Cache-Control", "private, no-store");
    ctx.body = {
      data: await loadAuthorizedNavigation(
        ctx.state.auth.user,
        ctx.input.body.collectionId
      ),
    };
  }
);

export default router;
