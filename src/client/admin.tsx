import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { ScanBatch } from "../shared/scan-batches.ts";
import type { Session } from "./books.ts";
import type { ScanLock, ScanMode } from "./scan-policy.ts";
import study from "./study.svg";

const Bookshelf = lazy(() => import("./bookshelf.tsx"));
type Status = "checking" | "expired" | "unavailable" | "leaving" | Session;

// Same-tab memory only. Discard on navigation, logout, expiry or changed identity.
// The catalogue and dialogs still unmount while hidden and the camera stops.
export type ScanResume = {
  proof: string;
  batch: ScanBatch;
  mode: ScanMode;
  lock: ScanLock;
  sync: boolean;
  version?: string;
  open: boolean;
  until: number;
};

function useSession() {
  const resume = useRef<ScanResume | undefined>(undefined);
  const [status, setStatus] = useState<Status>("checking");

  useEffect(() => {
    let pending: AbortController | undefined;
    let expiration: number | undefined;
    let forget: number | undefined;
    function clear() {
      resume.current = undefined;
      pause();
    }
    function pause() {
      pending?.abort();
      window.clearTimeout(expiration);
      setStatus("checking");
    }

    async function check() {
      pause();
      window.clearTimeout(forget);
      if (document.hidden) {
        forget = window.setTimeout(() => {
          resume.current = undefined;
        }, 300_000);
        return;
      }
      const controller = new AbortController();
      pending = controller;
      try {
        const response = await fetch("/api/admin/session", {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setStatus("expired");
          return;
        }
        if (!response.ok) throw new Error();
        const { expiresAt, csrfToken, googleBooks, gemini, discogs } = await response.json();
        if (controller.signal.aborted) return;
        if (!Number.isSafeInteger(expiresAt) || typeof csrfToken !== "string" || !csrfToken)
          throw new Error();
        const remaining = expiresAt * 1000 - Date.now();
        if (remaining <= 0) {
          setStatus("expired");
          return;
        }
        const saved = resume.current;
        if (saved && (saved.proof !== csrfToken || saved.until <= Date.now()))
          resume.current = undefined;
        expiration = window.setTimeout(
          () => setStatus("expired"),
          Math.min(remaining, 2 ** 31 - 1),
        );
        setStatus({
          csrfToken,
          gemini: gemini === true,
          discogs: discogs === true,
          googleBooks: googleBooks === true,
          signal: controller.signal,
        });
      } catch {
        if (!controller.signal.aborted) setStatus("unavailable");
      }
    }

    function restored(event: PageTransitionEvent) {
      if (event.persisted) void check();
    }

    void check();
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restored);
    document.addEventListener("visibilitychange", check);
    return () => {
      pending?.abort();
      window.clearTimeout(expiration);
      window.clearTimeout(forget);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  useEffect(() => {
    if (typeof status === "string" && status !== "checking") resume.current = undefined;
  }, [status]);
  return [status, setStatus, resume] as const;
}

export function Admin() {
  const [status, setStatus, resume] = useSession();

  const onExpire = useCallback(() => setStatus("expired"), [setStatus]);

  function signOut() {
    if (!window.confirm("退出会一并结束同一 Cloudflare Access 团队下其他应用的会话。确认退出？"))
      return;
    setStatus("leaving");
    window.location.replace("/cdn-cgi/access/logout");
  }

  if (typeof status === "object") {
    return (
      <Suspense fallback={<p>正在打开书房…</p>}>
        <Bookshelf resume={resume} session={status} onExpire={onExpire} signOut={signOut} />
      </Suspense>
    );
  }

  return (
    <section className="admin" aria-live="polite">
      <img className="study" src={study} alt="" width={560} height={308} />
      <h1>书房管理</h1>
      {status === "checking" && <p>正在验证身份…</p>}
      {status === "leaving" && <p>正在退出…</p>}
      {status === "expired" && (
        <p>
          登录已失效，请<a href="/admin">重新登录</a>。
        </p>
      )}
      {status === "unavailable" && (
        <p>
          暂时无法验证身份，请检查网络后<a href="/admin">重试</a>。
        </p>
      )}
    </section>
  );
}
