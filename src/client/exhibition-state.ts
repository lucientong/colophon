// Only the full public collection determines the room, even after filtering.
export function exhibitionState(
  total: number,
  visible: readonly { id: string }[],
  active?: string,
) {
  return {
    scene: total === 0 ? "empty" : total <= 5 ? "desk" : "wall",
    current: Math.max(
      0,
      visible.findIndex((book) => book.id === active),
    ),
  };
}

export function adjacentBook<T>(books: readonly T[], current: number, step: number) {
  return books[(current + books.length + step) % books.length];
}

export function swipeStep(dx: number, dy: number) {
  if (Math.abs(dx) <= Math.max(32, Math.abs(dy) * 1.3)) return 0;
  return dx < 0 ? 1 : -1;
}
