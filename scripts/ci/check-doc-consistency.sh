#!/usr/bin/env bash
# 文档一致性闸：防止「同一事实散在多份文档、改一处漂三处」的那类回归。
#
# 为什么需要它：这个仓库踩过两次同类问题——退款口径（原路/自动退）和巡检范围
# （只扫 processing）都是「代码与脚本改了、文档还留着旧说法」，而两次都没人发现。
# 单测闸覆盖不到 Markdown，所以单独加一道。
#
# 用法：scripts/ci/check-doc-consistency.sh        # 退出码 0 = 通过，1 = 有违规
# 规则写在 RULES 区，加规则时请同时加一条自测说明。
set -uo pipefail

cd "$(git rev-parse --show-toplevel 2>/dev/null || echo .)" || exit 2

PLAYBOOK=docs/support-playbook.md
RUNBOOK=docs/ops-runbook.md

fail=0
check() {  # check <描述> <命令...>
  local desc="$1"; shift
  if "$@"; then
    printf 'ok    %s\n' "$desc"
  else
    printf 'FAIL  %s\n' "$desc" >&2
    fail=1
  fi
}

# ---- 规则 1：不再出现「N 个工作日到账」这类退款时效承诺 ----
# 例外：口径守则本身会引用旧说法提醒「不要出现」。
hits=$(grep -rn "个工作日" README.md docs/*.md 2>/dev/null \
        | grep -v "不要出现" | grep -v "不承诺工作日" | grep -v "禁止任何" | grep -v "不许说" | grep -v "红线" || true)
if [ -n "${hits}" ]; then printf '%s\n' "${hits}" >&2; fi
check "无『N 个工作日到账』类退款时效承诺" test -z "${hits}"

# ---- 规则 2：不能把管理员发起写成所有渠道款都需手动打款 ----
hits=$(grep -En '退款.{0,6}(100% 人工|一律.{0,4}人工)' README.md docs/*.md || true)
if [ -n "${hits}" ]; then printf '%s\n' "${hits}" >&2; fi
check "未把所有退款误写为必须手动打款" test -z "${hits}"

# ---- 规则 3：说明谁能发起退款、哪些渠道有自动原路能力 ----
check "客服剧本说明管理员发起退款" grep -q '退款由管理员' "${PLAYBOOK}"
check "订单说明区分 XorPay 自动原路与手动退款登记" grep -q 'XorPay.*自动原路.*手动.*凭证' docs/orders-and-services.md

# ---- 规则 4：退款时限只维护在巡检说明中 ----
for threshold in '24 小时' '48 小时'; do
  check "订单巡检含内部时限「${threshold}」" grep -qF -- "${threshold}" "${RUNBOOK}"
done
check "客服处理指向订单巡检" grep -qF '(ops-runbook.md#订单巡检)' "${PLAYBOOK}"

# ---- 规则 5：值班人必须被写明（不许只写「人盯」） ----
check "客服剧本写明值班人" grep -q "值班人" "${PLAYBOOK}"
check "运维手册写明值班人" grep -q "值班人" "${RUNBOOK}"

# ---- 规则 6：退款时限必须有机器提醒（D 类）且状态取值已标注 ----
check "运维手册含 D 类（退款超时巡检）" grep -q "D 退款超时" "${RUNBOOK}"
check "巡检区分新旧退款状态" grep -q 'D 退款超时.*`review`.*旧.*`processing`' "${RUNBOOK}"

# ---- 规则 7：巡检不得退回「只扫 processing」的旧口径 ----
# 允许出现 processing，但同一处不许再说「crypto 单停在 processing」。
hits=$(grep -rn "停在 \`processing\`\|停在 processing" docs/*.md 2>/dev/null || true)
if [ -n "${hits}" ]; then printf '%s\n' "${hits}" >&2; fi
check "无『crypto 单停在 processing』的旧判据" test -z "${hits}"

if [ "${fail}" -ne 0 ]; then
  printf '\n文档一致性闸未通过：先按上面 FAIL 行改文档，再改本脚本的规则。\n' >&2
  exit 1
fi
printf '\n全部通过。\n'
