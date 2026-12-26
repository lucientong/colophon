import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Admin } from "./admin.tsx";
import { parseTheme, readTheme, remember } from "./preferences.ts";
import { PublicLibrary } from "./public-library.tsx";
import "./style.css";

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener(
    "load",
    () => {
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {
        // Installation is optional. The ordinary online app remains available.
      });
    },
    { once: true },
  );
}

const initialTheme = readTheme();
document.documentElement.dataset.theme = initialTheme;

const themeLabels = { auto: "自动", light: "日间", dark: "夜间" };

function Header() {
  const about = useRef<HTMLDialogElement>(null);
  const [theme, setTheme] = useState(initialTheme);
  return (
    <header>
      <Link className="brand" to="/">
        <img src="/seal.svg" alt="" width="36" height="36" />
        藏印 <span lang="en">Colophon</span>
      </Link>
      {window.matchMedia("(display-mode: standalone)").matches && location.pathname === "/" && (
        <a href="/admin/scan" className="home-scan">
          扫码
        </a>
      )}
      <button type="button" onClick={() => about.current?.showModal()} aria-haspopup="dialog">
        关于书房
      </button>
      <label className="theme">
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          {theme === "dark" ? (
            <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" />
          ) : theme === "light" ? (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            </>
          ) : (
            <>
              <circle cx="12" cy="12" r="9" />
              <path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor" />
            </>
          )}
        </svg>
        <span aria-hidden="true">{themeLabels[theme]}</span>
        <select
          aria-label="主题"
          value={theme}
          onChange={(event) => {
            const next = parseTheme(event.target.value);
            document.documentElement.dataset.theme = next;
            remember("colophon.theme", next);
            setTheme(next);
          }}
        >
          {Object.entries(themeLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <dialog aria-labelledby="about-title" ref={about}>
        <form method="dialog">
          <button type="submit" aria-label="关闭">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              <path d="m5 5 14 14M19 5 5 19" />
            </svg>
          </button>
        </form>
        <h2 id="about-title">关于藏印</h2>
        <p>
          「藏印」是一间个人云书房，收藏纸书、黑胶、CD、实体游戏、模型、积木和玩具，也留存扉页上的亲笔题签。
        </p>
        <p>这里展示的是我愿意分享的收藏和照片。</p>
      </dialog>
    </header>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <>
      <Header />
      <main>
        <Outlet />
      </main>
      <footer lang="en">Colophon</footer>
    </>
  ),
  notFoundComponent: () => (
    <section>
      <h1>未找到这一页</h1>
      <Link to="/">返回书房</Link>
    </section>
  ),
});

const home = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: PublicLibrary,
});

const admin = createRoute({ getParentRoute: () => rootRoute, path: "/admin", component: Admin });
const scan = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/scan",
  component: Admin,
});
const router = createRouter({ routeTree: rootRoute.addChildren([home, admin, scan]) });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const container = document.getElementById("root");
if (container)
  createRoot(container).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
