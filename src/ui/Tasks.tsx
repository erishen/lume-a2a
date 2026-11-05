/* Tasks.tsx —— 任务流水(前端「任务」Tab)
 *
 * 这一页回答一个具体问题:**"我派出去/收到的任务, 现在到哪一步了"**
 *
 * 数据来自 GET /api/tasks: 服务端先对 working 的委派任务做 observe_delegate
 * 懒推进(查 executor 的 job 态, 落终态), 再返回最近任务 —— 所以这里看到的
 * 就是最新态, 不靠任何常驻 poller。
 *
 * 合规口径(与 README「task.delegate 的数据流向」一致):
 * 委派任务终态的 answer 是 executor 的执行输出, 可能含敏感内容;
 * 本页只**展示**, 不提供把 answer 再转发出去的能力。
 */
import React from "react";
import { api } from "./api";
import type { Task } from "./types";
import { STATE_LABEL, artifactText, fmtTime, stateTone } from "./types";

export function TasksPanel(): React.ReactElement {
  const [tasks, setTasks] = React.useState<Task[] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [cancelling, setCancelling] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setBusy(true);
    setErr("");
    try {
      const r = await api.tasks(30);
      setTasks(r.tasks ?? []);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
    // 每 5 秒刷新: working 的委派任务可能正在被 tasks/get 懒推进,
    // 和 Agent 页同一个节奏 —— 它看的也是"正在发生什么"。
    const id = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(id);
  }, [load]);

  const cancel = React.useCallback(async (id: string) => {
    setCancelling(id);
    try {
      await api.tasksCancel("", id);
      await load();
    } catch (e) {
      setErr(String(e));
    } finally {
      setCancelling(null);
    }
  }, [load]);

  const list = tasks ?? [];
  // 进行中(working/submitted)排前面, 其余按 updated 倒序(服务端已倒序, 这里只稳定分组)。
  const active = list.filter((t) => t.status.state === "working" || t.status.state === "submitted");
  const done = list.filter((t) => !active.includes(t));

  const renderTask = (t: Task) => {
    const st = t.status.state;
    const tone = stateTone(st);
    const cap = t.metadata?.capability ?? "—";
    // 委派任务: executor + job_id 存在 payload 里(非委派任务没有)。
    const payload = t.metadata?.payload;
    const isDelegate = cap === "task.delegate" && !!payload?.executor;
    const answer = artifactText(t);
    // status.message 在协议里是 unknown: 安全断言成已知形状取第一个 text part,
    // 保证 noteMsg 是纯 string —— `unknown && x` 会被 TS 塌成 {} | string, JSX 报错。
    const noteMsg =
      ((t.status.message as { parts?: { text?: string }[] } | undefined)?.parts?.[0]?.text) ?? "";
    return (
      <li key={t.id} className={isDelegate ? "is-delegate" : ""}>
        <div className="row">
          <span className="tag" data-tone={tone}>{STATE_LABEL[st] ?? st}</span>
          <span className="mono cap-name">{cap}</span>
          {isDelegate && (
            <span className="hint">→ {payload!.executor} · job {payload!.job_id ?? "—"}</span>
          )}
          <span className="hint spacer">{fmtTime(t.updated)}</span>
          {(st === "working" || st === "submitted") && (
            <button
              className="ghost slim"
              disabled={cancelling === t.id}
              onClick={() => void cancel(t.id)}
            >
              {cancelling === t.id ? "取消中…" : "取消"}
            </button>
          )}
        </div>
        {noteMsg && <p className="hint task-note">{noteMsg}</p>}
        {answer && (
          <details className="task-answer">
            <summary>执行结果（executor 输出）</summary>
            <pre className="code">{answer}</pre>
          </details>
        )}
      </li>
    );
  };

  return (
    <div className="grid">
      <section className="card wide">
        <h2>
          任务流水
          <span className="hint">
            {list.length} 条 · working 的委派任务每次刷新都会先查一次 executor 再落终态
          </span>
          <button className="ghost slim" onClick={() => void load()} disabled={busy}>
            刷新
          </button>
        </h2>
        {err && <p className="note bad">{err}</p>}
        {list.length === 0 && !err && (
          <p className="hint">
            还没有任务。委派任务由 <code>task.delegate</code> 产生(经 <code>POST /a2a</code>),
            或在「问 Agent」里触发跨节点调用后自动落盘。
          </p>
        )}
        {active.length > 0 && (
          <>
            <h3>进行中（{active.length}）</h3>
            <ul className="tasklist">{active.map(renderTask)}</ul>
          </>
        )}
        {done.length > 0 && (
          <>
            <h3>已终结（{done.length}）</h3>
            <ul className="tasklist">{done.map(renderTask)}</ul>
          </>
        )}
      </section>
    </div>
  );
}
