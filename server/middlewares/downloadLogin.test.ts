import { randomUUID } from "node:crypto";
import {
  FileOperationType,
  FileOperationState,
  FileOperationFormat,
} from "@shared/types";
import { FileOperation, Event } from "@server/models";
import {
  buildAdmin,
  buildAttachment,
  buildDocument,
  buildTeam,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";

const server = getTestServer();
describe("Browser downloads require login in that browser", () => {
  it("redirects an unauthenticated browser export to a resumable entry without credentials", async () => {
    const id = randomUUID();
    const response = await server.fetch(
      `/api/fileOperations.redirect?id=${id}`,
      { headers: { Accept: "text/html" }, redirect: "manual" }
    );
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).pathname).toBe(
      `/downloads/file-operation/${id}`
    );
    const api = await server.fetch(`/api/fileOperations.redirect?id=${id}`, {
      headers: { Accept: "application/json" },
      redirect: "manual",
    });
    expect(api.status).toBe(401);
    expect(api.headers.get("location")).toBeNull();
    const resume = await server.fetch(`/api/fileOperations.redirect?id=${id}`, {
      headers: { Accept: "text/html", Range: "bytes=0-99" },
      redirect: "manual",
    });
    expect(resume.status).toBe(401);
  });

  it("prompts login for a private attachment, while an image request still gets an API error", async () => {
    const team = await buildTeam();
    const admin = await buildAdmin({ teamId: team.id });
    const document = await buildDocument({ teamId: team.id, userId: admin.id });
    const attachment = await buildAttachment({
      teamId: team.id,
      userId: admin.id,
      documentId: document.id,
    });
    const response = await server.fetch(
      `/api/attachments.redirect?id=${attachment.id}`,
      { headers: { Accept: "text/html" }, redirect: "manual" }
    );
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).pathname).toBe(
      `/downloads/attachment/${attachment.id}`
    );
    const image = await server.fetch(
      `/api/attachments.redirect?id=${attachment.id}`,
      { headers: { Accept: "image/png" }, redirect: "manual" }
    );
    expect(image.status).toBe(403);
    expect(image.headers.get("location")).toBeNull();
  });

  it("an authenticated denial is shown as denied and its export audit remains recorded", async () => {
    const team = await buildTeam();
    const owner = await buildAdmin({ teamId: team.id });
    const other = await buildAdmin();
    const task = await FileOperation.create({
      teamId: team.id,
      userId: owner.id,
      type: FileOperationType.Export,
      state: FileOperationState.Complete,
      format: FileOperationFormat.DOCX,
      key: "synthetic.docx",
      size: 4,
    });
    const response = await server.fetch(
      `/api/fileOperations.redirect?id=${task.id}`,
      other,
      { headers: { Accept: "text/html" }, redirect: "manual" }
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(
      /\?error=(permission|unavailable)$/
    );
    expect(
      await Event.count({
        where: {
          teamId: other.teamId,
          name: "security.audit",
          "data.result": "denied",
        },
      })
    ).toBeGreaterThan(0);
  });
});
