import copy from "copy-to-clipboard";
import { observer } from "mobx-react";
import { useEffect, useMemo, useState } from "react";
import { useHistory } from "react-router-dom";
import { Link } from "react-router-dom";
import { ShieldIcon } from "outline-icons";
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
  FilterForm,
  Toolbar,
  Cell,
  DetailSection,
  PersonFilter,
  Status,
  auditTime,
  formatLabels,
  operationLabel,
  resultLabel,
  type AuditEntry,
} from "./components/AuditUI";

interface Filters {
  category: string;
  query: string;
  userId: string;
  after: string;
  before: string;
  format: string;
  result: string;
  channel: string;
  fileOperationId: string;
  approvalId: string;
  traceId: string;
  authorizationMode: string;
}
interface Detail {
  events: AuditEntry[];
  task: { id: string; state: string; format: string; size: number } | null;
  manifest: { id: string; title: string; url?: string; revision?: number }[];
  manifestTotal: number;
}
const sort = { id: "time", desc: true };
const noSort = () => {};
const channels: Record<string, string> = {
  web: "网页",
  api: "API",
  mcp: "MCP",
  worker: "后台任务",
};
function initialFilters(search: string): Filters {
  const params = new URLSearchParams(search);
  return {
    category: "all",
    query: "",
    userId: "",
    after: ["fileOperationId", "approvalId", "traceId"].some((key) =>
      params.get(key)
    )
      ? ""
      : new Date(Date.now() - 7 * 86400000).toISOString(),
    before: "",
    format: "",
    result: "",
    channel: "",
    fileOperationId: "",
    approvalId: "",
    traceId: "",
    authorizationMode: "",
    ...Object.fromEntries(
      ["fileOperationId", "approvalId", "traceId"].map((key) => [
        key,
        params.get(key) ?? "",
      ])
    ),
  };
}
/** Searchable audit metadata and linked export lifecycle, without document bodies. */
function RiskAudit() {
  const user = useCurrentUser();
  const history = useHistory();
  const [filters, setFilters] = useState(() =>
    initialFilters(history.location.search)
  );
  const [applied, setApplied] = useState(filters);
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<Detail>();
  const [detailError, setDetailError] = useState("");
  const [detailOffset, setDetailOffset] = useState(0);
  const [manifestOffset, setManifestOffset] = useState(0);
  const [detailTotal, setDetailTotal] = useState(0);
  useEffect(
    () =>
      history.listen((location) => {
        if (location.pathname.endsWith("risk-audit")) {
          const next = initialFilters(location.search);
          setFilters(next);
          setApplied(next);
          setOffset(0);
        }
      }),
    [history]
  );
  useEffect(() => {
    if (!user.isAdmin) {
      return;
    }
    let active = true;
    setLoading(true);
    setError("");
    void client
      .post<{ data: AuditEntry[]; pagination: { total: number } }>(
        "/securityAudit.list",
        {
          ...Object.fromEntries(
            Object.entries(applied).filter(([, value]) => !!value)
          ),
          offset,
          limit: 50,
        }
      )
      .then((response) => {
        if (active) {
          setRows(response.data);
          setTotal(response.pagination.total);
        }
      })
      .catch(() => {
        if (active) {
          setRows([]);
          setTotal(0);
          setError("审计查询失败，请重试；如持续失败，请联系维护人员。");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [applied, offset, user.isAdmin]);
  useEffect(() => {
    if (!selected) {
      return;
    }
    let active = true;
    setDetailError("");
    setDetail(undefined);
    void client
      .post<{ data: Detail; pagination: { total: number } }>(
        "/securityAudit.info",
        { id: selected, offset: detailOffset, limit: 50, manifestOffset }
      )
      .then((response) => {
        if (active) {
          setDetail(response.data);
          setDetailTotal(response.pagination.total);
        }
      })
      .catch(() => {
        if (active) {
          setDetailError("详情加载失败，请关闭后重新打开。");
        }
      });
    return () => {
      active = false;
    };
  }, [selected, detailOffset, manifestOffset]);
  const columns = useMemo<Column<AuditEntry>[]>(
    () => [
      {
        id: "time",
        type: "data",
        header: "北京时间",
        accessor: (row) => row.time,
        width: "175px",
        component: (row) => <Cell>{auditTime(row.time)}</Cell>,
      },
      {
        id: "actor",
        type: "data",
        header: "操作人",
        accessor: (row) => row.actorName,
        width: "150px",
        component: (row) => (
          <Cell>
            {row.actorName ?? "历史账号"}
            <small>
              {row.role === "admin" ? "管理员" : (row.role ?? "")} ·{" "}
              {channels[row.channel ?? ""] ?? row.channel}
            </small>
          </Cell>
        ),
      },
      {
        id: "operation",
        type: "data",
        header: "操作与资料",
        accessor: (row) => row.operation,
        width: "1fr",
        minWidth: 240,
        component: (row) => (
          <Cell>
            <Button
              neutral
              onClick={() => {
                setSelected(row.id);
                setDetailOffset(0);
                setManifestOffset(0);
              }}
            >
              {operationLabel(row.operation)}
            </Button>
            <small title={row.targets?.map((item) => item.title).join("、")}>
              {row.targets?.[0]?.title ?? "历史未记录"}
              {row.format
                ? " · " + (formatLabels[row.format] ?? row.format)
                : ""}
            </small>
          </Cell>
        ),
      },
      {
        id: "result",
        type: "data",
        header: "结果",
        accessor: (row) => row.result,
        width: "220px",
        component: (row) => (
          <Cell>
            <Status value={row.result} label={resultLabel(row)} />
            <small>
              {row.authorizationMode === "admin_direct"
                ? "管理员直接导出"
                : row.authorizationMode === "approval"
                  ? "经审批导出"
                  : ""}
            </small>
          </Cell>
        ),
      },
    ],
    []
  );
  const field = (key: keyof Filters, value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));
  const preset = (days: number) => {
    const date = new Date();
    if (days === 0) {
      const shanghai = new Date(Date.now() + 8 * 3600000);
      date.setTime(
        Date.UTC(
          shanghai.getUTCFullYear(),
          shanghai.getUTCMonth(),
          shanghai.getUTCDate()
        ) -
          8 * 3600000
      );
    } else {
      date.setTime(Date.now() - days * 86400000);
    }
    const next = { ...filters, after: date.toISOString(), before: "" };
    setFilters(next);
    setApplied(next);
    setOffset(0);
  };
  if (!user.isAdmin) {
    return <Text>仅工作区管理员可以查看审计日志。</Text>;
  }
  return (
    <Scene title="审计日志" icon={<ShieldIcon />}>
      <Heading>审计日志</Heading>
      <Text as="p" type="secondary">
        查询操作、文件生成及传输记录。安全审计保留365天；传输结束不代表文件已保存或打开。
      </Text>
      <Toolbar>
        {[
          ["all", "全部操作"],
          ["export", "导出与下载"],
          ["approval", "审批操作"],
          ["exceptions", "异常与拒绝"],
        ].map(([value, label]) => (
          <Button
            neutral
            key={value}
            aria-pressed={filters.category === value}
            onClick={() => {
              const next = { ...filters, category: value };
              setFilters(next);
              setApplied(next);
              setOffset(0);
            }}
          >
            {label}
          </Button>
        ))}
      </Toolbar>
      <FilterForm
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setApplied({ ...filters });
        }}
      >
        <label>
          姓名或资料
          <input
            value={filters.query}
            placeholder="搜索姓名或文档标题"
            onChange={(event) => field("query", event.target.value)}
          />
        </label>
        <PersonFilter
          value={filters.userId}
          onChange={(value) => field("userId", value)}
        />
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
          结果
          <select
            value={filters.result}
            onChange={(event) => field("result", event.target.value)}
          >
            <option value="">全部结果</option>
            {[
              ["complete", "完成"],
              ["denied", "拒绝"],
              ["failed", "失败"],
              ["queued", "已排队"],
              ["allowed", "已放行"],
              ["attempt", "请求"],
            ].map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={loading}>
          查询
        </Button>
        <Button
          neutral
          type="button"
          onClick={() => {
            const next = initialFilters("");
            setFilters(next);
            setApplied(next);
            setOffset(0);
          }}
        >
          重置
        </Button>
        <details>
          <summary>时间与高级筛选</summary>
          <div>
            <label>
              开始时间（北京时间）
              <input
                type="datetime-local"
                value={
                  filters.after
                    ? new Date(new Date(filters.after).getTime() + 8 * 3600000)
                        .toISOString()
                        .slice(0, 16)
                    : ""
                }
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
                value={
                  filters.before
                    ? new Date(new Date(filters.before).getTime() + 8 * 3600000)
                        .toISOString()
                        .slice(0, 16)
                    : ""
                }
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
              渠道
              <select
                value={filters.channel}
                onChange={(event) => field("channel", event.target.value)}
              >
                <option value="">全部渠道</option>
                {Object.entries(channels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              授权方式
              <select
                value={filters.authorizationMode}
                onChange={(event) =>
                  field("authorizationMode", event.target.value)
                }
              >
                <option value="">全部方式</option>
                <option value="admin_direct">管理员直接导出</option>
                <option value="approval">经审批导出</option>
              </select>
            </label>
            {(["fileOperationId", "approvalId", "traceId"] as const).map(
              (key) => (
                <label key={key}>
                  {
                    {
                      fileOperationId: "任务编号",
                      approvalId: "审批编号",
                      traceId: "追踪编号",
                    }[key]
                  }
                  <input
                    value={filters[key]}
                    onChange={(event) => field(key, event.target.value)}
                  />
                </label>
              )
            )}
          </div>
        </details>
      </FilterForm>
      <Toolbar>
        <span>时间范围：</span>
        <Button neutral onClick={() => preset(0)}>
          今天
        </Button>
        <Button neutral onClick={() => preset(7)}>
          近7天
        </Button>
        <Button neutral onClick={() => preset(30)}>
          近30天
        </Button>
        <Text type="secondary">共 {total} 条</Text>
      </Toolbar>
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !rows.length && (
        <Text>当前条件下没有记录。可调整时间范围或重置筛选。</Text>
      )}
      {(loading || rows.length > 0) && (
        <Table
          data={rows}
          columns={columns}
          sort={sort}
          onChangeSort={noSort}
          loading={loading}
          rowHeight={76}
          page={{ hasNext: false }}
        />
      )}
      <AuditPager
        offset={offset}
        limit={50}
        total={total}
        busy={loading}
        onChange={setOffset}
      />
      <AuditDrawer
        open={!!selected}
        title="审计详情"
        onClose={() => setSelected("")}
      >
        {detailError && <p role="alert">{detailError}</p>}
        {!detail && !detailError && <p role="status">正在加载详情…</p>}
        {detail && (
          <>
            <DetailSection>
              <h3>关联信息</h3>
              <dl>
                <dt>文件任务</dt>
                <dd>{detail.task?.id ?? "历史未记录"}</dd>
                <dt>生成状态</dt>
                <dd>
                  {detail.task ? (
                    <Status value={detail.task.state} />
                  ) : (
                    "历史未记录"
                  )}
                </dd>
              </dl>
              {detail.task && (
                <Button neutral onClick={() => copy(detail.task?.id ?? "")}>
                  复制任务编号
                </Button>
              )}
            </DetailSection>
            <DetailSection>
              <h3>请求、生成与传输时间线</h3>
              <ol>
                {[...detail.events].reverse().map((row) => (
                  <li key={row.id}>
                    <strong>{operationLabel(row.operation)}</strong> ·{" "}
                    {resultLabel(row)}
                    <br />
                    <small>
                      {auditTime(row.time)} · {row.actorName} ·{" "}
                      {channels[row.channel ?? ""] ?? row.channel}
                    </small>
                    {row.returnedBytes ? (
                      <p>
                        {row.operation === "export.download"
                          ? "本次传输量"
                          : row.operation === "export.execute"
                            ? "文件大小"
                            : "响应数据量"}
                        ：{row.returnedBytes.toLocaleString()} 字节
                      </p>
                    ) : null}
                    {row.approvalId && (
                      <p>
                        <Link
                          to={
                            "/settings/export-approval-review?id=" +
                            row.approvalId
                          }
                        >
                          查看关联审批
                        </Link>
                      </p>
                    )}
                    <details>
                      <summary>技术信息</summary>
                      <dl>
                        <dt>原始操作</dt>
                        <dd>{row.operation}</dd>
                        <dt>追踪编号</dt>
                        <dd>
                          {row.traceId}
                          <Button
                            neutral
                            onClick={() => copy(row.traceId ?? "")}
                          >
                            复制
                          </Button>
                        </dd>
                        <dt>传输编号</dt>
                        <dd>{row.transferId ?? "历史未记录"}</dd>
                        <dt>IP</dt>
                        <dd>{row.ip ?? "历史未记录"}</dd>
                        <dt>说明</dt>
                        <dd>
                          {row.clientReported
                            ? "客户端上报"
                            : (row.reason ?? "—")}
                        </dd>
                      </dl>
                    </details>
                  </li>
                ))}
              </ol>
              <AuditPager
                offset={detailOffset}
                limit={50}
                total={detailTotal}
                onChange={setDetailOffset}
              />
            </DetailSection>
            <DetailSection>
              <h3>文档与版本清单</h3>
              {!detail.manifestTotal && <p>历史未记录固定清单。</p>}
              <ul>
                {detail.manifest.map((item) => (
                  <li key={item.id}>
                    {item.url ? (
                      <a href={item.url}>{item.title}</a>
                    ) : (
                      item.title
                    )}{" "}
                    ·{" "}
                    {item.revision === undefined
                      ? "版本未记录"
                      : "版本 " + item.revision}
                    <small> · {item.id}</small>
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
export default observer(RiskAudit);
