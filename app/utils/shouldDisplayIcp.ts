/** 根据页面用途判断是否展示备案信息，登录状态不参与判定。 */
export function shouldDisplayIcp(pathname: string): boolean {
  return pathname === "/" || /^\/home(?:\/[^/]+)?\/?$/.test(pathname);
}
