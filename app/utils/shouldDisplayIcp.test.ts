import { shouldDisplayIcp } from "./shouldDisplayIcp";

describe("备案展示页面范围", () => {
  it.each(["/", "/home", "/home/", "/home/recent"])(
    "登录入口或首页 %s 展示备案信息",
    (pathname) => expect(shouldDisplayIcp(pathname)).toBe(true)
  );
  it.each(["/doc/a", "/doc/a/edit", "/collection/a", "/search", "/settings", "/home/a/b"])(
    "内容页面 %s 不展示备案信息",
    (pathname) => expect(shouldDisplayIcp(pathname)).toBe(false)
  );
});
