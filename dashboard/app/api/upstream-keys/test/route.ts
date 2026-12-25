import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import { readJsonObject, requiredText } from "@/lib/api-input";
import { connectFailure } from "@/lib/connect-problem";
import { canTest, testDeployment } from "@/lib/key-test";
import { getKeyInventory } from "@/lib/keys";
import { isPlaceholderTail } from "@/lib/placeholder-pool";

export const dynamic = "force-dynamic";

/** 測試一把已經在用的金鑰。只收代號與模型名稱，要打哪個部署由伺服器自己查。 */
export async function POST(request: NextRequest) {
  const guard = await requireSession();
  if (guard) return guard;

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const envName = requiredText(parsed.body.envName);
  const modelName = requiredText(parsed.body.modelName);
  if (!envName || !modelName) return NextResponse.json({ error: "要指定金鑰與模型" }, { status: 400 });
  const inv = await getKeyInventory();
  const problem = inv.configError ?? inv.gatewayError;
  if (problem) return NextResponse.json({ error: `現在不能測試：${problem}` }, { status: 503 });
  // 訂閱與 Google Cloud 憑證檔不是供應商金鑰，測了會用掉訂閱額度，也看不出是哪一把。
  const key = inv.keys.find((k) => k.envName === envName && k.kind === "provider");
  const found = key?.deployments.find((d) => d.modelName === modelName);
  if (!found) return NextResponse.json({ error: "找不到這把金鑰或這個模型，請重新整理再試" }, { status: 404 });
  if (isPlaceholderTail(key?.tail)) return NextResponse.json({ error: "這一格還沒填金鑰，沒有東西可以測" }, { status: 400 });
  if (!canTest(found)) {
    return NextResponse.json({ error: "圖片、影片與語音模型一測就會計費，不提供測試" }, { status: 400 });
  }
  // 筆數對不上時看不出哪個部署是這一把，測了會把別把的結果算到它頭上。
  if (!found.deploymentId || !found.certain) {
    return NextResponse.json({ error: "閘道載入的設定跟設定檔不一樣，現在分不出是哪一把。剛改過的話，等兩分鐘重新整理再測" }, { status: 409 });
  }
  try {
    return NextResponse.json({ result: await testDeployment(found.deploymentId) });
  } catch (err) {
    return NextResponse.json({ error: `沒有測到結果：${connectFailure("閘道", "key test", err)}` }, { status: 503 });
  }
}
