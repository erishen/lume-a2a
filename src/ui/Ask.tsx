/* Ask.tsx —— 可实际使用的 Agent：问一句，它自己去查
 *
 * 这一页和前面几页的根本区别：
 *   前面几页的流程是**写死的**（固定调哪几个接口），点按钮出固定报告。
 *   这一页把"该查什么"交给模型判断 —— 用户问什么，它自己决定调哪些节点。
 *
 * 所以界面必须把**过程**露出来，否则看起来就只是一个问答框：
 *   它调了什么（哪个能力）
 *   查了几轮（框架最多 8 轮）
 *   答案是怎么长出来的（流式，不是一个转圈然后整段蹦出来）
 *
 * ══ 为什么是流式 ═══════════════════════════════════════════════════
 * 数据源是 lume 框架原生的 POST /react/api/chat，它是 SSE：
 *   {"t":"note","d":"tool crm_stats({})"}     它决定调哪个工具
 *   {"t":"note","d":"round 2/8"}             进到第几轮
 *   {"t":"delta","d":"客户"}                  答案片段，逐段拼接
 *   {"t":"error","d":"..."}                  致命错误
 *   {"t":"done"}                             结束
 *
 * 这不是为了"看起来高级"。一次问答 2-6 秒、可能多轮，如果界面在期间
 * 完全没反馈，用户无法区分"它在查"和"它卡死了" —— 而这种不确定会让人
 * 反复点击，直接把 token 花掉几倍。工具调用和轮次必须在等待期间就显示。
 *
 * ══ 和上一版的区别 ═════════════════════════════════════════════════
 * 上一版调 /api/agent/ask（一个 Python 服务），返回一次性 JSON。
 * 那份 Python 手写了一遍 ReAct 循环 —— 而框架本来就自带。
 * 现在没有中间服务：没有"服务没起"这种失败方式，也不用额外跑进程。
 */
import React from "react";

/** 示例按节点分七类。每类对应一个 A2A 节点的工具能力:
 *  CRM 3 / 行情 2 / LLM 网关(tsm) 5 / 构建发布(cicd) 5 / 局域网(lan) 4 /
 *  GitHub 人才(talent) 4 / 智能工作台(resolve) 2, 共 25 个业务工具;
 *  工具池 total:36 = 25 业务 + 11 框架内建。每类挑 2-4 条典型, 展示"能问什么"的全貌, 不做随机。 */
const EXAMPLES: { cat: string; items: string[] }[] = [
  {
    cat: "客户 CRM",
    items: [
      "我们有多少客户，分布在哪些行业？",
      "哪个行业的客户推进得最靠前？",
    ],
  },
  {
    cat: "行情 daoye",
    items: [
      "今天有哪些标的在放信号？",
      "行情数据更新到哪天了？",
    ],
  },
  {
    cat: "LLM 网关 tsm",
    items: [
      "我网关今天烧了多少 token，成本怎么样？",
      "哪个 provider 在降级或延迟最高？",
    ],
  },
  {
    cat: "构建发布 cicd",
    items: [
      "最近构建/发布状态怎么样，有没有挂了的？",
      "之前遇到过类似部署失败的情况吗，知识库怎么说？",
    ],
  },
  {
    cat: "局域网 lan",
    items: [
      "现在局域网有哪些设备在线？",
      "最近 5 小时谁在下载流量最多？",
      "局域网里谁在刷域名最多？",
      "集群里还有哪些节点活着？",
    ],
  },
  {
    cat: "GitHub 人才 talent",
    items: [
      "我最近的 GitHub 人才信号怎么样？主力语言、活跃度？",
      "雷达里谁的分最高、值得关注？",
      "谁在关注/被我关注，各自有多少人？",
    ],
  },
  {
    cat: "智能工作台 resolve",
    items: [
      "我的智能工作台能帮我干什么活？有哪些 PSE 技能？",
      "工作台里有哪些内置工具能调？",
    ],
  },
];

/** 过程里的一条。tool/round 来自 SSE 的 note，其余是本地状态。 */
type Step =
  | { kind: "tool"; name: string; args: string }
  | { kind: "round"; n: string }
  | { kind: "error"; text: string };

