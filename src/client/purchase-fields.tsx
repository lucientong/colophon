import { useEffect, useState } from "react";
import type { Book } from "../shared/books.ts";
import {
  type Currency,
  currencies,
  formatAmount,
  minorUnits,
  type Purchase,
  validPurchase,
} from "../shared/purchase.ts";
import type { Session } from "./books.ts";
import "./purchase-fields.css";

export function purchaseInput(fields: FormData): Purchase | undefined {
  if (!fields.has("purchase_changed")) return;
  const value = (key: string) => String(fields.get(`purchase_${key}`) ?? "").trim();
  const currency = value("currency") as Currency;
  if (!Object.hasOwn(currencies, currency)) throw new Error("请核对购入币种。");
  const purchase: Purchase = { currency };
  for (const key of ["price_minor", "shipping_minor"] as const) {
    const text = value(key);
    if (!text) continue;
    const units = minorUnits(text, currency);
    if (units === undefined)
      throw new Error(
        currencies[currency]
          ? "请核对购入价和运费，填写非负金额，最多两位小数。"
          : "当前币种的购入价和运费请用非负整数。",
      );
    purchase[key] = units;
  }
  for (const key of ["date", "channel", "place"] as const)
    if (value(key)) purchase[key] = value(key);
  if (!validPurchase(purchase)) throw new Error("请核对购买记录。");
  return purchase;
}

export function PurchaseFields({
  book,
  session,
  onExpire,
  disabled,
}: {
  book?: Book;
  session: Session;
  onExpire: () => void;
  disabled: boolean;
}) {
  const [data, setData] = useState<Purchase | undefined>(book ? undefined : { currency: "CNY" });
  const [message, setMessage] = useState("");
  const [requested, setRequested] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [currency, setCurrency] = useState<Currency>("CNY");
  useEffect(() => {
    if (!book || !requested) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, session.signal, AbortSignal.timeout(12000)]);
    void (async () => {
      try {
        const response = await fetch(`/api/admin/items/${encodeURIComponent(book.id)}/purchase`, {
          signal,
          cache: "no-store",
          redirect: "error",
        });
        if (response.status === 401 || response.status === 403) return onExpire();
        if (!response.ok) throw new Error();
        const { revision, purchase } = await response.json();
        signal.throwIfAborted();
        if (book.revision !== revision || !validPurchase(purchase)) throw new Error();
        setCurrency(purchase.currency);
        setData(purchase);
      } catch {
        if (!controller.signal.aborted && !session.signal.aborted)
          setMessage("读取失败或记录有更新。请关闭后刷新收藏再试。原购买记录会保留。");
      }
    })();
    return () => controller.abort();
  }, [book, requested, session.signal, onExpire]);
  const readOnly = book?.visibility === "public";
  return (
    <details
      className="purchase-fields"
      onToggle={(e) => {
        if (e.currentTarget.open) setRequested(true);
      }}
    >
      <summary>购买记录 · 仅自己可见</summary>
      {!data ? (
        <p role="status">{message || "正在读取…"}</p>
      ) : (
        <fieldset disabled={disabled || readOnly} onChange={() => setDirty(true)}>
          {dirty && <input type="hidden" name="purchase_changed" value="1" />}
          <div className="book-pair">
            <label>
              购入日期
              <input name="purchase_date" type="date" defaultValue={data.date} />
            </label>
            <label>
              购入币种
              <select
                aria-label="购入币种"
                name="purchase_currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as Currency)}
              >
                {Object.keys(currencies).map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="book-pair">
            <label>
              购入价
              <input
                name="purchase_price_minor"
                inputMode={currencies[currency] ? "decimal" : "numeric"}
                maxLength={18}
                placeholder="不含运费"
                defaultValue={formatAmount(data.price_minor, data.currency)}
              />
            </label>
            <label>
              运费
              <input
                name="purchase_shipping_minor"
                inputMode={currencies[currency] ? "decimal" : "numeric"}
                maxLength={18}
                defaultValue={formatAmount(data.shipping_minor, data.currency)}
              />
            </label>
          </div>
          <label>
            购入渠道
            <input
              name="purchase_channel"
              maxLength={160}
              defaultValue={data.channel}
              placeholder="店铺或平台"
            />
          </label>
          <label>
            购入地点
            <input name="purchase_place" maxLength={160} defaultValue={data.place} />
          </label>
          <small>
            {readOnly
              ? "转为私密后可修改。"
              : "各项均为选填，切换币种不换算金额。转售时可在收藏状态下记录回收金额（元）。"}
          </small>
        </fieldset>
      )}
    </details>
  );
}
