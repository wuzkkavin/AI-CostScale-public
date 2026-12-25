#!/bin/bash
# 自助發放虛擬金鑰（給沒有瀏覽器工作階段的專案 AI 用）。在安裝 AI CostScale 的那台主機上執行。
#
#   bash scripts/issue-key.sh <軟體名稱> [說明]
#   bash scripts/issue-key.sh <軟體名稱> --force    # 重發（撤銷舊鑰，可用模型與上限照舊）
#
# 金鑰只會印出一次，請立刻存好。實際的流程在同一個資料夾的 issue-key.py。
exec python3 "$(dirname "$0")/issue-key.py" "$@"
