import type { usageState } from "@/lib/keys-view";
import RestartNotice from "./RestartNotice";
import UsageUnknownNotice from "./UsageUnknownNotice";

/** 移除金鑰的確認視窗內容。 */
export default function RemoveKeyBody({ usage, modelNames }: { usage: ReturnType<typeof usageState>; modelNames: string[] }) {
  if (usage === "unfilled") {
    return (
      <>
        <p>這一格還沒填金鑰，移除不影響軟體。</p>
        <RestartNotice />
      </>
    );
  }
  return (
    <>
      {usage === "known" ? null : <UsageUnknownNotice />}
      <p>閘道不再使用這把金鑰。{modelNames.join("、")} 會改用剩下的金鑰，軟體那邊不用改。</p>
      <p>
        金鑰內容會留在主機上，按錯可以救回來。要讓它真正作廢，請在移除完成後，到供應商的後台停用；順序反過來會出現時好時壞的失敗。
      </p>
      <RestartNotice />
    </>
  );
}
