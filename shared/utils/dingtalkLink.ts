/** Wrap a normal resource URL for DingTalk mobile fullscreen and desktop workbench. */
export function dingtalkLink(url: string): string {
  const target = new URL(url);
  if (
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password
  ) {
    throw new Error("Unsupported DingTalk target URL");
  }
  const link = new URL("https://applink.dingtalk.com/page/link");
  link.searchParams.set("url", target.href);
  link.searchParams.set("target", "fullScreen");
  link.searchParams.set("targetDesktop", "workbench");
  return link.href;
}
