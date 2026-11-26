import { UserRole } from "@shared/types";
import {
  buildAttachment,
  buildDocument,
  buildPersonalCollection,
  buildTeam,
  buildUser,
} from "@server/test/factories";
import { Share } from "@server/models";
import { getTestServer } from "@server/test/support";
import {
  attachmentPreviewVersion,
  authorizeAttachmentPreview,
} from "./attachmentPreviews";

const server = getTestServer();

async function fixture() {
  const team = await buildTeam({ sharing: true });
  const owner = await buildUser({ teamId: team.id, role: UserRole.Viewer });
  const other = await buildUser({ teamId: team.id });
  const collection = await buildPersonalCollection(owner, { sharing: true });
  const attachment = await buildAttachment({
    teamId: team.id,
    userId: owner.id,
    contentType: "text/html",
  });
  const document = await buildDocument({
    teamId: team.id,
    userId: owner.id,
    collectionId: collection.id,
    text: `[website.html](${attachment.redirectUrl})`,
  });
  await attachment.update({ documentId: document.id });
  return { owner, other, document, attachment, team };
}

describe("website preview authorization", () => {
  it("allows the document owner but not another workspace member", async () => {
    const { owner, other, attachment, document } = await fixture();
    await expect(
      authorizeAttachmentPreview(owner, { id: attachment.id })
    ).resolves.toHaveProperty("document.id", document.id);
    await expect(
      authorizeAttachmentPreview(other, { id: attachment.id })
    ).rejects.toThrow();
  });

  it("requires a real reference in the requested document", async () => {
    const { owner, document, team } = await fixture();
    const unrelated = await buildAttachment({
      teamId: team.id,
      userId: owner.id,
      documentId: document.id,
    });
    await expect(
      authorizeAttachmentPreview(owner, { id: unrelated.id })
    ).rejects.toThrow();
  });

  it("does not grant another person's personal attachment through a copied reference", async () => {
    const { other, attachment, team } = await fixture();
    const collection = await buildPersonalCollection(other);
    const copied = await buildDocument({
      teamId: team.id,
      userId: other.id,
      collectionId: collection.id,
      text: `[copied.html](${attachment.redirectUrl})`,
    });
    const original = await server.get(
      `/api/attachments.redirect?id=${attachment.id}`,
      other,
      { redirect: "manual" }
    );
    expect(original.status).toBe(403);
    await expect(
      authorizeAttachmentPreview(other, {
        id: attachment.id,
        documentId: copied.id,
      })
    ).rejects.toThrow();
  });

  it("rejects Guest, suspended users and foreign workspace users", async () => {
    const { owner, team, attachment } = await fixture();
    const guest = await buildUser({ teamId: team.id, role: UserRole.Guest });
    const foreign = await buildUser();
    await expect(
      authorizeAttachmentPreview(guest, { id: attachment.id })
    ).rejects.toThrow();
    await expect(
      authorizeAttachmentPreview(foreign, { id: attachment.id })
    ).rejects.toThrow();
    await owner.update({ suspendedAt: new Date() });
    await expect(
      authorizeAttachmentPreview(owner, { id: attachment.id })
    ).rejects.toThrow();
  });

  it("rechecks internal sharing on each read and rejects a closed share", async () => {
    const { owner, other, attachment, document } = await fixture();
    const response = await server.post("/api/shares.create", owner, {
      body: { documentId: document.id, enabled: true },
    });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    const resource = {
      id: attachment.id,
      documentId: document.id,
      shareId: data.id,
    };
    await expect(
      authorizeAttachmentPreview(other, resource)
    ).resolves.toHaveProperty("attachment.id", attachment.id);
    const share = await Share.findByPk(data.id, { rejectOnEmpty: true });
    await share.update({ internalEnabled: false });
    await expect(authorizeAttachmentPreview(other, resource)).rejects.toThrow();
  });

  it("keeps saved entry selection outside immutable source versioning", async () => {
    const { attachment } = await fixture();
    const before = attachmentPreviewVersion(attachment);
    await attachment.update(
      { websitePreviewEntry: "pages/a.html" },
      { silent: true }
    );
    expect(attachmentPreviewVersion(attachment)).toBe(before);
    await attachment.update({ size: Number(attachment.size) + 1 });
    expect(attachmentPreviewVersion(attachment)).not.toBe(before);
  });
});
