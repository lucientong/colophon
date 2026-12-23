export function studyDepth(scene: HTMLDivElement | null) {
  if (!scene || typeof IntersectionObserver === "undefined") return;
  const wall = scene.querySelector<HTMLElement>(".study-backdrop");
  const desk = scene.querySelector<HTMLElement>(".study-walnut");
  if (!wall || !desk) return;

  const fine = matchMedia(
    "(min-width: 768px) and (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
  );
  let visible = false;
  let frame: number | undefined;
  let x = 0;
  let y = 0;

  const draw = () => {
    frame = undefined;
    const { left, top, width, height } = scene.getBoundingClientRect();
    if (!width || !height) return;
    // Keep the book and lamp in focus, with the wall behind and desk edge in front.
    const dx = Math.max(-1, Math.min(1, (2 * (x - left)) / width - 1));
    const dy = Math.max(-1, Math.min(1, (2 * (y - top)) / height - 1));
    wall.style.translate = `${4 * dx}px ${2 * dy}px`;
    desk.style.translate = `${-2 * dx}px ${-dy}px`;
  };

  function move(event: PointerEvent) {
    if (event.pointerType !== "mouse" || event.buttons) return;
    x = event.clientX;
    y = event.clientY;
    if (frame === undefined) frame = requestAnimationFrame(draw);
  }

  const reset = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    wall.style.removeProperty("translate");
    desk.style.removeProperty("translate");
  };

  const sync = () => {
    const awake = visible && !document.hidden;
    scene.toggleAttribute("data-awake", awake);
    const tracking = awake && fine.matches;
    scene.toggleAttribute("data-depth", tracking);
    if (tracking) {
      scene.addEventListener("pointermove", move, { passive: true });
      scene.addEventListener("pointerleave", reset);
      scene.addEventListener("pointercancel", reset);
    } else {
      scene.removeEventListener("pointermove", move);
      scene.removeEventListener("pointerleave", reset);
      scene.removeEventListener("pointercancel", reset);
      reset();
    }
  };

  const observer = new IntersectionObserver((entries) => {
    visible = entries.at(-1)?.isIntersecting ?? false;
    sync();
  });
  observer.observe(scene);
  fine.addEventListener("change", sync);
  document.addEventListener("visibilitychange", sync);
  return () => {
    observer.takeRecords();
    observer.disconnect();
    fine.removeEventListener("change", sync);
    document.removeEventListener("visibilitychange", sync);
    visible = false;
    sync();
  };
}
