// Keeps the reading position while the board redraws. See docs/ux/motion.md.
// Cards are plain records so this runs without a page: {id, list, prev, next, left, right, top, bottom}.

/** Orders the visible cards by how likely each is the one being read; the first one that stays put is kept still. */
export function readingOrder(cards, { focus, pointer, x, y }) {
  const near = (a, b) => Math.abs(a.top - y) - Math.abs(b.top - y);
  const reader = cards.find(c => c.id === focus) || cards.find(c => c.id === pointer)
    || cards.filter(c => c.left <= x && c.right >= x).sort(near)[0] || [...cards].sort(near)[0];
  if (!reader) return [];
  const gap = c => Math.abs(c.top - reader.top);
  const column = cards.filter(c => c !== reader && c.list === reader.list).sort((a, b) => gap(a) - gap(b));
  // When the card being read moves itself, keep the card just above where it was, then the one below it.
  const order = [reader, ...["prev", "next"].map(k => column.find(c => c.id === reader[k])).filter(Boolean)];
  return [...order, ...column.filter(c => !order.includes(c)), ...cards.filter(c => c.list !== reader.list).sort(near)];
}

/** Returns the heading's position in the board when it can keep the reading position, or null. */
export function headingOffset({ heading, viewport, scrollTop, focused, pinned }) {
  // Keyboard focus wins, and pin order is deliberate.
  return !focused && !pinned && heading?.height && heading.bottom > viewport.top && heading.top < viewport.bottom
    ? heading.top + scrollTop : null;
}

/** Returns the scroll correction for the reading card, or null to keep the previous scroll offset. */
export function anchorShift(order, after, headings = null) {
  if (headings) {
    const { before, after: next } = headings;
    if (before.cards.length === next.cards.length && Math.abs(next.offset - before.offset) <= 0.5) {
      const nextCards = new Set(next.cards);
      // When the same cards only change order, keep the heading instead of following a card down its list.
      if (before.cards.every(card => nextCards.has(card)) && before.cards.some((card, i) => card !== next.cards[i])) return null;
    }
  }
  for (const card of order) {
    const now = after(card.id);
    // A card that left its group, or lost both neighbours, moved itself; following it is the jump this avoids.
    if (now && now.list === card.list && (now.prev === card.prev || now.next === card.next)) return now.top - card.top;
  }
  return null;
}
