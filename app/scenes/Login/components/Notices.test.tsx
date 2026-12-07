import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { Notices } from "./Notices";

vi.mock("~/components/Notice", () => ({ default: "div" }));
vi.mock("react-i18next", () => ({
  Trans: ({ children }: { children: string }) => children,
}));

describe("Download login notice", () => {
  it("recognizes existing download login URLs", async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <MemoryRouter initialEntries={["/?notice=download_login"]}>
            <Notices />
          </MemoryRouter>
        );
      });
      expect(container.textContent).toContain(
        "Please sign in to continue downloading."
      );
      expect(container.textContent).not.toContain("unknown error");
    } finally {
      await act(async () => root.unmount());
    }
  });
});