/** HTML 转义（渲染前的第一道，防答案里的 < > 被当标签）。 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 拆一行 Markdown 表格：先去掉首尾的管道再按 | 切分并 trim。
 *  直接 split("|") 会因首尾 | 冒出两个空串，数据行的空单元格（合法）必须保留，
 *  所以先裁掉首尾管道再切 —— 表头与数据行用同一套逻辑，列数才对得上。 */
function splitTableRow(row: string): string[] {
  return row
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((c) => c.trim());
}

/**
 * 轻量 Markdown 渲染（零依赖，覆盖 agent 答案常见语法）：
 * 代码块 / 标题 / 加粗 / 斜体 / 行内代码 / 链接 / 引用 / 有序无序列表 / 表格 / 分隔线。
 * 输出 HTML 字符串，交给 <div dangerouslySetInnerHTML>。类名带 md- 前缀，
 * 由 .answer-md 作用域样式控制（见 app.css）。
 */
function renderMarkdown(md: string): string {
  if (!md) return "";
  // 0) 流式截断容忍: LLM 逐字吐出, 某帧可能卡在半个标记上(** / ` / ``` 未闭合),
  //    直接渲染会裸露星号/反引号(观感像乱码)。每帧是对"全量 answer"重渲染, 所以
  //    只需检测末尾未闭合就补一个 —— 补的是"让当前帧变合法"; 下一帧标记闭合后
  //    计数变偶, 自动不再触发, 不影响最终结果。按 围栏→行内→加粗 的顺序补,
  //    避免 ``` 里的 ` 干扰单 ` 计数。
  {
    let text = md;
    const fences = (text.match(/```/g) || []).length;
    if (fences % 2 === 1) text += "\n```";
    const ticks = (text.replace(/```/g, "").match(/`/g) || []).length;
    if (ticks % 2 === 1) text += "`";
    const bolds = (text.match(/\*\*/g) || []).length;
    if (bolds % 2 === 1) text += "**";
    md = text;
  }
  const codeBlocks: string[] = [];
  // 1) 先抽出 ``` 代码块，保护内容不被后续规则误伤
  md = md.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    codeBlocks.push(`<pre class="md-code"><code${lang ? ` class="language-${lang}"` : ""}>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
    return `\u0000CODE${codeBlocks.length - 1}\u0000`;
  });
  // 2) 整体转义
  md = escapeHtml(md);
  // 3) 行内语法
  md = md
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replace(/`([^`\n]+)`/g, "<code class=\"md-inline\">$1</code>")
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  // 4) 逐行处理块级语法
  const lines = md.split("\n");
  const out: string[] = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let tableRows: string[] = [];
  const closeLists = () => {
    if (inUl) { out.push("</ul>"); inUl = false; }
    if (inOl) { out.push("</ol>"); inOl = false; }
  };
  const closeQuote = () => { if (inQuote) { out.push("</blockquote>"); inQuote = false; } };
  const flushTable = () => {
    if (tableRows.length < 2) {
      tableRows.forEach((r) => out.push(`<p>${r}</p>`));
      tableRows = [];
      return;
    }
    const header = splitTableRow(tableRows[0]);
    // 正常 Markdown 表格第 2 行是 |---| 分隔行（丢弃）；但若模型没输出分隔行，
    // 直接 slice(2) 会丢第一条数据。用"全格为短横线/冒号"识别分隔行。
    const isSep = (row: string) => row.split("|").map((c) => c.trim()).filter((c) => c).every((c) => /^:?-+:?$/.test(c));
    const body = tableRows.slice(1).filter((r) => !isSep(r));
    out.push("<table class=\"md-table\"><thead><tr>");
    header.forEach((c) => out.push(`<th>${c}</th>`));
    out.push("</tr></thead><tbody>");
    body.forEach((row) => {
      const cells = splitTableRow(row);
      out.push("<tr>");
      cells.forEach((c) => out.push(`<td>${c}</td>`));
      out.push("</tr>");
    });
    out.push("</tbody></table>");
    tableRows = [];
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("|") && line.endsWith("|")) {
      closeLists(); closeQuote();
      tableRows.push(line);
      continue;
    }
    flushTable();
    if (line === "") { closeLists(); closeQuote(); out.push(""); continue; }
    const hm = line.match(/^(#{1,6})\s+(.*)$/);
    if (hm) {
      closeLists(); closeQuote();
      const lvl = Math.min(hm[1].length, 6);
      out.push(`<h${lvl} class="md-h${lvl}">${hm[2]}</h${lvl}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line)) {
      closeLists(); closeQuote();
      out.push("<hr class=\"md-hr\">");
      continue;
    }
    if (line.startsWith(">")) {
      closeLists();
      if (!inQuote) { out.push("<blockquote class=\"md-quote\">"); inQuote = true; }
      out.push(`<p>${line.replace(/^>\s?/, "")}</p>`);
      continue;
    }
    closeQuote();
    if (/^[-*]\s+/.test(line)) {
      if (inOl) { out.push("</ol>"); inOl = false; }
      if (!inUl) { out.push("<ul class=\"md-ul\">"); inUl = true; }
      out.push(`<li>${line.replace(/^[-*]\s+/, "")}</li>`);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      // 有序列表。逐个编号项可能被 sub-bullet 拆成「每项一个 <ol>」（本渲染器
      // 不认嵌套，bullet 会关掉上一个 <ol>），那样浏览器每项都从 1 起数。
      // 解法：开 <ol> 时把该行**真实编号**写进 start，拆成单条也显示对。
      const numM = /^(\d+)\.\s+/.exec(line);
      const num = numM ? parseInt(numM[1], 10) : 1;
      if (inUl) { out.push("</ul>"); inUl = false; }
      if (!inOl) { out.push(`<ol start="${num}" class="md-ol">`); inOl = true; }
      out.push(`<li>${line.replace(/^\d+\.\s+/, "")}</li>`);
      continue;
    }
    closeLists();
    out.push(`<p>${line}</p>`);
  }
  closeLists(); closeQuote(); flushTable();
  let result = out.join("\n");
  // 5) 还原代码块
  result = result.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeBlocks[parseInt(i, 10)] ?? "");
  // 折叠连续空行产生的空 <p>
  result = result.replace(/(<p>\s*<\/p>\s*)+/g, "");
  return result;
}

export function AskPanel(): React.ReactElement {
  const [q, setQ] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState("");
  const [steps, setSteps] = React.useState<Step[]>([]);
  const [answer, setAnswer] = React.useState("");
  const [question, setQuestion] = React.useState("");
  // 会话历史: 每次把之前几轮的 user/assistant 问答一起发给后端, 让 agent
  // 能"接着上次继续问"。上限对齐后端 (agent.h: 12 条, 每条 ≤2000 字)。
  const [history, setHistory] = React.useState<{ role: string; content: string }[]>([]);
  // 每次提问自增，用来中途取消：上一个请求的 delta 不该落到新答案里。
  const runId = React.useRef(0);

  const ask = async (text?: string) => {
    const que = (text ?? q).trim();
    if (!que || busy) return;
    setQ(que);
    setBusy(true);
    setErr("");
    setSteps([]);
    setAnswer("");
    setQuestion(que);

    const my = ++runId.current;
    // 本轮的会话历史快照(不含当前问题)。追问时带上, 让 agent 记得上下文。
    const prevHistory = history;
    try {
      const res = await fetch("/react/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: que, history: prevHistory.length ? prevHistory : undefined }),
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let fullAnswer = ""; // 本地镜像: 循环正常结束后追加进 history, 供下一轮追问

      // SSE 是"行"协议，但网络分片不保证按行到达：一次 read 可能只拿到
      // 半行。所以必须攒缓冲、按 \n\n 切完整事件 —— 直接对每个 chunk 做
      // JSON.parse 会在长回答上随机失败，而失败的表现是"答案缺一段"。
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (my !== runId.current) return; // 已被新提问取代
        buf += dec.decode(value, { stream: true });

        let sep: number;
        while ((sep = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          const line = raw.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          let ev: { t: string; d?: string };
          try {
            ev = JSON.parse(line.slice(5).trim());
          } catch {
            continue; // 半个事件，等下一片
          }
          if (ev.t === "delta" && ev.d) {
            fullAnswer += ev.d;
            setAnswer((prev) => prev + ev.d);
          } else if (ev.t === "note" && ev.d) {
            const d = ev.d;
            const m = /^tool\s+([A-Za-z0-9_]+)\((.*)\)$/.exec(d);
            if (m) {
              setSteps((prev) => [...prev, { kind: "tool", name: m[1], args: m[2] }]);
            } else if (d.startsWith("round ")) {
              setSteps((prev) => [...prev, { kind: "round", n: d.slice(6) }]);
            }
          } else if (ev.t === "error") {
            setSteps((prev) => [...prev, { kind: "error", text: ev.d || "未知错误" }]);
            setErr(ev.d || "调用失败");
          }
        }
      }
      // 本轮成功拿到答案: 把 "用户问 + agent 答" 追加进会话历史。
      // 对齐后端上限 (AGENT_MAX_HISTORY=12, 每条 content ≤2000 字): 超了就
      // 从最旧的开始丢, 让 agent 记得最近的上下文, 而不是把整段历史塞爆。
      if (fullAnswer.trim()) {
        const next = [
          ...prevHistory,
          { role: "user" as const, content: que },
          { role: "assistant" as const, content: fullAnswer.slice(0, 2000) },
        ];
        setHistory(next.length > 12 ? next.slice(next.length - 12) : next);
      }
    } catch (e) {
      if (my === runId.current) setErr(String(e));
    } finally {
      if (my === runId.current) setBusy(false);
    }
  };

  const tools = steps.filter((s) => s.kind === "tool");

  return (
    <div className="grid">
      <section className="card intro-hero">
        <div className="scene-head">
          <div>
            <h2 className="hero-title">问一句，它自己去查</h2>
            <p className="hero-lede">
              它接到问题后<b>自己决定</b>要查 crm 还是 scanner、查几个，
              再基于拿到的数据作答。<b>调不到的信息它会说调不到</b>，不编。
            </p>
          </div>
        </div>

        <div className="ask-row">
          <input
            className="ask-input"
            value={q}
            placeholder="比如：哪个行业的客户推进得最靠前？"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !busy) void ask(); }}
            disabled={busy}
          />
          <button className="primary slim" disabled={busy} onClick={() => void ask()}>
            {busy ? "思考中…" : "提问"}
          </button>
          {history.length > 0 && !busy && (
            <button
              className="slim"
              onClick={() => {
                setHistory([]);
                setAnswer("");
                setQuestion("");
                setSteps([]);
                setErr("");
              }}
            >
              新对话
            </button>
          )}
        </div>
        {history.length > 0 && !busy && (
          <p className="hint" style={{ marginTop: 8 }}>
            已记住 {history.length} 条上下文，可接着追问；点「新对话」清空。
          </p>
        )}

        <div className="ask-examples">
          {EXAMPLES.map((g) => (
            <div key={g.cat} className="ask-cat">
              <span className="ask-cat-label">{g.cat}</span>
              {g.items.map((e) => (
                <button key={e} className="chip" disabled={busy} onClick={() => void ask(e)}>
                  {e}
                </button>
              ))}
            </div>
          ))}
        </div>

        {busy && tools.length === 0 && (
          <p className="hint" style={{ marginTop: 10 }}>
            它在决定查什么。第一步通常 1–2 秒。
          </p>
        )}
        {err && <p className="note bad">{err}</p>}
      </section>

      {(steps.length > 0 || answer) && (
        <ProcessView question={question} steps={steps} answer={answer} busy={busy} history={history} />
      )}
    </div>
  );
}

/* 过程 + 结论。过程在前：让人先看到"怎么来的"，再看"是什么"。 */
function ProcessView({
  question, steps, answer, busy, history,
}: {
  question: string;
  steps: Step[];
  answer: string;
  busy: boolean;
  history: { role: string; content: string }[];
}): React.ReactElement {
  const tools = steps.filter((s) => s.kind === "tool");
  const rounds = steps.filter((s) => s.kind === "round");

  // 前几轮对话线程(追问的"上下文感"): 每轮完成后 user/assistant 两条追加进
  // history, 按 2 条一组配对。若最后一对 == 当前 question/answer(已追加), 排除
  // 它 —— 因为它已经显示在本卡片的标题与正文里。
  const turns: { user: string; assistant: string }[] = [];
  for (let i = 0; i + 1 < history.length; i += 2) {
    if (history[i].role === "user" && history[i + 1].role === "assistant") {
      turns.push({ user: history[i].content, assistant: history[i + 1].content });
    }
  }
  const isLastTurnCurrent =
    turns.length > 0 &&
    turns[turns.length - 1].user === question &&
    turns[turns.length - 1].assistant === answer;
  const prevTurns = isLastTurnCurrent ? turns.slice(0, -1) : turns;
  // 复制按钮的"已复制"提示态, 2 秒后自动复位。
  const [copied, setCopied] = React.useState(false);

  // 复制当前回答的纯文本原文(answer 是 markdown 源, 复制源文比复制渲染后
  // 的 HTML 更有用)。优先 Clipboard API; 非安全上下文(某些 file:// 打开方式)
  // 退回 textarea + execCommand。复制成功置 copied=true, 2s 后复位。
  const copyAnswer = async () => {
    const txt = answer.trim();
    if (!txt) return;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(txt);
        ok = true;
      } else {
        const ta = document.createElement("textarea");
        ta.value = txt;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      }
    } catch {
      ok = false;
    }
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <>
      <section className="card">
        <h2>
          过程
          <span className="hint">
            {tools.length} 次工具调用{rounds.length > 0 && ` · ${rounds.length + 1} 轮`}
          </span>
        </h2>

        <ol className="steps">
          {steps.map((s, i) => (
            <li key={i} className={"step kind-" + (s.kind === "tool" ? "call" : s.kind)}>
              {s.kind === "tool" && (
                <>
                  <span className="tag" data-tone="ok">调用</span>
                  <span className="step-detail">
                    <code>{s.name}</code>
                    <span className="hint">（它自己决定的）</span>
                  </span>
                </>
              )}
              {s.kind === "round" && (
                <>
                  <span className="tag">继续</span>
                  <span className="step-detail hint">
                    看到结果，判断还需要再查（第 {s.n} 轮）
                  </span>
                </>
              )}
              {s.kind === "error" && (
                <>
                  <span className="tag" data-tone="bad">中断</span>
                  <span className="step-detail">{s.text}</span>
                </>
              )}
            </li>
          ))}
          {answer && (
            <li className="step kind-answer">
              <span className="tag" data-tone="ok">作答</span>
              <span className="step-detail hint">基于以上数据组织回答</span>
            </li>
          )}
        </ol>
      </section>

      <section className="card answer-card">
        <h2 className="answer-head">
          <span>
            回答
            {question && <span className="hint">{question}</span>}
          </span>
          {answer.trim() && (
            <button
              className={"copy-btn" + (copied ? " copied" : "")}
              onClick={() => void copyAnswer()}
              title="复制回答全文（纯文本）"
            >
              {copied ? "已复制" : "复制"}
            </button>
          )}
        </h2>
        <div className="answer-body">
          {answer ? (
            <div
              className="answer-md"
              dangerouslySetInnerHTML={{ __html: renderMarkdown(answer) }}
            />
          ) : (
            <p className="hint">{busy ? "正在组织回答…" : "（无内容）"}</p>
          )}
        </div>
        {prevTurns.length > 0 && (
          <details className="prev-turns">
            <summary>
              前 {prevTurns.length} 轮对话（agent 已带着这些上下文回答当前问题）
            </summary>
            <ol>
              {prevTurns.map((t, i) => (
                <li key={i} className="prev-turn">
                  <div className="prev-q">
                    <span className="tag" data-tone="ok">问 {i + 1}</span>
                    <span>{t.user}</span>
                  </div>
                  <div className="prev-a">
                    <span className="tag">答 {i + 1}</span>
                    <span>{t.assistant}</span>
                  </div>
                </li>
              ))}
            </ol>
          </details>
        )}
        <p className="foot-note">
          回答由模型基于上述工具返回的数据组织，数据来自 crm / scanner / tsm-hub / cicdkit / lan / talentlens / resolve-lume 七个节点
          （网关、CI/CD、局域网看板、GitHub 人才雷达与智能工作台均只读），不含客户明细。整个过程由 lume 框架的 ReAct 循环驱动，无额外服务进程。
        </p>
      </section>
    </>
  );
}
