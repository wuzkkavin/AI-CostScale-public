/**
 * 同一次畫面請求內，同樣的參數只查一次資料庫，結果由頁首與頁面各區塊共用。
 *
 * 只在畫面渲染時有作用（React 的 cache）。API、排程與測試裡每次呼叫都重新查，
 * 所以寫入之後再讀一定是新的。
 *
 * 每個呼叫端拿到的是自己的一份複本：就地排序或改欄位不會影響別人。
 * 「讀不到」的標記認的是物件本身，複製時要一起帶過去。
 */
import { cache } from "react";
import { isLoadFailed, markLoadFailed } from "./load-state";

function copyOf<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  let copy: unknown;
  if (Array.isArray(value)) copy = value.map(copyOf);
  else if (value instanceof Date) copy = new Date(value);
  else if (Object.getPrototypeOf(value) === Object.prototype) {
    copy = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyOf(v)]));
  } else throw new Error("perRequest 只支援陣列、一般物件與日期");
  return (isLoadFailed(value) ? markLoadFailed(copy) : copy) as T;
}

/** 參數限數字與字串：共用與否看參數是否相等，傳日期物件進來永遠不會共用。 */
export function perRequest<A extends (number | string)[], T>(run: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
  const shared = cache(run);
  return async (...args) => copyOf(await shared(...args));
}
