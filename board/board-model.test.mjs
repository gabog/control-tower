import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {activityBlocks, cardPlace, filterOrder, laneOf, matchesFilters, readyPlacement, towerLabel} from "./board-model.js";

test("expanded activity preserves paragraphs, numbered and bulleted lists, emphasis and literal code", () => {
  assert.deepEqual(activityBlocks("First **word**\r\nand `x`.\n\n3. one\n4. two\n\n- three\n\n```js\n**literal** <x>\n```"),[
    {tag:"p",parts:["First ",{tag:"strong",text:"word"},"\n","and ",{tag:"code",text:"x"},"."]},
    {tag:"ol",rows:[["one"],["two"]],start:3},{tag:"ul",rows:[["three"]],start:null},{tag:"pre",text:"**literal** <x>"}]);
  assert.deepEqual(activityBlocks("[**do not style**](https://example.invalid) then **yes**"),[
    {tag:"p",parts:["[**do not style**](https://example.invalid)"," then ",{tag:"strong",text:"yes"}]}]);
  for (const raw of ["# Heading","bad `","**open","```js\nno end","<img src=x>","- outer\n  - nested","~~strike~~","___","_italic_","[broken](here","**bold `nested`**"])
    assert.equal(activityBlocks(raw),null,raw);
});

test("natural filter order preserves ties by path, URL, then record identity, missing values last", () => {
  const rows = [
    {name:"Repo 10",id:"a"},{name:"Repo 2",id:"b"},{name:"RÉPO 2",path:"p",id:"c"},
    {name:"repo 2",path:"p",repositoryUrl:"u",id:"e"},{name:"Repo 2",path:"p",repositoryUrl:"u",id:"d"}];
  assert.deepEqual(rows.sort(filterOrder).map(r=>r.id),["d","e","c","b","a"]);
});

test("Project membership narrows chats or locations and pull-request selections", () => {
  const filters = {projects:new Set(["p","other"]),locations:new Set(["repo"]),chats:true,withPr:true};
  const card = {projectIds:["p"],locationId:"repo",pr:{number:1}};
  assert.equal(matchesFilters(card,filters),true);
  assert.equal(matchesFilters({...card,locationId:null,chat:true},filters),true);
  for (const change of [{projectIds:[]},{id:"p",projectIds:[]},{pr:null},{locationId:"elsewhere"}])
    assert.equal(matchesFilters({...card,...change},filters),false);
  const root = {...card,id:"p",projectIds:[],sessionKind:"project"};
  assert.equal(matchesFilters(root,filters),true,"the selected Project matches its own filter");
  for (const change of [{id:"unrelated"},{pr:null},{locationId:"elsewhere"}])
    assert.equal(matchesFilters({...root,...change},filters),false);
  const only = {projects:new Set(["p","other"]),locations:new Set(),chats:false,withPr:false};
  const shown = [{id:"p",sessionKind:"project",projectIds:[]},{id:"other",sessionKind:"project",projectIds:[]},{id:"deep",projectIds:["child","p"]},{id:"o1",projectIds:["other"]}];
  const excluded = [{id:"x",sessionKind:"project",projectIds:[]},{id:"y",projectIds:["x"]},{id:"p",sessionKind:"workspace",projectIds:[]},{id:"orphan"}];
  assert.deepEqual([...shown,...excluded].filter(c=>matchesFilters(c,only)).map(c=>c.id),["p","other","deep","o1"]);
});

