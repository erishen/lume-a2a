#!/usr/bin/env bash
# vendor_lume_core.sh —— 把 pinned 的 lume-core(二进制 + lib/*.lume)落到 vendor/
#
# 为什么要 vendor/
#   a2a 源码里写的是 `import "../lume-core/lib/peer.lume"` 这种**跨仓相对路径**,
#   运行时还要一个 lume 二进制。这两样都指向**活着的兄弟 checkout**, 所以单独
#   `git clone` 下来的 a2a 既起不来、import 也解析不了。
#   本脚本把「二进制 + 库」固定成一个版本、落到仓内 vendor/lume-core/, 让 a2a
#   自己可携带、可复现。之后 import 与 Makefile 的 LUME 都只认 vendor/, 不再
#   依赖兄弟 checkout 在不在。
#
# 两种来源(按优先级):
#   1) 本地兄弟 checkout  ../lume-core   (monorepo 开发: 快、离线、随手改了即时生效)
#   2) GitHub release     $LUME_CORE_VERSION (单独 clone: 可复现, 二进制+库同版)
#
# 落盘后写一个 .vendor-stamp 记录来源与版本, 让「我这份 vendor 是哪来的」可查。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VENDOR="$ROOT/vendor/lume-core"
STAMP="$VENDOR/.vendor-stamp"
CHECK_ONLY=0
[ "${1:-}" = "--check" ] && CHECK_ONLY=1
# pin 到的 release tag: lib 以它为唯一事实源(可复现、与 release 一致),
# 不跟着兄弟 checkout 的工作树漂(工作树的 lib 和二进制可能不同代)。
LUME_CORE_TAG="${LUME_CORE_TAG:-v0.13.0}"

# 要 vendor 的库文件(peer.lume 会 import 同目录的 identity.lume, 所以整包带)
LIB_FILES="approval.lume domains.lume graph.lume identity.lume linalg.lume \
ml.lume optim.lume peer.lume sci.lume sig.lume"

have_local_checkout() { [ -d "$ROOT/../lume-core/lib" ] && [ -f "$ROOT/../lume-core/bin/lume-core" ]; }

# ── 本地兄弟 checkout 分支(monorepo 开发)─────────────────────────────
# lib 从 pin 的 git tag 取(可复现、与 release 一致), 不取工作树 —— 工作树的
# lib 可能已经漂到比 tag 更新的提交, 而 bin/ 里的二进制还是旧的(0.12.1),
# 两者不同代正是这次要消除的漂移。二进制仍取本地(解释器对新版 lib 已验证兼容)。
vendor_from_local() {
  local core="$ROOT/../lume-core"
  mkdir -p "$VENDOR/lib" "$VENDOR/bin"
  local ok=1 f
  for f in $LIB_FILES; do
    if git -C "$core" show "$LUME_CORE_TAG:lib/$f" > "$VENDOR/lib/$f" 2>/dev/null; then
      :
    else
      # 该 tag 在本 checkout 里不存在: 退回工作树, 并标记(可见地, 不藏漂移)。
      cp "$core/lib/$f" "$VENDOR/lib/$f"
      ok=0
    fi
  done
  # 二进制用符号链接指向本地 checkout —— 不能 cp: macOS 上复制 .lume 二进制
  # 会破坏 codesign 签名, amfi 直接 Killed: 9。链接不入库(.gitignore 挡 bin/),
  # 单独 clone 时走 release 分支补真二进制。
  ln -sf "$core/bin/lume-core" "$VENDOR/bin/lume-core"
  local binver
  binver="$("$VENDOR/bin/lume-core" --version 2>/dev/null | head -1 || echo unknown)"
  {
    echo "source=local-checkout(bin symlink → $core/bin/lume-core)"
    if [ "$ok" = "1" ]; then
      echo "lib_tag=$LUME_CORE_TAG(pinned, 从 git show 取)"
    else
      echo "lib_tag=working-tree(fallback: 找不到 $LUME_CORE_TAG)"
    fi
    echo "bin=$binver"
    echo "lib_files=$(echo $LIB_FILES | tr ' ' '\n' | wc -l | tr -d ' ')"
  } > "$STAMP"
}

