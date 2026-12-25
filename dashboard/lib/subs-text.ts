/** 信件與登入頁的文字組裝。純函式，方便測試。 */

/** 信尾的儀表板連結。沒設定對外網址時整段省略，不放任何預設網域。 */
export function dashboardFooter(base: string | null, path: string): string[] {
  return base ? ["", `儀表板：${base}${path}`] : [];
}

/**
 * 登入套件把失敗原因放在網址的 error 參數。AccessDenied 是 Google 帳號被擋；
 * CredentialsSignin 是帳號密碼登入失敗，detail 帶 locked_分鐘數 代表暫時鎖定。網址上的其他內容一律不顯示。
 */
export function loginErrorText(code: string, detail = ""): string {
  if (code === "CredentialsSignin") {
    const m = /^locked_(\d{1,3})$/.exec(detail);
    return m ? `輸錯次數太多，這個網路位置暫時不能登入。請等 ${m[1]} 分鐘後再試。` : "帳號或密碼不正確。";
  }
  if (code === "AccessDenied") {
    return (
      "登入失敗：這個 Google 帳號不在可登入的名單上。名單寫在安裝資料夾的 .env，欄位是 " +
      "AUTH_ALLOWED_EMAILS（多個帳號用半形逗號分開），改完要重建儀表板才會生效。"
    );
  }
  return (
    "登入沒有完成，這個錯誤和登入名單無關。請再按一次登入；一直失敗時，查看儀表板的執行紀錄，" +
    "用 Google 登入的話，並確認 .env 的 AUTH_GOOGLE_ID 與 AUTH_GOOGLE_SECRET 填對了。"
  );
}
