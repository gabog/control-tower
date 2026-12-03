import test from "node:test";
import assert from "node:assert/strict";
import { anchorShift, readingOrder } from "./scroll-anchor.js";

// Three columns side by side, cards 100 px tall: a, b, c in Working; d, e, f in Finished below z, which is out of view; g in Waiting on others.
const card = (id, list, col, row, prev, next) => ({ id, list, prev, next, left: col * 300, right: col * 300 + 280, top: row * 100, bottom: row * 100 + 90 });
const board = [card("a","working",0,1,undefined,"b"), card("b","working",0,2,"a","c"), card("c","working",0,3,"b",undefined),
  card("d","done",1,1,"z","e"), card("e","done",1,2,"d","f"), card("f","done",1,3,"e",undefined), card("g","waiting",2,2,undefined,undefined)];
const ids = order => order.map(c => c.id);
const middle = { x: 450, y: 210 };

test("the card being read is the focused card, then the card under the pointer, then the middle of the window", () => {
  assert.equal(readingOrder(board, { ...middle, focus: "g", pointer: "a" })[0].id, "g");
  assert.equal(readingOrder(board, { ...middle, focus: "gone", pointer: "a" })[0].id, "a");
  assert.equal(readingOrder(board, middle)[0].id, "e");
  assert.equal(readingOrder(board, { x: 2000, y: 310 })[0].id, "c", "a point between columns falls back to the nearest card");
  assert.deepEqual(readingOrder([], middle), []);
});
test("after the card being read come the card above it, the card below it, its column, then the other columns", () => {
  assert.deepEqual(ids(readingOrder(board, middle)), ["e","d","f","b","g","c","a"]);
  assert.deepEqual(ids(readingOrder(board, { ...middle, focus: "d" })), ["d","e","f","b","g","c","a"]);
});
test("the page scrolls by however far the card being read moved when it stayed in its place", () => {
  const order = readingOrder(board, middle);
  // A card added above e in its own column pushes it down 100 px; the left column does not change.
  const after = id => ({ e: { list: "done", prev: "new", next: "f", top: 300 }, d: { list: "done", prev: "e", next: "f", top: 100 } })[id];
  assert.equal(anchorShift(order, after), 100);
  assert.equal(anchorShift(order, id => id === "e" ? { list: "done", prev: "d", next: "x", top: 180 } : null), -20, "one kept neighbour is enough");
});
test("a card that moved itself is not followed; the card above where it was is kept instead", () => {
  const order = readingOrder(board, middle);
  const moved = { e: { list: "done", prev: undefined, next: "z", top: -100 }, d: { list: "done", prev: "z", next: "f", top: 200 }, f: { list: "done", prev: "d", next: undefined, top: 300 } };
  assert.equal(anchorShift(order, id => moved[id]), 100);
  const top = readingOrder(board, { ...middle, focus: "a" }), first = { a: { list: "done", prev: undefined, next: "z", top: -200 }, b: { list: "working", prev: undefined, next: "c", top: 100 } };
  assert.equal(anchorShift(top, id => first[id]), -100,
    "a card that changed group is not followed even when its neighbours match");
  assert.equal(anchorShift(order, () => undefined), null, "nothing left to keep");
});