test("a confirmed pull request, or one being checked again after it was ready, takes its sessions into Ready to merge, once each, without moving pins", () => {
  const pull = (id,status,sessionIds,extra={}) => ({id,status,sessionIds,title:id,host:"github.com",repo:"o/r",number:id.length,...extra});
  const pulls = [
    pull("checking","unconfirmed",["a"],{previousStatus:"ready",pending:true}),
    pull("stale","unconfirmed",["b"],{previousStatus:"ready",stale:true}),
    pull("failed","unconfirmed",["c"]),
    pull("lapsed","unconfirmed",["f"],{previousStatus:"ready"}),
    pull("second","ready",["d","e","h"],{number:2}),
    pull("first","ready",["d"],{number:1}),
    pull("pinned","ready",["p"]),
    pull("hidden","ready",["h"]),
    pull("working","ready",["w"]),
    pull("alone","ready",[])];
  const cards = new Map(["a","b","c","d","e","f","p","h","w"].map(id=>[id,{id,lane:id === "w" ? "working" : "waiting"}]));
  const {rows, sessions} = readyPlacement(pulls, cards, {pins:new Set(["p"]), hidden:card=>card.id === "h", lane:card=>card.lane});
  assert.deepEqual([...sessions].sort(),["a","b","d","e"]);
  assert.deepEqual(rows.map(p=>[p.id,p.sessionIds]),[
    ["alone",[]],["checking",["a"]],["first",["d"]],["pinned",["p"]],["second",["e","h"]],["stale",["b"]],["working",["w"]],["failed",["c"]],["lapsed",["f"]]]);
});
test("case 2 and case 9: a pinned session's ready pull request gets a row while the card stays pinned, and a shared row moves no session that has its own place", () => {
  const cards = new Map([["p",{id:"p",lane:"waiting"}],["n",{id:"n",lane:"needs"}],["s",{id:"s",lane:"waiting"}],["u",{id:"u",lane:"unknown"}]]);
  const place = (pulls, hidden = () => false) => readyPlacement(pulls, cards, {pins:new Set(["p"]), hidden, lane:card=>card.lane});
  const pinned = {id:"pin",status:"ready",sessionIds:["p"],title:"pin"};
  assert.deepEqual([place([pinned]).rows.map(r=>r.id),[...place([pinned]).sessions]],[["pin"],[]]);
  assert.equal(place([{...pinned,status:"merged"}]).sessions.size,0,"after the merge nothing is placed in Ready; the pull request reader drops the row");
  const shared = {id:"shared",status:"ready",sessionIds:["n","s"],title:"shared"};
  let result = place([shared], card=>card.id === "s");
  assert.deepEqual([result.rows.length,[...result.sessions]],[1,[]],"one row; the session that asks stays in Needs you and the snoozed one stays hidden");
  result = place([shared]);
  assert.deepEqual([result.rows.length,[...result.sessions]],[1,["s"]],"after Restore the row represents the session");
  assert.deepEqual([...place([{id:"u",status:"ready",sessionIds:["u"],title:"u"}]).sessions],["u"],"a session with no confirmed activity, such as a cloud session, is shown once, by its ready row");
  assert.deepEqual([...place([pinned]).pinnedReady],["p"],"the pinned card shows a Ready to merge row inside it");
  assert.deepEqual([...place([{...pinned,pending:true,previousStatus:"ready"}]).pinnedReady],[],"a recheck is never shown as ready");
  assert.deepEqual([...place([pinned],card=>card.id === "p").pinnedReady],[],"a hidden pinned card shows nothing");
});
test("case 2: a pinned card stays in Pinned with a coloured mark when it needs you, fails or stops; hidden cards go to Snoozed or Dismissed", () => {
  const pins = new Set(["p"]), hidden = card => Boolean(card.hidden || card.dismissed), lane = card => card.lane;
  const at = card => cardPlace(card, {pins, hidden, lane});
  for (const status of ["needs","failed","stopped"]) {
    assert.deepEqual(at({id:"p",lane:status}),{group:"pinned",mark:status},status);
    assert.deepEqual(at({id:"x",lane:status}),{group:status,mark:null},`${status} without a pin`);
  }
  assert.deepEqual(at({id:"p",lane:"working"}),{group:"pinned",mark:null});
  assert.deepEqual(at({id:"p",lane:"needs",hidden:true,snoozedUntil:5}),{group:"snoozed",mark:null},"a timed snooze stays snoozed even when a question arrives");
  assert.deepEqual(at({id:"p",lane:"failed",dismissed:true}),{group:"dismissed",mark:null});
  assert.deepEqual(at({id:"x",lane:"quiet",hidden:true}),{group:"dismissed",mark:null},"a hidden card with no deadline is dismissed");
});test("the title-bar icon names the app and the running version, from the board and never hard-coded", () => {
  assert.deepEqual(towerLabel("0.1.6"),{tip:"Control Tower\nVersion 0.1.6",name:"Control Tower, version 0.1.6"});
  assert.deepEqual(towerLabel(""),{tip:"Control Tower",name:"Control Tower"});
  const view = readFileSync(new URL("./view.html", import.meta.url), "utf8"), mark = /<span id="tower-mark"[^>]*>/.exec(view)?.[0] || "";
  assert.match(mark,/tabindex="0"/); assert.match(mark,/role="img"/); assert.match(mark,/aria-label="Control Tower"/); assert.match(mark,/data-tip="Control Tower"/);
  assert.doesNotMatch(view,/Version \d|version \d/);
});
test("a pull request action shows in Needs you; a Needs you with no request or action is not confirmed", () => {
  const action = {id:"check:h1", url:"", owner:false}, question = {id:"q", at:1};
  assert.equal(laneOf({lane:"needs", reason:"A required check failed", action}), "needs");
  assert.equal(laneOf({lane:"needs", reason:"Finish the draft pull request or mark it ready", action:{id:"draft:7", url:"", owner:false}}), "needs");
  assert.equal(laneOf({lane:"needs", question}), "needs");
  assert.equal(laneOf({lane:"needs", question:{...question, resolved:true}, action:null}), "unknown");
  assert.equal(laneOf({lane:"needs", action:null}), "unknown");
  assert.equal(laneOf({lane:"needs", action, remote:true}), "unknown", "a remote record stays not confirmed");
  assert.equal(laneOf({lane:"waiting", reason:"Pull request open"}), "waiting");
  assert.deepEqual(cardPlace({id:"a", lane:"needs", action}, {pins:new Set(["a"]), hidden:()=>false, lane:laneOf}), {group:"pinned", mark:"needs"});
});
