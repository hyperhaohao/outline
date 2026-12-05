import copy from "copy-to-clipboard";
import { observer } from "mobx-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useHistory } from "react-router-dom";
import { client } from "~/utils/ApiClient";
import useCurrentUser from "~/hooks/useCurrentUser";
import Scene from "~/components/Scene";
import Heading from "~/components/Heading";
import Button from "~/components/Button";
import Text from "~/components/Text";
import Table, { type Column } from "~/components/Table";
import {
  AuditDrawer,
  AuditPager,
  Cell,
  DetailSection,
  FilterForm,
  PersonFilter,
  Status,
  Toolbar,
  auditTime,
  formatLabels,
  operationLabel,
  resultLabel,
  statusLabels,
  type AuditEntry,
} from "./components/AuditUI";

interface ManifestItem {
  id: string;
  title: string;
  revision: number;
}
interface ApprovalRow {
  id: string;
  userId: string;
  requesterName: string;
  action: "export" | "print";
  resourceType: string;
  resourceId: string;
  format: string | null;
  status: string;
  reason: string;
  response?: string;
  manifest: ManifestItem[];
  documentCount: number;
  expiresAt?: string;
  createdAt: string;
  respondedAt?: string;
  responderId?: string;
  fileOperationId?: string;
  executionState?: string;
}
interface HistoryItem {
  id: string;
  action: string;
  actorId: string;
  actorName?: string;
  status?: string;
  previousStatus?: string;
  response?: string;
  createdAt: string;
  effectiveAt?: string;
  source?: string;
}
interface ApprovalDetail extends ApprovalRow {
  history: HistoryItem[];
  historyCount: number;
  fallbackHistory: HistoryItem[];
  audit: AuditEntry[];
  manifestTotal: number;
}
interface Filters {
  status: string;
  query: string;
  userId: string;
  after: string;
  before: string;
  action: string;
  format: string;
  executionState: string;
}
const sort = { id: "createdAt", desc: true };
const noSort = () => {};
const historyActions: Record<string, string> = {
  create: "提交申请",
  approve: "审核申请",
  reject: "驳回",
  cancel: "取消申请",
  revoke: "撤销授权",
  execute: "领取授权并执行",
  retry: "重试原任务",
  printPreview: "领取打印预览",
  finishPrint: "结束打印预览",
  expired: "授权过期",
  invalidated: "资料或权限变化",
  review: "历史审批处理",
};
/** Approval work queue with transactional history and linked execution events. */
function ExportApprovals({ review = false }: { review?: boolean }) {
  const user = useCurrentUser();
  const history = useHistory();
  const defaults: Filters = {
    status: review ? "pending" : "",
    query: "",
    userId: "",
    after: "",
    before: "",
    action: "",
    format: "",
    executionState: "",
  };
  const [filters, setFilters] = useState(defaults);
  const [applied, setApplied] = useState(defaults);
  const [rows, setRows] = useState<ApprovalRow[]>([]);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState(
    () => new URLSearchParams(history.location.search).get("id") ?? ""
  );
  const [detail, setDetail] = useState<ApprovalDetail>();
  const [detailError, setDetailError] = useState("");
  const [historyOffset, setHistoryOffset] = useState(0);
  const [manifestOffset, setManifestOffset] = useState(0);
  const [comment, setComment] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(
    () =>
      history.listen((location) => {
        if (location.pathname.includes("export-approval")) {
          setSelected(new URLSearchParams(location.search).get("id") ?? "");
          setHistoryOffset(0);
          setManifestOffset(0);
        }
      }),
    [history]
  );
  const refresh = useCallback(
    async (background = false) => {
      if (review && !user.isAdmin) {
        return;
      }
      if (!background) {
        setLoading(true);
      }
      try {
        const response = await client.post<{
          data: ApprovalRow[];
          pagination: { total: number };
        }>("/exportApprovals.list", {
          mine: !review,
          ...Object.fromEntries(
            Object.entries(applied).filter(([, value]) => !!value)
          ),
          offset,
          limit: 25,
        });
        setRows(response.data);
        setTotal(response.pagination.total);
        setError("");
      } catch {
        setError("申请列表加载失败，请重试。");
      } finally {
        if (!background) {
          setLoading(false);
        }
      }
    },
    [applied, offset, review, user.isAdmin]
  );
  useEffect(() => {
    void refresh();
  }, [refresh, version]);
  const hasActive = rows.some(
    (row) =>
      row.fileOperationId &&
      ["creating", "uploading"].includes(row.executionState ?? "")
  );
  useEffect(() => {
    if (!hasActive) {
      return;
    }
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refresh(true);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [hasActive, refresh]);
  useEffect(() => {
    if (!selected) {
      setDetail(undefined);
      return;
    }
    let active = true;
    setDetail(undefined);
    setDetailError("");
    setComment("");
    void client
      .post<{ data: ApprovalDetail }>("/exportApprovals.info", {
        id: selected,
        offset: historyOffset,
        limit: 25,
        manifestOffset,
      })
      .then((response) => {
        if (active) {
          setDetail(response.data);
        }
      })
      .catch(() => {
        if (active) {
          setDetailError("详情不可访问或加载失败，请重新打开。");
        }
      });
    return () => {
      active = false;
    };
  }, [selected, historyOffset, manifestOffset, version]);
  const handleAction = async (row: ApprovalRow, action: string) => {
    if (action === "reject" && !comment.trim()) {
      setDetailError("请填写驳回原因。");
      return;
    }
    setBusy((current) => ({ ...current, [row.id]: true }));
    setDetailError("");
    try {
      await client.post("/exportApprovals." + action, {
        id: row.id,
        ...(comment.trim() ? { response: comment.trim() } : {}),
      });
      setVersion((current) => current + 1);
    } catch {
      setDetailError("操作未完成，请刷新状态后重试；驳回需填写原因。");
    } finally {
      setBusy((current) => ({ ...current, [row.id]: false }));
    }
  };
  const openDetail = useCallback(
    (id: string) => {
      setSelected(id);
      setHistoryOffset(0);
      setManifestOffset(0);
      history.replace({
        pathname: history.location.pathname,
        search: "?id=" + id,
      });
    },
    [history]
  );
  const columns = useMemo<Column<ApprovalRow>[]>(
    () => [
      {
        id: "resource",
        type: "data",
        header: "申请资料与用途",
        accessor: (row) => row.manifest[0]?.title,
        width: "1fr",
        minWidth: 240,
        component: (row) => (
          <Cell>
            <Button neutral borderOnHover onClick={() => openDetail(row.id)}>
              {row.manifest[0]?.title ?? "资料"}
            </Button>
            <small title={row.reason}>{row.reason}</small>
          </Cell>
        ),
      },
      {
        id: "actor",
        type: "data",
        header: "申请人 / 提交时间",
        accessor: (row) => row.requesterName,
        width: "200px",
        component: (row) => (
          <Cell>
            {row.requesterName}
            <small>{auditTime(row.createdAt)}</small>
          </Cell>
        ),
      },
      {
        id: "format",
        type: "data",
        header: "类型与范围",
        accessor: (row) => row.format,
        width: "140px",
        component: (row) => (
          <Cell>
            {row.action === "print"
              ? "打印预览"
              : (formatLabels[row.format ?? ""] ?? row.format)}
            <small>{row.documentCount} 篇</small>
          </Cell>
        ),
      },
      {
        id: "status",
        type: "data",
        header: "审批 / 文件生成",
        accessor: (row) => row.status,
        width: "210px",
        component: (row) => (
          <Cell>
            <Status value={row.status} />
            <small>
              {row.executionState ? (
                <Status value={row.executionState} />
              ) : row.action === "print" ? (
                "独立打印授权"
              ) : (
                "尚未创建任务"
              )}
            </small>
          </Cell>
        ),
      },
    ],
    [openDetail]
  );
  const field = (key: keyof Filters, value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));
  if (review && !user.isAdmin) {
    return (
      <Scene title="无权访问">
        <Text>仅工作区管理员可以审核申请。</Text>
      </Scene>
    );
  }
  return (
    <Scene title={review ? "导出与打印审批" : "我的导出与打印申请"}>
      <Heading>{review ? "导出与打印审批" : "我的导出与打印申请"}</Heading>
      <Text as="p" type="secondary">
        批准绑定用途、格式和资料版本，24小时内领取。审批状态、文件生成与下载过程分别记录。
      </Text>
      <Toolbar>
        {review && (
          <>
            <Button
              neutral
              aria-pressed={filters.status === "pending"}
              onClick={() => {
                const next = { ...filters, status: "pending" };
                setFilters(next);
                setApplied(next);
                setOffset(0);
              }}
            >
              待我处理
            </Button>
            <Button
              neutral
              aria-pressed={!filters.status}
              onClick={() => {
                const next = { ...filters, status: "" };
                setFilters(next);
                setApplied(next);
                setOffset(0);
              }}
            >
              全部申请
            </Button>
          </>
        )}
        {user.isAdmin && (
          <Link
            to={
              review
                ? "/settings/export-approvals"
                : "/settings/export-approval-review"
            }
          >
            {review ? "我的申请" : "审批管理"}
          </Link>
        )}
      </Toolbar>
      <FilterForm
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setApplied({ ...filters });
        }}
      >
        <label>
          资料
          <input
            placeholder="按资料标题查询"
            value={filters.query}
            onChange={(event) => field("query", event.target.value)}
          />
        </label>
        {review && (
          <PersonFilter
            value={filters.userId}
            onChange={(value) => field("userId", value)}
          />
        )}
        <label>
          审批状态
          <select
            value={filters.status}
            onChange={(event) => field("status", event.target.value)}
          >
            <option value="">全部状态</option>
            {[
              "pending",
              "approved",
              "consumed",
              "rejected",
              "revoked",
              "cancelled",
              "expired",
              "invalidated",
            ].map((value) => (
              <option value={value} key={value}>
                {statusLabels[value]}
              </option>
            ))}
          </select>
        </label>
        <label>
          操作类型
          <select
            value={filters.action}
            onChange={(event) => field("action", event.target.value)}
          >
            <option value="">全部类型</option>
            <option value="export">导出</option>
            <option value="print">打印</option>
          </select>
        </label>
        <Button type="submit" disabled={loading}>
          查询
        </Button>
        <Button neutral type="button" onClick={() => void refresh()}>
          刷新
        </Button>
        <details>
          <summary>时间与执行筛选</summary>
          <div>
            <label>
              开始时间（北京时间）
              <input
                type="datetime-local"
                onChange={(event) =>
                  field(
                    "after",
                    event.target.value
                      ? new Date(event.target.value + "+08:00").toISOString()
                      : ""
                  )
                }
              />
            </label>
            <label>
              结束时间（北京时间）
              <input
                type="datetime-local"
                onChange={(event) =>
                  field(
                    "before",
                    event.target.value
                      ? new Date(event.target.value + "+08:00").toISOString()
                      : ""
                  )
                }
              />
            </label>
            <label>
              格式
              <select
                value={filters.format}
                onChange={(event) => field("format", event.target.value)}
              >
                <option value="">全部格式</option>
                {Object.entries(formatLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              文件生成
              <select
                value={filters.executionState}
                onChange={(event) =>
                  field("executionState", event.target.value)
                }
              >
                <option value="">全部状态</option>
                {["creating", "uploading", "complete", "error", "expired"].map(
                  (value) => (
                    <option key={value} value={value}>
                      {value === "complete" ? "生成成功" : statusLabels[value]}
                    </option>
                  )
                )}
              </select>
            </label>
          </div>
        </details>
      </FilterForm>
      {error && <p role="alert">{error}</p>}
      {!loading && !rows.length && !error && (
        <p>当前条件下没有申请。可切换全部申请或调整筛选。</p>
      )}
      {(loading || rows.length > 0) && (
        <Table
          data={rows}
          columns={columns}
          sort={sort}
          onChangeSort={noSort}
          loading={loading}
          rowHeight={78}
          page={{ hasNext: false }}
        />
      )}
      <AuditPager
        offset={offset}
        limit={25}
        total={total}
        busy={loading}
        onChange={setOffset}
      />
      <AuditDrawer
        open={!!selected}
        title="申请详情与处理记录"
        onClose={() => {
          setSelected("");
          history.replace({ pathname: history.location.pathname, search: "" });
        }}
      >
        {detailError && <p role="alert">{detailError}</p>}
        {!detail && !detailError && <p role="status">正在加载申请详情…</p>}
        {detail && (
          <>
            <DetailSection>
              <h3>{detail.manifest[0]?.title ?? "申请资料"}</h3>
              <dl>
                <dt>申请人</dt>
                <dd>{detail.requesterName}</dd>
                <dt>申请时间</dt>
                <dd>{auditTime(detail.createdAt)}</dd>
                <dt>审批状态</dt>
                <dd>
                  <Status value={detail.status} />
                </dd>
                <dt>文件生成</dt>
                <dd>
                  {detail.executionState ? (
                    <Status value={detail.executionState} />
                  ) : (
                    "尚未创建任务"
                  )}
                </dd>
                <dt>格式与范围</dt>
                <dd>
                  {detail.action === "print"
                    ? "打印预览"
                    : (formatLabels[detail.format ?? ""] ?? detail.format)}{" "}
                  · {detail.documentCount}篇
                </dd>
                <dt>批准有效至</dt>
                <dd>
                  {detail.expiresAt ? auditTime(detail.expiresAt) : "尚未批准"}
                </dd>
                <dt>用途</dt>
                <dd>{detail.reason}</dd>
                <dt>审批意见</dt>
                <dd>{detail.response ?? "未填写"}</dd>
              </dl>
              {user.isAdmin && (
                <Link to={"/settings/risk-audit?approvalId=" + detail.id}>
                  查看关联审计日志
                </Link>
              )}
              <Toolbar>
                <Button neutral onClick={() => copy(detail.id)}>
                  复制申请编号
                </Button>
              </Toolbar>
            </DetailSection>
            <DetailSection>
              <h3>处理操作</h3>
              {review && detail.status === "pending" && (
                <>
                  <FilterForm onSubmit={(event) => event.preventDefault()}>
                    <label>
                      审批意见
                      <textarea
                        aria-label="审批意见"
                        value={comment}
                        maxLength={1000}
                        rows={3}
                        onChange={(event) => setComment(event.target.value)}
                      />
                    </label>
                  </FilterForm>
                  <Toolbar>
                    <Button
                      neutral
                      disabled={busy[detail.id]}
                      onClick={() => void handleAction(detail, "approve")}
                    >
                      批准
                    </Button>
                    <Button
                      neutral
                      disabled={busy[detail.id] || !comment.trim()}
                      onClick={() => void handleAction(detail, "reject")}
                    >
                      驳回
                    </Button>
                  </Toolbar>
                </>
              )}
              <Toolbar>
                {review && ["approved", "consumed"].includes(detail.status) && (
                  <Button
                    neutral
                    disabled={busy[detail.id]}
                    onClick={() => void handleAction(detail, "revoke")}
                  >
                    撤销授权
                  </Button>
                )}
                {detail.userId === user.id &&
                  ["pending", "approved"].includes(detail.status) && (
                    <Button
                      neutral
                      disabled={busy[detail.id]}
                      onClick={() => void handleAction(detail, "cancel")}
                    >
                      取消申请
                    </Button>
                  )}
                {detail.userId === user.id &&
                  detail.status === "approved" &&
                  (detail.action === "print" ? (
                    <Link
                      to={
                        "/doc/" +
                        detail.resourceId +
                        "?printApproval=" +
                        detail.id
                      }
                    >
                      领取一次打印预览
                    </Link>
                  ) : (
                    <Button
                      neutral
                      disabled={busy[detail.id]}
                      onClick={() => void handleAction(detail, "execute")}
                    >
                      执行已批准导出
                    </Button>
                  ))}
                {detail.userId === user.id &&
                  detail.status === "consumed" &&
                  detail.executionState === "complete" && (
                    <a
                      href={
                        "/api/fileOperations.redirect?id=" +
                        detail.fileOperationId
                      }
                    >
                      下载已批准文件
                    </a>
                  )}
                {detail.userId === user.id &&
                  detail.status === "consumed" &&
                  detail.executionState === "error" && (
                    <Button
                      neutral
                      disabled={busy[detail.id]}
                      onClick={() => void handleAction(detail, "retry")}
                    >
                      重试原任务
                    </Button>
                  )}
              </Toolbar>
            </DetailSection>
            <DetailSection>
              <h3>审批处理时间线</h3>
              <ol>
                {[...detail.history, ...detail.fallbackHistory]
                  .sort(
                    (a, b) =>
                      new Date(a.createdAt).getTime() -
                      new Date(b.createdAt).getTime()
                  )
                  .map((item) => (
                    <li key={item.id}>
                      <strong>
                        {historyActions[item.action] ?? item.action}
                      </strong>{" "}
                      · {item.actorName ?? item.actorId}
                      <br />
                      <small>
                        {auditTime(item.effectiveAt ?? item.createdAt)}
                        {item.effectiveAt && item.effectiveAt !== item.createdAt
                          ? " · 系统记录于 " + auditTime(item.createdAt)
                          : ""}
                        {item.source ? " · 依据历史字段" : ""}
                      </small>
                      {item.status && (
                        <p>
                          {item.previousStatus
                            ? (statusLabels[item.previousStatus] ??
                                item.previousStatus) + " → "
                            : ""}
                          {statusLabels[item.status] ?? item.status}
                        </p>
                      )}
                      {item.response && <p>{item.response}</p>}
                    </li>
                  ))}
              </ol>
              {!detail.historyCount && (
                <p>历史记录仅展示可确认节点，未记录的处理过程不补造。</p>
              )}
              <AuditPager
                offset={historyOffset}
                limit={25}
                total={detail.historyCount}
                onChange={setHistoryOffset}
              />
            </DetailSection>
            <DetailSection>
              <h3>生成与下载记录</h3>
              {!detail.audit.length && <p>尚无可关联的执行记录。</p>}
              <ol>
                {[...detail.audit].reverse().map((item) => (
                  <li key={item.id}>
                    {operationLabel(item.operation)} · {resultLabel(item)}
                    <br />
                    <small>
                      {auditTime(item.time)} · {item.actorName}
                    </small>
                  </li>
                ))}
              </ol>
            </DetailSection>
            <DetailSection>
              <h3>资料与版本清单</h3>
              <ul>
                {detail.manifest.map((item) => (
                  <li key={item.id}>
                    {item.title} · 版本{item.revision}
                  </li>
                ))}
              </ul>
              <AuditPager
                offset={manifestOffset}
                limit={50}
                total={detail.manifestTotal}
                onChange={setManifestOffset}
              />
            </DetailSection>
          </>
        )}
      </AuditDrawer>
    </Scene>
  );
}
/** Preserve the administrator review route and server-side permissions. */
export function ExportApprovalReview() {
  return <ExportApprovals review />;
}
export default observer(ExportApprovals);
