# lume-a2a 架构

> 本文档描述代码**当前**的结构与决策依据;业务叙事(客户经营)与部署细节见 `README.zh.md`。

## 1. 定位与边界

lume-a2a 是**跨项目 A2A(Agent-to-Agent)通讯的演示控制台**,核心卖点不是"两台机器能互发
HTTP",而是**两个真实在跑的 lume 节点(crm / scanner)能互相识别并交换真实数据**。

- **产品定位克制**:客户经营工具("今天该联系哪个行业的客户"),不是荐股工具。输出只到
  行业级,不含证券代码与买卖方向 —— 刻意的合规设计。
- **查询工作台 vs 执行工作台**:a2a 自己只"开口"(查询、发现、协商、计划),"动手"(执行、
  写)永远留在各节点自己。`task.delegate` 把活派给 executor(resolve-lume 的 sidecar),
  a2a 只记任务态、做签名代理 —— 边界由**接入纪律**撑,不是代码开关(详见 §7、§11)。
  对照:resolve-lume 是全家桶里会执行的工作台(PSE 编排 + sidecar 42 工具),
  它接入 a2a 时也只亮"菜单"(skills/tools 目录),不亮"手"(执行面)。

## 2. 拓扑总览

```
                        ┌──────────────────────────────────────────────┐
                        │  lume-a2a 节点 (node.lume, 默认 :18190)      │
                        │                                              │
  浏览器 (React 控制台) │  前端 /api/*  ──► node.lume 路由 ──► src/*   │
  ◄────────────────────┤                                              │
                        │  /a2a JSON-RPC ◄────► 对端 agent            │
                        │  /peer/* (签名)  ◄──► 对端 peer 直连        │
                        └──────────┬───────────────────────────────────┘
                                   │ fleet.invoke(唯一跨节点入口, 签名 peer 通道)
              ┌────────┬──────────┼──────────┬───────────┬───────────┐
              ▼        ▼          ▼          ▼           ▼           ▼
            crm     scanner   tsm-hub     lan     talentlens   resolve-lume
           :18102   :18103                            :18114
              │ 各节点只暴露自己声明的只读能力(签名 /peer/invoke, fail-closed)
              │
              └─ resolve-lume: agent-httpd(编排) + sidecar(:3000, 42 工具, 动手层)
```

节点默认表(`fleet.lume`,`PEER_FLEET` 可覆盖)7 家:
`crm`、`scanner`、`tsm-hub`、`cicdkit`、`lan`、`talentlens`、`resolve-lume`。

## 3. 运行时依赖与构建(vendor)

| 依赖 | 位置 | 说明 |
|---|---|---|
| **framework 二进制** | `vendor/lume/bin/lume`(不入库) | `erishen/lume` 静态发行版(pinned `LUME_VERSION=v0.12.2`),含 agent 框架 + RSI/量化内建 + llm-router。本地有 `../lume` 时软链,单独 clone 走 release |
| **共享 .lume 库** | `vendor/lume-core/lib/*.lume`(入库) | `peer.lume`(签名/验签/单次请求)、`identity.lume` 等 10 个模块。解释器按路径 import,必须随仓走 |
| **版本戳** | `vendor/.vendor-stamp`、`vendor/.lume-version`(入库) | 记录 bin 版本 + lib 来源,可复核 |

`scripts/vendor_lume.sh` + `make vendor` / `make bootstrap`(均已声明 `.PHONY`)负责填充;
`make dev` / `make check` 依赖 `vendor` 前置。

> 二进制必须是 **framework**,不是语言核心(`lume-core/bin/lume-core`):
> 业务内建只在 framework 里,拿语言核心 `--check` 会漏报。

Docker(`make docker-up`)与本地同构:二进制拉 `erishen/lume` v0.12.2 静态包,
库拉 `erishen/lume-core` v0.12.1,落点 `/app/vendor/lume-core/lib` 与本地一致,不分叉。

## 4. 模块分工

| 模块 | 行数 | 职责 |
|---|---|---|
| `node.lume` | 742 | 主入口:`server{}` 路由 + A2A JSON-RPC 分派 + 启动自检 + SSE |
| `src/a2a.lume` | 567 | **任务状态机 + Agent Card + `dispatch()`**:peer / A2A / local-invoke 三条链路的**唯一实现**;`cap_delegate` / `observe_delegate`(executor 委派) |
| `src/negotiate.lume` | 454 | 规则版协商引擎(提案/拒绝/共识),LLM 版走 `/api/negotiate/llm` |
| `src/agent.lume` | 303 | 工具注册(纯 lume,ReAct 循环交给框架);25 个无参只读工具,自检清单 `registered()` |
| `src/fleet.lume` | 208 | **跨节点调用唯一入口** + trace 埋点;`invoke` / `invoke_args`(带参变体) |
| `src/catalog.lume` | 133 | 能力目录:前端面板、Agent Card skills、派发三处**同源** |
| `src/sector.lume` | 229 | 行业动向(scanner 侧摘要 + 共振) |
| `src/trace.lume` | 148 | 节点间调用埋点(Agent 过程页数据源) |
| `src/proto_encode.lume` / `src/peer_proto.lume` | 229 / 215 | A2A 字节编码 / peer 帧拼拆与路由 |
| `src/graph.lume` + `src/entity.lume` | 199 / 149 | 实体层:USCC 做主键(GB 32100 校验位),实体对齐 |
| `src/outreach.lume` + `src/industry.lume` | 144 / 156 | 客户经营链路:今天该联系谁、由头 |
| `.cleaned/dead-code/demo.lume` | — | 演示场景(已退役的假能力对照页),**已归档、不在 check/build 链路里**,仅供阅读旧协议示例 |
| `src/ui/*` | — | React 控制台(esbuild 打包到 `www/`,服务端直发静态文件) |