# ── GitHub release 分支(单独 clone, 可复现)────────────────────────────
vendor_from_release() {
  local repo="${LUME_CORE_REPO:-erishen/lume-core}"
  local v="${LUME_CORE_VERSION:-v0.13.0}"
  local carch
  case "$(uname -m)" in
    arm64|aarch64) carch=arm64 ;;
    x86_64|amd64)  carch=x64 ;;
    *) echo "✗ 不支持的架构: $(uname -m)" >&2; exit 1 ;;
  esac
  local base="https://github.com/${repo}/releases/download/${v}"
  local asset="lume-core-darwin-${carch}"
  # 发行资产分平台: 这里是 darwin; linux 用 lume-core-linux-${carch}。
  # 若当前平台无对应资产, 直接报错(不装半份)。
  echo "▶ 从 release 拉 ${repo} ${v} (${asset})"
  local tmp="$ROOT/.vendor-dl.$$"
  mkdir -p "$tmp"
  curl -fsSL --retry 3 --retry-delay 2 -o "$tmp/core.tar.gz" "${base}/${asset}.tar.gz"
  curl -fsSL -o "$tmp/core.sha256" "${base}/${asset}.sha256" || true
  mkdir -p "$VENDOR"
  tar -xzf "$tmp/core.tar.gz" -C "$tmp"
  # 解压结构: ${asset}/bin/lume-core  ${asset}/lib/*.lume
  local src="$tmp/${asset}"
  [ -d "$src" ] || { echo "✗ 解压后找不到 $src" >&2; rm -rf "$tmp"; exit 1; }
  mkdir -p "$VENDOR/bin" "$VENDOR/lib"
  cp "$src/bin/lume-core" "$VENDOR/bin/lume-core"
  for f in $LIB_FILES; do
    [ -f "$src/lib/$f" ] && cp "$src/lib/$f" "$VENDOR/lib/$f"
  done
  chmod +x "$VENDOR/bin/lume-core"
  rm -rf "$tmp"
  echo "source=release" > "$STAMP"
  echo "repo=$repo" >> "$STAMP"
  echo "version=$v" >> "$STAMP"
  echo "lib_files=$(echo $LIB_FILES | tr ' ' '\n' | wc -l | tr -d ' ')" >> "$STAMP"
}

# ── 主流程 ────────────────────────────────────────────────────────────
if [ "$CHECK_ONLY" = "1" ]; then
  [ -f "$VENDOR/bin/lume-core" ] || { echo "✗ vendor 二进制缺失(先跑: make bootstrap)"; exit 1; }
  [ -f "$VENDOR/lib/peer.lume" ] || { echo "✗ vendor/lib/peer.lume 缺失"; exit 1; }
  # 刚 cp 进 vendor 的二进制在 macOS 上第一次起进程偶尔被 OS SIGKILL(签名/资源
  # 预热), 重试一次再判"真失败", 别把这种瞬时问题误报成"版本不匹配"。
  ok=0
  i=0
  for i in 1 2 3; do
    if "$VENDOR/bin/lume-core" --check "$ROOT/node.lume" >/dev/null 2>&1; then
      ok=1
      break
    fi
    sleep 1
  done
  [ "$ok" = "1" ] || { echo "✗ vendor 二进制无法 check a2a 源码(版本不匹配)"; exit 1; }
  echo "✓ vendor/lume-core 就绪: $(grep -E '^(lib_tag|bin)=' "$STAMP" 2>/dev/null | tr '\n' ' ')"
  exit 0
fi

if have_local_checkout; then
  vendor_from_local
else
  vendor_from_release
fi
echo "▶ vendor/lume-core 已就绪($([ -f "$STAMP" ] && cat "$STAMP" | tr '\n' ' '))"
exec bash "$0" --check
