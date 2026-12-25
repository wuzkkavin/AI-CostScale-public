import { Notice } from "@/components/ui";

/** 移除金鑰的確認視窗：看不到用量時，不能讓人以為這把沒有人在用。 */
export default function UsageUnknownNotice() {
  return (
    <Notice tone="error" title="目前讀不到用量，無法確認有沒有人在用">
      請先不要移除。關掉這個視窗，等「今天」與「最近成功」看得到內容，再決定要不要移除。
    </Notice>
  );
}
