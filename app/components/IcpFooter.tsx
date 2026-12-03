import styled from "styled-components";
import { s } from "@shared/styles";

/** 依据公司线上系统ICP备案展示规范集中维护完整网站编号与查询入口。 */
const icp = Object.freeze({
  number: "鲁ICP备2026076462号-1",
  queryUrl: "https://beian.miit.gov.cn/",
});

/** 为登录入口和系统首页提供紧凑的备案信息。 */
export function IcpFooter() {
  return (
    <Footer aria-label="ICP备案信息">
      <a href={icp.queryUrl} target="_blank" rel="noopener noreferrer">
        {icp.number}
      </a>
      <div>
        <a href={icp.queryUrl} target="_blank" rel="noopener noreferrer">
          工业和信息化部备案管理系统
        </a>
      </div>
    </Footer>
  );
}

const Footer = styled.footer`
  flex: none;
  position: relative;
  padding: 1px 12px calc(1px + env(safe-area-inset-bottom, 0px));
  color: ${s("textSecondary")};
  background: ${s("background")};
  font-size: 12px;
  line-height: 14px;
  text-align: center;
  overflow-wrap: anywhere;

  a {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  a:hover {
    color: ${s("text")};
  }

  a:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 3px;
  }
`;
