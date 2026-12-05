import { useEffect, useState, useId } from "react";
import type { ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { CloseIcon } from "outline-icons";
import styled from "styled-components";
import Button from "~/components/Button";
import Badge from "~/components/Badge";
import { client } from "~/utils/ApiClient";

export interface AuditEntry {
  id: string;
  time: string;
  userId?: string;
  actorName?: string;
  role?: string;
  operation: string;
  result: string;
  reason?: string;
  channel?: string;
  ip?: string;
  traceId?: string;
  fileOperationId?: string;
  approvalId?: string;
  format?: string;
  authorizationMode?: string;
  documentCount?: number;
  returnedBytes?: number;
  transferId?: string;
  transferConfirmed?: boolean;
  phase?: string;
  clientReported?: boolean;
  targets?: { id: string; title: string; url?: string }[];
}

export const statusLabels: Record<string, string> = {
  pending: "待审核",
  approved: "已批准",
  rejected: "已驳回",
  cancelled: "已取消",
  revoked: "已撤销",
  expired: "已过期",
  invalidated: "资料变化或权限失效",
  consumed: "已领取授权",
  attempt: "已记录请求",
  allowed: "已放行",
  denied: "已拒绝",
  complete: "已完成",
  queued: "已排队",
  failed: "失败",
  creating: "生成中",
  uploading: "上传中",
  error: "生成失败",
  unavailable: "任务不可访问",
};
export const formatLabels: Record<string, string> = {
  docx: "Word",
  "outline-markdown": "Markdown",
  html: "HTML",
  textbundle: "TextBundle",
  okf: "OKF",
  json: "JSON",
  pdf: "PDF",
};
const operationLabels: Record<string, string> = {
  "shares.create": "发布公开分享",
  "shares.update": "调整公开分享",
  "shares.revoke": "撤销分享链接",
  "export.create": "创建导出任务",
  "export.execute": "生成导出文件",
  "export.download": "下载文件",
  "documents.export": "导出文档",
  "collections.export": "导出集合",
  "collections.export_all": "导出工作区",
  "fileOperations.redirect": "领取导出文件",
  "exportApproval.create": "提交申请",
  "exportApproval.approve": "审核申请",
  "exportApproval.reject": "驳回申请",
  "exportApproval.revoke": "撤销授权",
  "exportApproval.cancel": "取消申请",
  "exportApproval.execute": "执行批准的导出",
  "exportApproval.retry": "重试原任务",
  "exportApproval.printPreview": "领取打印预览",
  "exportApproval.finishPrint": "结束打印预览",
  "document.view": "查看文档",
  "browser.print": "浏览器打印",
  "personal.collection.read": "查阅个人区域",
  "personal.attachment.read": "读取个人附件",
};

/** Show a readable operation while preserving unknown historical codes. */
export function operationLabel(value: string): string {
  return (
    operationLabels[value] ??
    {
      documents: "文档操作",
      collections: "集合操作",
      attachments: "附件操作",
      templates: "模板操作",
      users: "账号操作",
    }[value.split(".")[0]] ??
    "其他操作"
  );
}
/** Always display company timestamps in Asia/Shanghai. */
export function auditTime(value?: string): string {
  return value
    ? new Date(value).toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      })
    : "历史未记录";
}
/** Describe transfer observations without claiming a file was saved. */
export function resultLabel(row: AuditEntry): string {
  if (row.operation === "export.download") {
    return row.result === "allowed"
      ? row.transferConfirmed
        ? "传输开始"
        : "传输开始，结果未确认"
      : row.result === "complete"
        ? "本次传输结束"
        : row.result === "failed"
          ? "传输中断"
          : (statusLabels[row.result] ?? row.result);
  }
  if (row.operation === "export.execute" && row.result === "complete") {
    return "文件生成成功";
  }
  return statusLabels[row.result] ?? row.result;
}
/** Shared textual status indicator. */
export function Status({ value, label }: { value: string; label?: string }) {
  return (
    <Badge
      yellow={["failed", "denied", "error", "revoked", "invalidated"].includes(
        value
      )}
      primary={["approved", "complete"].includes(value)}
    >
      {label ?? statusLabels[value] ?? value}
    </Badge>
  );
}