## 5. 节点间通讯:三条链路共享一个 dispatch

```
peer 直连   /peer/invoke   ─┐
A2A         /a2a (JSON-RPC) ─┼─► a2a.dispatch() ─► catalog.cap_of(cap_id) ─► 对应 cap_*
local-invoke /api/fleet/invoke ─┘        (白名单过滤: 节点在 PEER_FLEET + 能力在它声明清单里)
```

设计要点:

- **共用 `dispatch()`**:card 里说有、点进去 404 的口径不一致,在这里是构造上不可能发生的。
- **签名/验签复用 `lib/peer.lume` 一字未改**:两份实现必然漂移,这是纪律不是省事。
- **fail-closed**:未配 `PEER_ROOT` 时 peer 面整体关闭,而不是放行。
- **退役留痕**:`/peer/relay` 已退役但保留端点返回 410(而非删掉让它 404),调用方看得到"退役"而非"不存在"。

## 6. A2A 协议面:Agent Card、message-send 与任务生命周期

A2A 面只由三样东西拼起来,全部基于 A2A v1.0 + JSON-RPC 绑定;peer 侧签名复用 §5 的
同一份 `lib/peer.lume`,不另写一份:

**能力发现——`GET /.well-known/agent-card.json`(公开、未认证)。** "这个节点能干什么"的
规范唯一入口,不用带外"知道端口"。卡由 `src/a2a.lume` 的 `card()` 生成,`skills` 字段
直接取自 `catalog.lume`,所以"卡里说有、点进去 404"在结构上不可能发生。按 A2A 规范,
agent-card 是开放的发现端点,其余端点全部过签名。边界情况:节点绑 `0.0.0.0` 但未设
`PEER_PUBLIC_URL` 时,卡里 `url` 会写成 `127.0.0.1`,跨机客户端打不进来——`card()`
在这种情况下会往卡里写一条 `warnings`,而不是静默吞掉。

**消息通道——`POST /a2a`(JSON-RPC `message/send`)。** 请求带 `params.message.parts`
(文本)、可选 `contextId`;响应/任务里带 `status.state`。同一 `taskId` 再发一次
`message/send` 就是"接着这个任务说"(规范多轮续发:第一轮回 `input-required`,补上
参数再发,任务原地推进而非重建)。任务态是 §7 那组固定集合(`submitted`/`working` 活跃;
`completed`/`failed`/`canceled`/`rejected`/`input-required` 终态),**a2a 是任务态唯一写者**
(见 §7)。数据节点(crm/scanner 等)另实现 `message/stream`:同步执行完,把
`working → artifact → completed` 三条事件一次性回放成 SSE(非真·流式进度)。

**peer 签名——所有跨节点调用过 `lib/peer.lume` 一份。** 签名串 `node\n ts\n nonce\n scope`,
支持 HMAC 共享密钥 / 派生密钥 / Ed25519 非对称三种模式(优先级 ed25519 > derived > shared),
防重放是时间窗级别。全家族只此一份:姊妹应用的 `peer_node.lume` 与 a2a 的 `node.lume`
都 import 它,任何节点都不许自己再写验签逻辑(见 §10)。

**应用也可以 a2a(本节点只是聚合者)。** §2 的 7 个节点里,大多数本身就是 A2A 对等端,
不是"被 hub 拉一次的只读源":crm/scanner/lan/talentlens/blog 的 `peer_node.lume` 都原生
暴露 `/.well-known/agent-card.json` + `POST /a2a`,复用同一份 `lib/peer.lume`。卡里的
`agent_backed` 字段如实自报能力轻重:`crm` 无 LLM 推理面、写死 `false`(`message/send`
走"按关键词挑一个只读工具",不是模型作答);`scanner` 由 agent 探活动态决定;
`lan` 背后有真推理 agent、写 `true`;`talentlens` 是静态能力面(手搓卡、只声明工具端点);
`tsm-hub`/`cicdkit` 目前主要走签名 HTTP(`/peer/invoke`),A2A 端点待补;
`resolve-lume` 同时是能力目录与唯一执行器。a2a hub 做的是**聚合**这些对等端的卡与端点
成一个 fleet,控制台面对的是"7 个都能发 A2A 的对等端",不是"7 个只读数据源"。

