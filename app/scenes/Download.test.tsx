import { act, type ButtonHTMLAttributes } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route } from "react-router-dom";
import { client } from "~/utils/ApiClient";
import { AuthorizationError } from "~/utils/errors";
import Download from "./Download";

const { auth, assign, setPostLoginPath } = vi.hoisted(() => ({
  auth: { authenticated: false, isFetching: false, user: { id: "reader" } },
  assign: vi.fn(),
  setPostLoginPath: vi.fn(),
}));

vi.mock("~/hooks/useStores", () => ({ default: () => ({ auth }) }));
vi.mock("~/hooks/useLastVisitedPath", () => ({ setPostLoginPath }));
vi.mock("~/components/Button", () => ({
  default: (props: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props} />
  ),
}));
vi.mock("~/components/Heading", () => ({ default: "h1" }));
vi.mock("~/components/Text", () => ({ default: "p" }));

describe("Downloads after browser sign-in", () => {
  const id = "11111111-2222-4333-8444-555555555555";
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    auth.authenticated = true;
    auth.isFetching = false;
    assign.mockReset();
    setPostLoginPath.mockReset();
    vi.mocked(client.post).mockReset().mockResolvedValue({ data: {} });
    const browserWindow = window;
    vi.stubGlobal(
      "window",
      new Proxy(browserWindow, {
        get(target, key) {
          return key === "location" ? { assign } : Reflect.get(target, key);
        },
      })
    );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  async function render(kind = "attachment", search = "") {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[`/downloads/${kind}/${id}${search}`]}>
          <Route path="/downloads/:kind/:id">
            <Download />
          </Route>
        </MemoryRouter>
      );
    });
  }

  async function clickDownload() {
    await act(async () => container.querySelector("button")?.click());
  }

  it("continues an attachment through the authenticated redirect endpoint", async () => {
    await render();
    expect(client.post).not.toHaveBeenCalled();
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      `/api/attachments.redirect?id=${id}`
    );
  });

  it("waits until login hydration completes before continuing", async () => {
    auth.isFetching = true;
    await render();
    expect(assign).not.toHaveBeenCalled();
    auth.isFetching = false;
    await render();
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("preserves the target and opens login without an unknown notice", async () => {
    auth.authenticated = false;
    await render();
    expect(assign).not.toHaveBeenCalled();
    await clickDownload();
    expect(setPostLoginPath).toHaveBeenCalledWith(
      `/downloads/attachment/${id}`,
      { tabOnly: false }
    );
    expect(assign).toHaveBeenCalledExactlyOnceWith("/");
  });

  it("does not automatically retry a server denial", async () => {
    await render("attachment", "?error=permission");
    expect(assign).not.toHaveBeenCalled();
    expect(container.textContent).toContain("当前账号无权下载");
    await clickDownload();
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      `/api/attachments.redirect?id=${id}`
    );
  });

  it("checks export task access before starting an export download", async () => {
    await render("file-operation");
    expect(client.post).toHaveBeenCalledExactlyOnceWith(
      "/fileOperations.info",
      { id }
    );
    expect(assign).toHaveBeenCalledExactlyOnceWith(
      `/api/fileOperations.redirect?id=${id}`
    );
  });

  it("keeps denied export tasks blocked", async () => {
    vi.mocked(client.post).mockRejectedValue(new AuthorizationError());
    await render("file-operation");
    expect(assign).not.toHaveBeenCalled();
    expect(container.textContent).toContain("当前账号无权下载");
  });

  it("does not navigate for an unknown download kind", async () => {
    await render("unsupported");
    expect(assign).not.toHaveBeenCalled();
    expect(client.post).not.toHaveBeenCalled();
    expect(container.textContent).toContain("下载链接无效");
  });

  it("does not start a second automatic download on a rerender", async () => {
    await render();
    await render();
    expect(assign).toHaveBeenCalledTimes(1);
  });
});