/** Search staff without requiring users to type internal identifiers. */
export function PersonFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void client
        .post<{ data: { id: string; name: string }[] }>("/users.list", {
          query: query.split(" · ")[0],
          limit: 30,
        })
        .then((response) => {
          if (active) {
            setPeople(response.data);
          }
        })
        .catch(() => {
          if (active) {
            setPeople([]);
          }
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);
  useEffect(() => {
    if (
      !value &&
      people.some(
        (person) => query === person.name + " · " + person.id.slice(0, 8)
      )
    ) {
      setQuery("");
    }
  }, [value, people, query]);
  return (
    <label>
      人员
      <input
        list={id}
        aria-label="搜索并选择人员"
        placeholder="全部人员，输入姓名搜索"
        value={query}
        onChange={(event) => {
          const text = event.target.value;
          setQuery(text);
          onChange(
            people.find(
              (person) => text === person.name + " · " + person.id.slice(0, 8)
            )?.id ?? ""
          );
        }}
      />
      <datalist id={id}>
        {people.map((person) => (
          <option
            key={person.id}
            value={person.name + " · " + person.id.slice(0, 8)}
          >
            {person.name}
          </option>
        ))}
      </datalist>
    </label>
  );
}

/** Accessible detail drawer using the same Radix primitives as Outline modals. */
export function AuditDrawer({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (!value) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <DrawerOverlay />
        <DrawerContent aria-describedby={undefined}>
          <DrawerHeader>
            <Dialog.Title>{title}</Dialog.Title>
            <Dialog.Close asChild>
              <Button neutral aria-label="关闭详情">
                <CloseIcon />
              </Button>
            </Dialog.Close>
          </DrawerHeader>
          <DrawerBody>{children}</DrawerBody>
        </DrawerContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Paginate known records without deriving completion from row counts. */
export function AuditPager({
  offset,
  limit,
  total,
  busy,
  onChange,
}: {
  offset: number;
  limit: number;
  total: number;
  busy?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <Toolbar>
      <span>
        {total ? offset + 1 : 0}–{Math.min(offset + limit, total)} / {total}
      </span>
      <Button
        neutral
        disabled={busy || offset === 0}
        onClick={() => onChange(Math.max(0, offset - limit))}
      >
        上一页
      </Button>
      <Button
        neutral
        disabled={busy || offset + limit >= total}
        onClick={() => onChange(offset + limit)}
      >
        下一页
      </Button>
    </Toolbar>
  );
}

export const Toolbar = styled.div`
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 16px 0;
  button[aria-pressed="true"] {
    color: ${({ theme }) => theme.accent};
    box-shadow: inset 0 0 0 1px ${({ theme }) => theme.accent};
    font-weight: 600;
  }
`;
export const FilterForm = styled.form`
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: end;
  padding: 16px 0;
  border-bottom: 1px solid ${({ theme }) => theme.divider};
  label {
    display: grid;
    gap: 6px;
    font-size: 13px;
    min-width: 140px;
  }
  input,
  select,
  textarea {
    font: inherit;
    color: ${({ theme }) => theme.text};
    background: ${({ theme }) => theme.background};
    border: 1px solid ${({ theme }) => theme.divider};
    border-radius: 6px;
    padding: 8px;
    max-width: 100%;
  }
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 2px solid ${({ theme }) => theme.accent};
    outline-offset: 2px;
  }
  details {
    width: 100%;
  }
  details > div {
    display: flex;
    gap: 12px;
    flex-wrap: wrap;
    padding-top: 12px;
  }
`;
export const DetailSection = styled.section`
  margin: 24px 0;
  h3 {
    font-size: 15px;
    margin: 0 0 12px;
  }
  p {
    overflow-wrap: anywhere;
    line-height: 1.6;
  }
  dl {
    display: grid;
    grid-template-columns: 100px minmax(0, 1fr);
    gap: 10px;
    font-size: 13px;
  }
  dt {
    color: ${({ theme }) => theme.textSecondary};
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  ol {
    padding-left: 22px;
  }
  li {
    padding: 8px 0;
    line-height: 1.6;
  }
  a {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
`;
export const Cell = styled.div`
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 1.6;
  button {
    max-width: 100%;
  }
  small {
    display: block;
    color: ${({ theme }) => theme.textSecondary};
    font-size: 12px;
  }
`;
const DrawerOverlay = styled(Dialog.Overlay)`
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.3);
  z-index: 1000;
`;
const DrawerContent = styled(Dialog.Content)`
  position: fixed;
  right: 0;
  top: 0;
  bottom: 0;
  width: min(680px, 100vw);
  background: ${({ theme }) => theme.background};
  color: ${({ theme }) => theme.text};
  z-index: 1001;
  display: flex;
  flex-direction: column;
  border-left: 1px solid ${({ theme }) => theme.divider};
  box-shadow: -8px 0 32px rgba(0, 0, 0, 0.12);
`;
const DrawerHeader = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 20px 24px;
  border-bottom: 1px solid ${({ theme }) => theme.divider};
  h2 {
    margin: 0;
    font-size: 18px;
  }
`;
const DrawerBody = styled.div`
  padding: 0 24px 24px;
  overflow: auto;
  flex: 1;
`;
