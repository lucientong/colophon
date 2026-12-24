import {
  type Book,
  type BookStatus,
  bookStatuses,
  isFormer,
  type Lifecycle,
  lifecycleLimits,
} from "../shared/books.ts";
import { statusNames } from "./books.ts";

export function statusSummary({ status, lifecycle }: Book) {
  if (!lifecycle) return "";
  const { borrower, lent_date, recipient, disposed_date, amount_minor } = lifecycle;
  if (status === "lent")
    return [borrower && `借给${borrower}`, lent_date].filter(Boolean).join(" · ");
  if (status === "gifted")
    return [recipient && `赠给${recipient}`, disposed_date].filter(Boolean).join(" · ");
  if (status === "sold")
    return [amount_minor != null && `回收 ¥${(amount_minor / 100).toFixed(2)}`, disposed_date]
      .filter(Boolean)
      .join(" · ");
  return "";
}

export function readLifecycle(status: BookStatus, fields: FormData): Lifecycle {
  const data: Lifecycle = {};
  const read = (name: string) => String(fields.get(name) ?? "").trim();
  if (status === "lent") {
    if (read("borrower")) data.borrower = read("borrower");
    if (read("lent_date")) data.lent_date = read("lent_date");
  }
  if (isFormer(status) && read("disposed_date")) data.disposed_date = read("disposed_date");
  if (status === "sold" && read("amount")) {
    const [whole, fraction = ""] = read("amount").split(".");
    data.amount_minor = Number(whole + fraction.padEnd(2, "0"));
  }
  if (status === "gifted") {
    if (read("recipient")) data.recipient = read("recipient");
    if (read("memo")) data.memo = read("memo");
  }
  return data;
}

export function StatusSelect({
  status,
  current,
  setStatus,
}: {
  status: BookStatus;
  current?: Book;
  setStatus: (value: BookStatus) => void;
}) {
  return (
    <label>
      收藏状态
      <select
        aria-label="收藏状态"
        name="status"
        value={status}
        onChange={(event) => setStatus(event.target.value as BookStatus)}
      >
        {bookStatuses.map((value) => (
          <option
            key={value}
            value={value}
            disabled={
              current?.visibility === "public" &&
              (value === "preorder" || value === "wishlist") &&
              current.status !== value
            }
          >
            {statusNames[value]}
          </option>
        ))}
      </select>
    </label>
  );
}

export function LifecycleFields({ status, current }: { status: BookStatus; current?: Book }) {
  const data = current?.status === status ? current.lifecycle : undefined;
  if (status === "lent")
    return (
      <div className="lifecycle-fields">
        <div className="book-pair">
          <label>
            借阅人
            <input
              name="borrower"
              maxLength={lifecycleLimits.borrower}
              defaultValue={data?.borrower}
            />
          </label>
          <label>
            借出日期
            <input name="lent_date" type="date" defaultValue={data?.lent_date} />
          </label>
        </div>
        <small>借阅信息仅自己可见。归还后将清除借阅信息并保留原格位。</small>
      </div>
    );
  if (!isFormer(status)) return null;
  return (
    <div className="lifecycle-fields">
      <div className="book-pair">
        {status === "sold" ? (
          <label>
            回收金额（元）
            <input
              name="amount"
              inputMode="decimal"
              maxLength={16}
              pattern="[0-9]{1,13}([.][0-9]{1,2})?"
              title="请填写非负金额，最多两位小数"
              defaultValue={data?.amount_minor == null ? "" : (data.amount_minor / 100).toFixed(2)}
            />
          </label>
        ) : (
          <label>
            赠予对象
            <input
              name="recipient"
              maxLength={lifecycleLimits.recipient}
              defaultValue={data?.recipient}
            />
          </label>
        )}
        <label>
          {status === "sold" ? "转售日期" : "赠出日期"}
          <input name="disposed_date" type="date" defaultValue={data?.disposed_date} />
        </label>
      </div>
      {status === "gifted" && (
        <label>
          纪念备注
          <textarea
            aria-label="纪念备注"
            name="memo"
            rows={2}
            maxLength={lifecycleLimits.memo}
            defaultValue={data?.memo}
          />
        </label>
      )}
      <small>
        {current && isFormer(current.status)
          ? "这份记录仅自己可见。若已重新购入，请点「再收一件」。"
          : "保存后归入「曾拥有」，撤回公开内容并解绑格位。照片和档案仍会保留。"}
      </small>
    </div>
  );
}
