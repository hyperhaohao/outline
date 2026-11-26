import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import env from "@server/env";
import { Share, Team } from "@server/models";
import Redis from "@server/storage/redis";
import {
  attachmentPreviewVersion,
  previewIdentityVersion,
} from "@server/security/attachmentPreviews";
import {
  buildAttachment,
  buildDocument,
  buildPersonalCollection,
  buildTeam,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();
const originalOrigin = env.RUIMA_PREVIEW_ORIGIN;
const originalRoot = env.RUIMA_PREVIEW_ROOT;

async function fixture() {
  const team = await buildTeam({ sharing: true });
  const user = await buildUser({ teamId: team.id });
  const collection = await buildPersonalCollection(user, { sharing: true });
  const attachment = await buildAttachment({
    teamId: team.id,
    userId: user.id,
    contentType: "text/html",
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: user.id,
    collectionId: collection.id,
    text: `[website.html](${attachment.redirectUrl})`,
  });
  await attachment.update({ documentId: document.id });
  const version = attachmentPreviewVersion(attachment);
  const digest = "a".repeat(64);
  await fs.outputFile(
    path.join(env.RUIMA_PREVIEW_ROOT, digest, "site/index.html"),
    "<button>interactive</button>"
  );
  await fs.outputJson(
    path.join(env.RUIMA_PREVIEW_ROOT, digest, "manifest.json"),
    {}
  );
  await Redis.defaultClient.set(
    `ruima:preview:state:${version}`,
    JSON.stringify({
      status: "ready",
      version,
      digest,
      entries: ["index.html", "pages/detail.html"],
      entry: "index.html",
    }),
    "EX",
    600
  );
  return { user, attachment, document };
}

describe("attachment preview HTTP boundary", () => {
  beforeEach(async () => {
    env.RUIMA_PREVIEW_ORIGIN = "http://preview.example.test";
    env.RUIMA_PREVIEW_ROOT = await fs.mkdtemp(
      path.join(os.tmpdir(), "outline-preview-api-")
    );
  });
  afterEach(async () => {
    await fs.remove(env.RUIMA_PREVIEW_ROOT);
    env.RUIMA_PREVIEW_ORIGIN = originalOrigin;
    env.RUIMA_PREVIEW_ROOT = originalRoot;
  });

  it("issues a scoped website session and authorizes Nginx without app cookies", async () => {
    const { user, attachment } = await fixture();
    const response = await server.post(
      "/api/attachmentPreviews.prepare",
      user,
      { body: { id: attachment.id } }
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.url).toMatch(
      /^http:\/\/preview\.example\.test\/p\/[a-f0-9]{64}\/index.html$/
    );
    expect(data.url).not.toContain(user.jwtSecret);
    const authorized = await server.get("/api/attachmentPreviews.authorize", {
      headers: { "X-Preview-URI": new URL(data.url).pathname },
    });
    expect(authorized.status).toBe(204);
    expect(authorized.headers.get("x-preview-digest")).toBe("a".repeat(64));
  });

  it("loads membership policy for an internal-share reader without granting entry editing", async () => {
    const { user, attachment, document } = await fixture();
    const reader = await buildUser({ teamId: user.teamId });
    const shared = await server.post("/api/shares.create", user, {
      body: { documentId: document.id, enabled: true },
    });
    expect(shared.status).toBe(200);
    const { data: share } = await shared.json();
    const response = await server.post(
      "/api/attachmentPreviews.prepare",
      reader,
      {
        body: { id: attachment.id, documentId: document.id, shareId: share.id },
      }
    );
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.canSelectEntry).toBe(false);
    expect(data.url).toContain("/index.html");
    await Share.update({ internalEnabled: false }, { where: { id: share.id } });
    const denied = await server.get("/api/attachmentPreviews.authorize", {
      headers: { "X-Preview-URI": new URL(data.url).pathname },
    });
    expect(denied.status).toBe(403);
  });

  it("rejects an expired session and encoded traversal", async () => {
    const { user, attachment } = await fixture();
    const response = await server.post(
      "/api/attachmentPreviews.prepare",
      user,
      { body: { id: attachment.id } }
    );
    const { data } = await response.json();
    const traversal = await server.get("/api/attachmentPreviews.authorize", {
      headers: { "X-Preview-URI": `/p/${data.session}/%2e%2e/secret` },
    });
    expect(traversal.status).toBe(403);
    await Redis.defaultClient.del(`ruima:preview:session:${data.session}`);
    const expired = await server.get("/api/attachmentPreviews.authorize", {
      headers: { "X-Preview-URI": new URL(data.url).pathname },
    });
    expect(expired.status).toBe(403);
  });

  it("rejects copied personal references even with a ready cache or previously issued session", async () => {
    const { user, attachment } = await fixture();
    const reader = await buildUser({ teamId: user.teamId });
    const collection = await buildPersonalCollection(reader);
    const copied = await buildDocument({
      teamId: user.teamId,
      userId: reader.id,
      collectionId: collection.id,
      text: `[copied.html](${attachment.redirectUrl})`,
    });
    const denied = await server.post(
      "/api/attachmentPreviews.prepare",
      reader,
      {
        body: { id: attachment.id, documentId: copied.id },
      }
    );
    expect(denied.status).toBe(403);
    const token = "b".repeat(64);
    await Redis.defaultClient.set(
      `ruima:preview:session:${token}`,
      JSON.stringify({
        id: attachment.id,
        documentId: copied.id,
        userId: reader.id,
        teamId: reader.teamId,
        identityVersion: previewIdentityVersion(reader),
        version: attachmentPreviewVersion(attachment),
        digest: "a".repeat(64),
      }),
      "EX",
      600
    );
    const previousSession = await server.get(
      "/api/attachmentPreviews.authorize",
      {
        headers: { "X-Preview-URI": `/p/${token}/index.html` },
      }
    );
    expect(previousSession.status).toBe(403);
  });

  it("rechecks reader and workspace suspension as well as attachment changes", async () => {
    const { user, attachment } = await fixture();
    const response = await server.post(
      "/api/attachmentPreviews.prepare",
      user,
      { body: { id: attachment.id } }
    );
    const { data } = await response.json();
    const authorizeUrl = () =>
      server.get("/api/attachmentPreviews.authorize", {
        headers: { "X-Preview-URI": new URL(data.url).pathname },
      });
    await user.update({ suspendedAt: new Date() });
    expect((await authorizeUrl()).status).toBe(403);
    await user.update({ suspendedAt: null });
    expect((await authorizeUrl()).status).toBe(204);
    await Team.update(
      { suspendedAt: new Date() },
      { where: { id: user.teamId } }
    );
    expect((await authorizeUrl()).status).toBe(403);
    await Team.update({ suspendedAt: null }, { where: { id: user.teamId } });
    expect((await authorizeUrl()).status).toBe(204);
    await attachment.update({ size: Number(attachment.size) + 1 });
    expect(
      (
        await server.get("/api/attachmentPreviews.authorize", {
          headers: { "X-Preview-URI": new URL(data.url).pathname },
        })
      ).status
    ).toBe(403);
  });

  it("persists the editor's entry choice without changing the source version", async () => {
    const { user, attachment } = await fixture();
    const before = attachmentPreviewVersion(attachment);
    const response = await server.post("/api/attachmentPreviews.select", user, {
      body: { id: attachment.id, entry: "pages/detail.html" },
    });
    expect(response.status).toBe(200);
    await attachment.reload();
    expect(attachment.websitePreviewEntry).toBe("pages/detail.html");
    expect(attachmentPreviewVersion(attachment)).toBe(before);
  });
});
