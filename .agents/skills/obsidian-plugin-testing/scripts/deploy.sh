#!/usr/bin/env bash
# 构建并部署 Obsidian 插件三件套到 vault。不触碰 data.json。
# 用法: deploy.sh <源码仓> <插件目录> [vault 目录]
set -euo pipefail

REPO="${1:?用法: deploy.sh <源码仓> <插件目录> [vault 目录]}"
DEST="${2:?缺少插件目录}"
VAULT="${3:-}"

cd "$REPO"
if [ -f "package.json" ] && command -v node >/dev/null 2>&1; then
  HAS_BUILD=$(node -e "const p=require('./package.json'); console.log(p.scripts && p.scripts.build ? 1 : 0)")
  HAS_TEST=$(node -e "const p=require('./package.json'); console.log(p.scripts && p.scripts.test ? 1 : 0)")
  if [ "$HAS_BUILD" = "1" ]; then npm run build; fi
  if [ "$HAS_TEST" = "1" ]; then npm test; fi
fi
git diff --exit-code -- main.js styles.css >/dev/null 2>&1 || {
  echo "警告：main.js 未被提交，或与源码不同步（本地开发中可忽略）" >&2
}

mkdir -p "$DEST"
cp main.js manifest.json "$DEST/"
if [ -f "styles.css" ]; then
  cp styles.css "$DEST/"
else
  echo "警告：源缺 styles.css，跳过该文件" >&2
fi
echo "已部署到 $DEST"
if [ -n "$VAULT" ]; then
  cd "$VAULT"
  obsidian restart
  sleep 2
  ALIVE=0
  for _ in $(seq 1 15); do
    RES=$(obsidian eval code='(() => !!window.app)()' 2>/dev/null || true)
    if echo "$RES" | grep -q "true"; then
      echo "$RES"
      ALIVE=1
      break
    fi
    sleep 1
  done
  if [ "$ALIVE" != "1" ]; then
    echo "警告：obsidian restart 后 15 秒内未检测到 alive=true" >&2
  fi
fi
