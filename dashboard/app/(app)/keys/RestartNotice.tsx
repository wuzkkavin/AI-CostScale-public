import { Notice } from "@/components/ui";

/** 會讓閘道重啟的動作，送出前一律先講這一段。時間與還原方式以主機端套用程式的實際行為為準。 */
export default function RestartNotice() {
  return (
    <Notice tone="warn" title="套用時閘道會重新啟動">
      重新啟動期間，所有經過閘道的軟體都會請求失敗，尖峰時段請不要按。送出後一分鐘內開始，整個過程約 50 到 80
      秒。沒有成功會自動還原，結果看這一頁的「套用紀錄」。
    </Notice>
  );
}
