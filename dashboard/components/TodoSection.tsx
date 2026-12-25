import { connection } from "next/server";
import { loadTodos } from "@/lib/todo-data";
import TodoPanel from "./TodoPanel";

/** 每一頁最上面的「待處理事項」。沒有事項、也沒有讀取失敗時什麼都不渲染。 */
export default async function TodoSection() {
  // 環境變數與資料庫都要在請求當下讀，不能在建置時就定死。
  await connection();
  const { items, failed } = await loadTodos();
  if (items.length === 0 && failed.length === 0) return null;
  return <TodoPanel items={items} failed={failed} />;
}
