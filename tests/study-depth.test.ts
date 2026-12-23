import assert from "node:assert/strict";
import { test } from "node:test";
import { studyDepth } from "../src/client/study-depth.ts";

test("desk depth coalesces mouse movement and stops when hidden, offscreen or detached", (t) => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  const fine = Object.assign(new EventTarget(), { matches: true });
  const frames = new Map<number, () => void>();
  let id = 0;
  let intersect: ((visible: boolean) => void) | undefined;
  let disconnected = false;
  const browser = {
    document: page,
    matchMedia: () => fine,
    requestAnimationFrame: (draw: () => void) => {
      frames.set(++id, draw);
      return id;
    },
    cancelAnimationFrame: (frame: number) => frames.delete(frame),
    IntersectionObserver: class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (isIntersecting) => callback([{ isIntersecting }]);
      }
      observe() {}
      takeRecords() {
        return [];
      }
      disconnect() {
        disconnected = true;
      }
    },
  };
  for (const [key, value] of Object.entries(browser)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  function layer() {
    return {
      style: {
        translate: "",
        removeProperty() {
          this.translate = "";
        },
      },
    };
  }
  const wall = layer();
  const desk = layer();
  const scene = Object.assign(new EventTarget(), {
    querySelector: (name: string) => (name === ".study-backdrop" ? wall : desk),
    getBoundingClientRect: () => ({ left: 100, top: 0, width: 800, height: 400 }),
    toggleAttribute() {},
  });
  const move = (pointerType = "mouse", clientX = 900) =>
    scene.dispatchEvent(
      Object.assign(new Event("pointermove"), { pointerType, clientX, clientY: 0 }),
    );
  const detach = studyDepth(scene as unknown as HTMLDivElement);
  assert.ok(detach);
  move();
  intersect?.(true);
  move("touch");
  assert.equal(frames.size, 0);
  move("mouse", 100);
  move();
  assert.equal(frames.size, 1);
  frames.get(id)?.();
  frames.clear();
  assert.equal(wall.style.translate, "4px -2px");
  assert.equal(desk.style.translate, "-2px 1px");
  scene.dispatchEvent(new Event("pointerleave"));
  assert.equal(wall.style.translate, "");
  assert.equal(desk.style.translate, "");

  move();
  page.hidden = true;
  page.dispatchEvent(new Event("visibilitychange"));
  move();
  assert.equal(frames.size, 0);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  move();
  assert.equal(frames.size, 1);
  intersect?.(false);
  move();
  assert.equal(frames.size, 0);
  intersect?.(true);
  fine.matches = false;
  fine.dispatchEvent(new Event("change"));
  move();
  assert.equal(frames.size, 0);
  fine.matches = true;
  fine.dispatchEvent(new Event("change"));
  move();
  assert.equal(frames.size, 1);
  detach();
  move();
  assert.ok(disconnected);
  assert.equal(frames.size, 0);
});
