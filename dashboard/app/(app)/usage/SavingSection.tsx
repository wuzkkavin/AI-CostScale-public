import { Notice } from "@/components/ui";
import { getAppModelUsage, getFxRate } from "@/lib/db";
import { listConfigDeployments, readGateway } from "@/lib/keys";
import { isLoadFailed } from "@/lib/load-state";
import ModelSwapPanel from "./ModelSwapPanel";
import ThinkingSharePanel from "./ThinkingSharePanel";

/** 省錢建議：換模型試算與思考佔比共用同一次查詢，固定看過去 30 天。 */
export default async function SavingSection() {
  const [usage, gw, cfg, fx] = await Promise.all([
    getAppModelUsage(30),
    readGateway(),
    listConfigDeployments(),
    getFxRate(),
  ]);
  const gateway = {
    live: gw.live,
    // 免費額度的模型不當候選：量一大就用完，也不是「改付這個價錢」。
    configNames: cfg.filter((c) => c.pricing !== "free" && !c.noKey).map((c) => c.modelName),
    failed: gw.error !== null || cfg.length === 0,
  };
  const fxFailed = isLoadFailed(fx);

  return (
    <>
      {fxFailed ? (
        <Notice tone="warn" className="usage-gap">
          匯率暫時讀不到，下面的台幣是用備用匯率換算的，只供參考；美元金額不受影響。
        </Notice>
      ) : null}
      <ModelSwapPanel usage={usage} gateway={gateway} fx={fx.rate} />
      <ThinkingSharePanel usage={usage} fx={fx.rate} />
    </>
  );
}
