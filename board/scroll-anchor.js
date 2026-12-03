// Keeps the card being read at the same place in the window while the board redraws (0.1.6 item 4).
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

/** How far the page must scroll so the first card that did not move itself is back where it was, or null when none is left. */
export function anchorShift(order, after) {
  for (const card of order) {
    const now = after(card.id);
    // A card that left its group, or lost both neighbours, moved itself; following it is the jump this avoids.
    if (now && now.list === card.list && (now.prev === card.prev || now.next === card.next)) return now.top - card.top;
  }
  return null;
}
