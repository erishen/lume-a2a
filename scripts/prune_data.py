#!/usr/bin/env python3
"""prune_data.py — lume-a2a 数据无界增长防护（对齐 tsm-hub 的 usage 90 天保留策略）。

清理对象（全部是冷文件，删了不影响运行中的任务）：
  1. data/self/agent-trace.jsonl   只保留近 90 天的行（按每行 ts 判断）
  2. data/*/a2a-tasks/<node>/*.json 每个节点目录只保留最新 50 个（.lock 不动）

用法：python3 scripts/prune_data.py [--dry-run]
     make prune        # 同上
"""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRACE_DAYS = 90
TASK_KEEP = 50


def prune_trace(dry: bool) -> int:
    p = ROOT / "data" / "self" / "agent-trace.jsonl"
    if not p.exists():
        return 0
    cutoff = time.time() - TRACE_DAYS * 86400
    kept, dropped = [], 0
    for line in p.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            ts = float(json.loads(line).get("ts", 0))
        except (json.JSONDecodeError, ValueError, TypeError):
            ts = 0.0
        # ts 解析不出来的行**保留**（宁可多存，不删看不懂的数据）
        if ts and ts < cutoff:
            dropped += 1
        else:
            kept.append(line)
    if not dry:
        p.write_text("\n".join(kept) + ("\n" if kept else ""), encoding="utf-8")
    return dropped


def prune_tasks(dry: bool) -> int:
    dropped = 0
    for task_dir in sorted((ROOT / "data").glob("*/a2a-tasks/*")):
        files = [f for f in task_dir.glob("*.json")]
        if len(files) <= TASK_KEEP:
            continue
        files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
        for f in files[TASK_KEEP:]:
            if not dry:
                f.unlink()
            dropped += 1
    return dropped


def main() -> int:
    dry = "--dry-run" in sys.argv
    td = prune_trace(dry)
    kd = prune_tasks(dry)
    mode = "[dry-run] " if dry else ""
    print(f"{mode}agent-trace: 删 {td} 条过期行（保留 {TRACE_DAYS} 天）")
    print(f"{mode}a2a-tasks: 删 {kd} 个过期任务文件（每节点保留最新 {TASK_KEEP}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
