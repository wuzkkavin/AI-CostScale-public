"use client";

import { useId, useState } from "react";
import { Button } from "./Button";

/** 一行可以複製的指令。瀏覽器在非 https 的網址會拒絕複製，失敗時要說，不能毫無反應。 */
export function Command({ label, command }: { label?: string | null; command: string }) {
  const codeId = useId();
  const [state, setState] = useState<"idle" | "ok" | "fail">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setState("ok");
      setTimeout(() => setState("idle"), 2500);
    } catch {
      setState("fail");
    }
  }

  return (
    <div className="ui-command">
      {label ? <div className="ui-command-label">{label}</div> : null}
      <div className="ui-command-line">
        <code id={codeId}>{command}</code>
        <Button size="sm" aria-describedby={codeId} onClick={copy}>
          {state === "ok" ? "已複製" : "複製"}
        </Button>
      </div>
      <div role="status" className="ui-command-fail">
        {state === "fail" ? "瀏覽器不讓網頁複製。請選取上面那一行，按 Ctrl+C。" : ""}
      </div>
    </div>
  );
}
