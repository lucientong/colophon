import { useEffect, useRef, useState } from "react";
import type { LookupResult } from "../shared/lookup.ts";
import { barcode } from "./barcodes.ts";
import type { Session } from "./books.ts";

export function Lookup({
  isbn,
  session,
  onExpire,
  changed,
  disabled,
}: {
  isbn: string;
  session: Session;
  onExpire: () => void;
  changed: () => void;
  disabled: boolean;
}) {
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  async function lookup(form: HTMLFormElement | null) {
    if (!form || loading || disabled) return;
    function matches() {
      const field = form?.elements.namedItem("identifier_value");
      return field instanceof HTMLInputElement && barcode(field.value)?.key === isbn;
    }
    if (!matches()) return setMessage("条码已更改，请手动核对书目。");
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/scan/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": session.csrfToken },
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.any([session.signal, controller.signal, AbortSignal.timeout(10000)]),
        body: JSON.stringify({ isbn }),
      });
      if (response.status === 401 || response.status === 403) return onExpire();
      if (!response.ok) throw new Error();
      const result: LookupResult = await response.json();
      if (controller.signal.aborted || session.signal.aborted) return;
      if (!result.candidate) return setMessage("未查到书目，请手动填写。");
      if (!matches()) return setMessage("条码已更改，未填入书目。");
      let count = 0;
      for (const name of ["title", "creator", "publisher_or_label", "release_year"] as const) {
        const field = form.elements.namedItem(name);
        const value = result.candidate[name];
        if (
          field instanceof HTMLInputElement &&
          !field.value.trim() &&
          value != null &&
          !field.matches(":disabled")
        ) {
          field.value = String(value);
          count++;
        }
      }
      if (count) changed();
      setMessage(`来源 · ${result.source}，已填入 ${count} 项，请核对后保存。`);
    } catch {
      setMessage("暂时无法查询，请手动填写。");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="scan-lookup">
      <p>查询会将 ISBN {isbn} 发送给 Open Library，仅填入空白项。</p>
      <button
        type="button"
        disabled={loading || disabled}
        onClick={(e) => void lookup(e.currentTarget.form)}
      >
        {loading ? "查询中…" : "查询书目"}
      </button>
      <p role="status">{message}</p>
    </div>
  );
}
