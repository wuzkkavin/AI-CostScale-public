import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireSession } from "@/lib/auth-guard";
import {
  getPool,
  listAppSubscriptions,
  readKeySettings,
  retireAppVkey,
  undoRetireAppVkey,
  markAclSynced,
  findAppById,
  findAppForLimit,
  findGatewayKeys,
  spendOfKeysSince,
  VERTEX_PASSTHROUGH_PATTERN,
} from "@/lib/db";
import { seedPeriodSpend } from "@/lib/hard-limit";
import { resolveAllowedBase } from "@/lib/acl";
import { expandSubModels, resyncNonSubModels } from "@/lib/key-models";
import { listDisabledModelNames } from "@/lib/keys";
import {
  appAfterFailedWrite,
  clearAbandonedKeys,
  GATEWAY_ADMIN_HELP,
  issueKey,
  keyBusyText,
  keyExpiredText,
  keyStillThere,
  leftoverText,
  renameKeyConfirmed,
  retryLaterText,
  settingsChangedText,
  unprovenKeyText,
  type Leftover,
} from "@/lib/issue-key";
import { deleteVirtualKey, listGatewaySubModelNames } from "@/lib/litellm";
import { parseId } from "@/lib/api-input";
import { isLoadFailed } from "@/lib/load-state";
import { formatUsd, monthRange } from "@/lib/format";

export const dynamic = "force-dynamic";

/**
 * 重新簽發某個軟體的虛擬金鑰。
 *
 * 為什麼需要這個：虛擬金鑰的明文**在系統裡任何地方都沒有存**——
 * LiteLLM 的 `LiteLLM_VerificationToken.token` 是 SHA-256 雜湊，
 * 只留一個遮罩提示（`sk-...Sknw`）。所以「把舊金鑰再顯示一次」做不到，
 * 弄丟之後唯一的路就是換一把新的。
 *
 * ## 順序，以及為什麼
 *
 * 1. 把舊金鑰的設定全部讀完，任一項讀不到就停，什麼都不動。
 * 2. 舊金鑰改名，讓出正式名稱。**LiteLLM 要求金鑰別名全站唯一**，不先讓開，新的會被回 400。
 * 3. 發新的，限制在同一次請求帶上，再讀回來確認真的套上（lib/issue-key.ts）。
 * 4. 寫進資料庫：資料庫仍然指著一開始讀到的那把才寫，再確認新金鑰還在閘道上。
 * 5. 最後才撤舊的。
 *
 * 第 2 到 4 步任何一步失敗：刪掉這次產生的新金鑰、把舊金鑰改回原名、回 503；
 * 是因為同時有另一次操作先完成的，回 409，而且不動那一次的金鑰。
 * 舊金鑰從頭到尾都能用，而且不會交出不受限制的新金鑰（2026-12-23 改；
 * 原本限制沒套上時仍照樣交出新金鑰並撤掉舊的）。
 *
 * 「讀得到，而且真的沒有限制」不算讀不到，照常重新簽發。
 *
 * ## 舊金鑰已經不在閘道上
 *
 * 讀得到、而且確定沒有這把時（例如封存沒成功，閘道晚一點才把金鑰停用），原本的可用模型查不到。
 * 第一次回 409 與 `code: "old_key_missing"`，請求帶 `{ "confirmDefaultModels": true }` 才照發：
 * 可用模型用預設清單，訂閱額度、每月硬上限、舊金鑰紀錄都從資料庫照搬。讀取失敗不算，照樣回 503。
 */

/** 請求可以不帶內容。只有明確寫 true 才算同意。 */
async function confirmedDefaults(request: Request): Promise<boolean> {
  const body: unknown = await request.json().catch(() => null);
  return !!body && typeof body === "object" && (body as Record<string, unknown>).confirmDefaultModels === true;
}

/**
 *
 * ## 為什麼要把舊金鑰記進 retired_vkey_ids
 *
 * 歸戶是拿 `apps.vkey_id` 比對 `LiteLLM_SpendLogs.api_key`。舊 token 的
 * 歷史紀錄不會因為金鑰被撤而消失，但會對不回任何軟體——於是那個專案
 * 過去的花費從排行榜上消失、整批跑進「未歸戶」。
 * 數字加起來還是對的，只是歸錯地方，**而且沒有任何錯誤訊息**。
 */