## 7. A2A 任务状态机 与 task.delegate(executor 委派)

任务态:`submitted → working → completed / failed / canceled`,另有 `input-required`
(缺参可补)。任务以 JSON 落盘在 `.data/a2a-tasks/`,文件锁 + 原子 rename 保证一致性。

**长任务(C-A executor 委派)**:

```
task.delegate
  → cap_delegate: fleet.invoke_args("resolve-lume", "exec.submit", {prompt,...})
  → resolve-lume /peer/invoke(签名通道, Node 侧不碰 HMAC)
  → sidecar POST /api/jobs → 后台 job(真 spawn/exec 在这一层) → 返回 job_id
  → a2a 任务: working + payload{executor, job_id}
  → tasks/get: observe_delegate 懒推进(查 exec.status → 落 completed/failed/canceled)
```

三条设计纪律:

1. **a2a 是任务态唯一写者** —— executor 只当 sidecar 的签名代理,不回调、不写 a2a 任务文件。
2. **懒推进,无常驻 poller** —— 没有后台进程在等,`tasks/get` 时顺路推一步。
   旧宿主 poller `a2a_worker.py` 已归档到 `.cleaned/dead-code/`(它只推进已删除的
   `batch.process`,死代码)。
3. **不回退** —— executor 不可达就 `input-required` + 可操作提示,绝不悄悄改由 a2a 自己跑。

## 8. Agent 能力面

- **5 个对外能力**(`catalog.lume`,与 Agent Card、`/api/capabilities` 同源):
  `sector.movement`、`customer.reach`、`entity.resolve`、`task.delegate`、`node.capabilities`。
- **25 个 Agent 工具**(`agent.lume`):按域分 `crm_*` / `scanner_*` / `tsm_*` /
  `cicd_*` / `lan_*` / `talent_*` / `resolve_*`,全部**无参、只读摘要**——
  节点侧已做摘要纪律(裁字段、去凭据、不含参数值),a2a 原样透传。
- **写能力不接 Agent 面**:`task.delegate` 目前也只在 JSON-RPC 面(`message/send`),
  不注册为 Agent 工具 —— 不让"问 Agent"页变成能动手的杂物箱。

## 9. 前端(6 个 Tab)

`App.tsx` 单页壳 + `api.ts`(同源 fetch)直连 node.lume 的 `/api/*`:

| Tab | 组件 | 回答的问题 |
|---|---|---|
| 问 Agent | `Ask.tsx` | 一句话跨节点提问,它自己决定查哪几个节点 |
| 客户经营 | `Outreach.tsx` | 今天该联系哪个行业的客户、由头 |
| 实体对齐 | `Entity.tsx` | USCC 主键覆盖度、缺口在哪 |
| A2A 协商 | `Negotiate.tsx` | 两个 agent 怎么谈出可行解(规则版 / LLM 版) |
| Agent 过程 | `Agent.tsx` | 节点间实际发生了什么(trace 流水,含失败/空手而归) |
| 任务 | `Tasks.tsx` | `task.delegate` 派出的任务到哪一步(working 懒推进、可取消) |

「任务」页刻意**不做 executor 控制台**(看 sidecar job 明细/SSE 流是执行侧的事,
归 resolve-lume)。

## 10. 安全模型

| 层 | 机制 |
|---|---|
| 节点身份 | `PEER_ROOT`(签名根)+ 节点名,Ed25519;`peer.lume` 统一签发/验签 |
| 跨节点调用 | `/peer/invoke` HMAC 签名 + 注册表校验(fail-closed);`/api/fleet/invoke` 两层白名单(节点在 `PEER_FLEET` + 能力在对方声明清单) |
| 本控制台 | `/api/*` 不鉴权,但只绑 `127.0.0.1`;公网暴露走反代 + TLS |
| 数据流 | peer/A2A 摘要面只回传"节点名 + job_id + 泛化错误";**`task.delegate` 终态的 `answer` 是 executor 执行输出**——可能含宿主数据,委托前要对被委托的活做脱敏判断(README「长任务」节有合规口径) |
| 开源闸门 | `make privacy`(`scripts/check_public.lume`):扫凭据字段 / 长 hex / `.gitignore` 覆盖 |

## 11. 已知边界(刻意的,不是欠账)

- **无 spawn/exec**:lume 单二进制 + 同步 `http_*`,重执行甩给 executor(resolve-lume
  sidecar)。lume-core 的 `TODO.md` P14 记了"若要纯 core executor 需要 `spawn()` +
  流式两内建"。
- **无 SSE 任务进度流**:任务推进靠 `tasks/get` 懒拉,没有服务端推送。
- **Agent 面零写工具**:见 §8,这是边界不是缺口。
- **`/peer/relay` 退役**:多跳 relay 场景删除(假能力收敛的产物),端点留 410。
