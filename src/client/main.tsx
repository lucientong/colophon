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
import study from "./study.svg";
import "./style.css";

function Header() {
  const about = useRef<HTMLDialogElement>(null);
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const theme = dark ? "切换到浅色" : "切换到深色";
  return (
    <header>
      <Link className="brand" to="/">
        <img src="/seal.svg" alt="" width="36" height="36" />
        藏印 <span lang="en">Colophon</span>
      </Link>
      <button type="button" onClick={() => about.current?.showModal()} aria-haspopup="dialog">
        关于书房
      </button>
      <button
        className="theme"
        type="button"
        aria-label={theme}
        title={theme}
        onClick={() => {
          document.documentElement.style.colorScheme = dark ? "light" : "dark";
          setDark(!dark);
        }}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          {dark ? (
            <>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            </>
          ) : (
            <path d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z" />
          )}
        </svg>
      </button>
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
          「藏印」是一间个人云书房，收藏纸书、黑胶唱片、实体游戏和玩具，也留存扉页上的亲笔题签。
        </p>
        <p>这里仅展示馆主选择公开的藏品与照片。</p>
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
  component: () => (
    <section>
      <img className="study" src={study} alt="" width={560} height={308} />
      <h1>暂无公开馆藏</h1>
      <p>馆主还未展出藏品，欢迎改日再来。</p>
    </section>
  ),
});

const admin = createRoute({ getParentRoute: () => rootRoute, path: "/admin", component: Admin });
const router = createRouter({ routeTree: rootRoute.addChildren([home, admin]) });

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