export async function POST(request: Request, ctx: RouteContext<"/api/apps/[id]/rotate-key">) {
  const guard = await requireSession();
  if (guard) return guard;

  const { id } = await ctx.params;
  const appId = parseId(id);
  if (appId === null) {
    return NextResponse.json({ error: "軟體編號（id）不合法" }, { status: 400 });
  }

  const allowDefaults = await confirmedDefaults(request);

  // 要在讀其他設定之前讀：之後任何一項被改過，存檔時都比得出來。
  const copied = await readKeySettings(getPool(), appId).catch(() => undefined);
  if (copied === undefined) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  const apps = await listAppSubscriptions();
  if (isLoadFailed(apps)) return NextResponse.json({ error: "暫時讀不到資料，請稍後再試" }, { status: 503 });
  const app = apps.find((a) => a.id === appId);
  if (!app || !copied) {
    return NextResponse.json({ error: "找不到這個軟體" }, { status: 404 });
  }

  const oldVkey = app.vkey_id;

  // 1. 動手之前先讀完舊金鑰的設定，任一項讀不到就停。
  let oldMissing = false;
  const stop = (reason: string) =>
    NextResponse.json(
      { error: `${reason}，所以沒有發新金鑰${oldMissing ? "" : "，舊金鑰照常可用"}。請稍後再試` },
      { status: 503 }
    );
  const oldKey = oldVkey ? await findGatewayKeys({ token: oldVkey }) : { keys: [], failed: false };
  if (oldKey.failed) return stop("暫時讀不到舊金鑰的可用模型");
  const old = oldKey.keys[0];
  oldMissing = !!oldVkey && !old;
  if (oldMissing && !allowDefaults) {
    return NextResponse.json(
      {
        code: "old_key_missing",
        error:
          "舊金鑰已經不在閘道上，它原本可以用哪些模型也查不到，所以還沒有發新金鑰。" +
          "要重新簽發的話，可用模型會變回預設清單；訂閱額度與每月硬上限會照舊。發完之後，請重新設定可用模型。",
      },
      { status: 409 }
    );
  }

  const { app: limitInfo, failed: limitUnread } = await findAppForLimit(appId);
  if (limitUnread || !limitInfo) return stop("暫時讀不到這個軟體的每月硬上限");
  const limitUsd = limitInfo.hard_limit_usd;
  const oldKeys = [oldVkey, ...limitInfo.retired_vkey_ids].filter((v): v is string => !!v);
  let spentUsd = 0;
  if (limitUsd != null) {
    // 本期花費要連舊金鑰一起算，否則月中換鑰等於把計數歸零、上限多送一輪。
    const spent = await spendOfKeysSince(oldKeys, new Date(monthRange(0).from));
    if (spent === null) return stop("暫時讀不到這個軟體本月的花費");
    spentUsd = Math.round(spent * 1e6) / 1e6;
  }

  const base = await resolveAllowedBase({ vertexPassthrough: app.vertex_passthrough });
  if (base.unreadable) return stop("暫時讀不到閘道的模型清單");
  let gatewaySubNames: string[];
  try {
    gatewaySubNames = await listGatewaySubModelNames();
  } catch {
    return stop("暫時讀不到閘道的訂閱模型清單");
  }

  /**
   * 舊金鑰此刻還能不能用。同時有別人按了重新簽發或封存時，它在這段時間裡就會被撤掉，
   * 所以每次回報前都重查，不能憑一開始讀到的狀況說它照常可用。
   */
  const oldKeyNow = async (): Promise<{ usable: boolean; text: string; archived?: boolean }> => {
    const [{ app: now, failed }, key] = await Promise.all([
      findAppById(appId),
      oldVkey ? findGatewayKeys({ token: oldVkey }) : { keys: [], failed: false },
    ]);
    if (now?.status === "archived") {
      return { usable: false, text: "這個軟體剛剛被另一次操作封存了，金鑰已經全部停用，不能再用。", archived: true };
    }
    if (!failed && now && now.vkey_id !== oldVkey) {
      return {
        usable: false,
        text: "這個軟體的金鑰剛剛已經被另一次操作換掉，請用那一次拿到的新金鑰。沒有拿到的話，請重新整理這一頁再按一次重新簽發。",
      };
    }
    if (!oldVkey) return { usable: false, text: "" };
    if (oldMissing) return { usable: false, text: "舊金鑰早就不在閘道上，這個軟體現在還沒有可以用的金鑰。" };
    if (!key.failed && key.keys.length === 0) {
      return { usable: false, text: "舊金鑰已經不在閘道上，不能再用。請重新整理這一頁，看這個軟體現在的狀態。" };
    }
    if (failed || key.failed) {
      return { usable: true, text: "現在讀不到舊金鑰的狀態，不確定它還能不能用。請過一分鐘重新整理這一頁再看。" };
    }
    return { usable: true, text: "舊金鑰照常可用，不用更換。" };
  };

  const sameName = await findGatewayKeys({ alias: app.name });
  if (sameName.failed) return stop("暫時讀不到閘道上的金鑰清單");
  const others = sameName.keys.filter((k) => k.token !== oldVkey).map((k) => k.token);
  const taken = others.length > 0 ? await clearAbandonedKeys(app.name, others) : "cleared";
  const later = retryLaterText(taken, app.name);
  if (later) return NextResponse.json({ error: `沒有換成新金鑰：${later}` }, { status: 409 });
  if (taken !== "cleared") {
    return NextResponse.json(
      {
        error:
          `閘道上有另一把金鑰也叫「${app.name}」，名稱不能重複，所以沒有發新金鑰。${(await oldKeyNow()).text}` +
          (taken === "unproven"
            ? unprovenKeyText(app.name)
            : "如果剛剛才按過重新簽發，請先等一分鐘、重新整理這一頁再看。" +
              `如果不是，請照${GATEWAY_ADMIN_HELP}做，確認那把金鑰沒有人在用之後刪掉它，再回來按一次。`),
      },
      { status: 409 }
    );
  }

  // 換鑰不該順便換權限（2026-11-10）：沿用舊金鑰勾選的模型與預設模型別名。
  // 本來就沒有舊金鑰時，才用新軟體的預設清單。
  const nonSub = old
    ? [
        ...resyncNonSubModels(
          old.models,
          base.models,
          VERTEX_PASSTHROUGH_PATTERN,
          (await listDisabledModelNames()) ?? old.models
        ).models,
        ...(app.vertex_passthrough ? [VERTEX_PASSTHROUGH_PATTERN] : []),
      ]
    : base.models;
  const limits = {
    models: [...new Set([...nonSub, ...expandSubModels(app.subs ?? [], gatewaySubNames)])],
    aliases: old?.aliases ?? {},
    maxBudgetUsd: limitUsd,
  };

  // 只要唯一就好，不需要好看。時間給人看，隨機碼保證不撞名：只用毫秒的話，同一毫秒內換兩次會撞。
  const retiredAlias = `${app.name}-retired-${Date.now()}-${randomUUID().slice(0, 8)}`;
  // 上次失敗後沒改回來的暫時名稱不是原名。
  const originalAlias = old?.alias && !old.alias.startsWith(`${app.name}-retired-`) ? old.alias : app.name;

  /** 收拾之後回報：新金鑰有沒有收乾淨、舊金鑰的名稱有沒有改回來，都照實際情況說。 */
  const fail = async (reason: string, leftover: Leftover, status = 503) => {
    const current = await oldKeyNow();
    const notes = [current.text, leftoverText(leftover, app.name, current.archived)];
    // 舊金鑰已經被撤掉，或新金鑰還占著名稱時，都不必改回去。
    const restored =
      !oldVkey ||
      !current.usable ||
      (leftover !== "left" && (await renameKeyConfirmed(oldVkey, originalAlias)).outcome === "done");
    if (!restored) {
      notes.push(`舊金鑰在閘道上的名稱暫時是「${retiredAlias}」，不影響使用，下次重新簽發成功後就會消失。`);
    }
    return NextResponse.json({ error: `沒有換成新金鑰：${reason}　${notes.join("")}` }, { status });
  };

  // 2. 舊金鑰改名，讓出正式別名。
  if (oldVkey && old) {
    const renamed = await renameKeyConfirmed(oldVkey, retiredAlias);
    // 有回報錯誤就停。逾時但其實已經改掉的，fail 會改回來。
    if (renamed.error !== null) {
      if (renamed.outcome !== "unchanged") return fail(renamed.error, "clean");
      return NextResponse.json(
        { error: `沒有換成新金鑰：${renamed.error}　什麼都沒有變動，${(await oldKeyNow()).text}` },
        { status: 503 }
      );
    }
  }

  // 3. 發新的，並確認限制真的套上。
  const issued = await issueKey({
    name: app.name,
    metadata: { app: app.name, rotatedFrom: oldVkey ?? null },
    limits,
    spendUsd: spentUsd,
  });
  if (!issued.ok) {
    const todo = issued.nameTaken
      ? `請等兩分鐘，重新整理這一頁再按一次；還是一樣的話，請照${GATEWAY_ADMIN_HELP}做，確認那把金鑰沒有人在用之後刪掉它。`
      : "";
    return fail(issued.reason + todo, issued.leftover);
  }

  // 4. 記進資料庫：新金鑰生效，舊金鑰進 retired 名單（歸戶要用）。
  const saved = await retireAppVkey(appId, app.name, oldVkey, issued.token, issued.issuedAt, copied);
  if (saved.notSaved) {
    const reason = { busy: keyBusyText, expired: keyExpiredText, changed: settingsChangedText }[saved.notSaved];
    return fail(reason, await issued.discard(), 409);
  }
  let updated = saved.app;
  if (saved.failed) {
    // 連線中斷時可能其實寫進去了，那就要繼續走完，不能把正在用的新金鑰刪掉。
    const now = await appAfterFailedWrite(appId, app.name);
    if (now.failed) return fail("資料庫沒有回應，不確定新金鑰有沒有存進去", "unknown");
    if (now.app?.vkey_id === issued.token) updated = now.app;
  }
  if (!updated) {
    return saved.failed
      ? fail("新金鑰存不進資料庫", await issued.discard())
      : fail("這個軟體在這段時間被另一次操作改過了", await issued.discard(), 409);
  }

  // 撤舊的之前，先確認新金鑰真的能用。還沒撤舊的，所以改回去就好；剛好被封存的話不必改回去。
  const there = await keyStillThere(issued.token);
  if (there !== true) {
    if ((await findAppById(appId)).app?.status === "archived") {
      return fail("這次沒有啟用它", there === false ? "clean" : await issued.discard(), 409);
    }
    if (!(await undoRetireAppVkey(appId, app.name, oldVkey, issued.token))) {
      return NextResponse.json(
        {
          error:
            "沒有換成新金鑰：無法確認新金鑰能不能用，系統的紀錄也沒有改回來。" +
            (old ? "這次沒有撤掉舊金鑰，已經在用的地方不受影響。" : "") +
            `請過一分鐘重新整理這一頁，再按一次重新簽發；還是不行的話，請照${GATEWAY_ADMIN_HELP}做。`,
        },
        { status: 503 }
      );
    }
    return there === false
      ? fail("新金鑰在存好之前被另一次操作清掉了", "clean", 409)
      : fail("無法確認新金鑰還在閘道上", await issued.discard());
  }

  await markAclSynced(appId, base.usedFallback ? `已推送，但用的是退路清單：${base.reason}` : undefined);

  // 4.5 上限已經在新金鑰上，計數也帶了簽發前讀到的本月花費。
  //     這裡再用閘道自己的歸零時間精算一次，把簽發期間舊金鑰花掉的也算進去。
  let seedWarning: string | null = null;
  if (limitUsd != null) {
    try {
      await seedPeriodSpend(issued.token, oldKeys);
    } catch (err) {
      console.warn("[rotate-key] 本期花費沒有精算:", err instanceof Error ? err.message : err);
      seedWarning =
        `每月硬上限已套到新金鑰，本月已經花掉的金額先用簽發前讀到的 US$${formatUsd(spentUsd)}，` +
        "會有一點誤差。想要準確，請到本頁再按一次儲存上限";
    }
  }

  // 5. 最後才撤舊的。撤不掉只是留下一把孤兒金鑰，不影響新金鑰可用。
  let revokeWarning: string | null = null;
  if (oldVkey && old) {
    try {
      await deleteVirtualKey([oldVkey]);
    } catch (err) {
      // 逾時也可能其實已經撤掉了，以閘道上的實況為準。
      const left = await findGatewayKeys({ token: oldVkey });
      if (left.failed || left.keys.length > 0) {
        revokeWarning = err instanceof Error ? err.message : String(err);
      }
    }
  }

  // 交出去之前再看一次：這段時間裡又被換掉或封存的話，手上這把已經不能用，不能說成功。
  const [latest, still] = await Promise.all([findAppById(appId), findGatewayKeys({ token: issued.token })]);
  if (latest.app?.status === "archived") {
    return NextResponse.json(
      { error: "新金鑰剛換好，這個軟體就被另一次操作封存了，金鑰已經全部停用，這一把也不能用。" },
      { status: 409 }
    );
  }
  if ((!latest.failed && latest.app?.vkey_id !== issued.token) || (!still.failed && still.keys.length === 0)) {
    return NextResponse.json(
      {
        error:
          "新金鑰剛換好，又被另一次操作換掉或停用了，所以這一把不能用。請用那一次拿到的新金鑰；" +
          "沒有拿到的話，請重新整理這一頁，再按一次重新簽發。",
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    app: updated,
    key: issued.key,
    warning:
      [
        oldMissing ? "舊金鑰的可用模型查不到，新金鑰用的是預設清單，請重新設定可用模型" : null,
        seedWarning,
        revokeWarning
          ? `舊金鑰撤銷失敗：${revokeWarning}（舊金鑰仍然有效，在閘道上的名稱是 ${retiredAlias}，需人工撤銷）`
          : null,
      ]
        .filter(Boolean)
        .join("；") || null,
  });
}
