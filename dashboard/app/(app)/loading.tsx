import { DataState } from "@/components/ui/DataState";

/** 換頁時先顯示的骨架。形狀照一般頁面：上面一塊摘要、下面一張表。 */
export default function Loading() {
  return (
    <>
      <section className="block">
        <div className="panel">
          <DataState kind="loading" what="這一頁" rows={2} />
        </div>
      </section>
      <section className="block tight" aria-hidden="true">
        <div className="panel">
          <DataState kind="loading" rows={6} />
        </div>
      </section>
    </>
  );
}
