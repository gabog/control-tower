import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {activityBlocks, cardPlace, costTotal, filterOrder, laneOf, matchesFilters, pullDetails, pullMark, readyPlacement, towerLabel} from "./board-model.js";

const usd = new Intl.NumberFormat(undefined, {style:"currency",currency:"USD"});
const mills = new Intl.NumberFormat(undefined, {style:"currency",currency:"USD",minimumFractionDigits:3});
for (const [label, dollars, pricedCalls, expected] of [
  ["complete",12.90,2,usd.format(12.90)], ["partial",0.42,1,`At least ${usd.format(0.42)}`],
  ["partial sum on an exact cent",0.70+0.10,1,`At least ${usd.format(0.80)}`],
  ["partial sum reaching one cent",0.00002+0.00998,1,`At least ${usd.format(0.01)}`],
  ["partial sum reaching a tenth of a cent",0.000009+0.000991,1,`At least ${mills.format(0.001)}`],
  ["one recorded unit below a cent boundary",0.79999999999,1,`At least ${usd.format(0.79)}`],
  ["partial cent boundary",0.416,1,`At least ${usd.format(0.41)}`], ["just below the next cent",0.4199,1,`At least ${usd.format(0.41)}`],
  ["tiny partial",0.0036,1,`At least ${mills.format(0.003)}`],
  ["tiny complete",0.0036,2,`< ${usd.format(0.01)}`], ["recorded zero",0,2,usd.format(0)], ["not recorded",0,0,"Not recorded"]
]) test(`session cost: ${label}`, () => assert.equal(costTotal({dollars,pricedCalls,calls:2}),expected));

for (const [label,dollars,expected] of [
  ["fractional cent",0.416,usd.format(0.41)], ["below one cent",0.007,mills.format(0.007)],
  ["exact sum",0.70+0.10,usd.format(0.80)], ["recorded zero",0,usd.format(0)]
]) test(`a fully priced model in a partial session: ${label}`, () => {
  const model = {dollars,pricedCalls:2,calls:2};
  assert.equal(costTotal(model,{dollars,pricedCalls:2,calls:3}),expected);
  assert.equal(costTotal(model,model),usd.format(dollars));
});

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

test("filter order compares the displayed drive before falling back to the stored path", () => {
  const rows = [{name:"Kit",path:"\\\\?\\D:\\src",displayPath:"D:\\src",id:"a"},{name:"kit",path:"C:\\src",id:"b"}];
  assert.deepEqual(rows.sort(filterOrder).map(r=>r.id),["b","a"]);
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
test("case 2 and case 9: a ready row replaces the waiting card but not the shortcut or other sessions' local work", () => {
  const cards = new Map([["p",{id:"p",lane:"waiting"}],["n",{id:"n",lane:"needs"}],["s",{id:"s",lane:"waiting"}],["u",{id:"u",lane:"unknown"}]]);
  const place = (pulls, hidden = () => false) => readyPlacement(pulls, cards, {pins:new Set(["p"]), hidden, lane:card=>card.lane});
  const pinned = {id:"pin",status:"ready",sessionIds:["p"],title:"pin"};
  const at = pull => cardPlace(cards.get("p"), {pins:new Set(["p"]), hidden:()=>false, lane:laneOf, ready:place([pull])});
  for (const change of [{},{pending:true,previousStatus:"ready",status:"unconfirmed"},{stale:true,previousStatus:"ready",status:"unconfirmed"}])
    assert.deepEqual(at({...pinned,...change}), {group:"pinned",mark:null}, "the ready row replaces the ordinary card even during a recheck");
  assert.equal(at({...pinned,status:"unconfirmed"}).status,"waiting");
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
for (const status of ["needs","failed","stopped","working"]) {
  test(`a related ready row does not take a pinned ${status} session out of its status group`, () => {
    const card = {id:"kit", lane:status, question:{at:1}}, cards = new Map([[card.id,card]]);
    const options = {pins:new Set([card.id]), hidden:()=>false, lane:laneOf};
    for (const change of [{status:"ready"},{status:"unconfirmed",previousStatus:"ready",pending:true},{status:"unconfirmed",previousStatus:"ready",stale:true}]) {
      const ready = readyPlacement([{id:"pull",sessionIds:[card.id],...change}],cards,options);
      assert.equal(ready.rows.length,1);
      assert.deepEqual(cardPlace(card,{...options,ready}),{group:"pinned",mark:status==="working" ? null : status,status});
    }
  });
}
test("case 2: a pinned session has a status card and a shortcut marked only for Needs you, Failed or Stopped; hiding leaves one card", () => {
  const pins = new Set(["p"]), hidden = card => Boolean(card.hidden || card.dismissed), lane = card => card.lane;
  const at = card => cardPlace(card, {pins, hidden, lane});
  for (const status of ["needs","failed","stopped"]) {
    assert.deepEqual(at({id:"p",lane:status}),{group:"pinned",mark:status,status},status);
    assert.deepEqual(at({id:"x",lane:status}),{group:status,mark:null},`${status} without a pin`);
  }
  assert.deepEqual(at({id:"p",lane:"working"}),{group:"pinned",mark:null,status:"working"});
  assert.deepEqual(at({id:"p",lane:"needs",hidden:true,snoozedUntil:5}),{group:"snoozed",mark:null},"a timed snooze stays snoozed even when a question arrives");
  assert.deepEqual(at({id:"p",lane:"failed",dismissed:true}),{group:"dismissed",mark:null});
  assert.deepEqual(at({id:"x",lane:"quiet",hidden:true}),{group:"dismissed",mark:null},"a hidden card with no deadline is dismissed");
});
test("the title-bar icon names the app and the running version, from the board and never hard-coded", () => {
  assert.deepEqual(towerLabel("0.1.6"),{tip:"Control Tower\nVersion 0.1.6",name:"Control Tower, version 0.1.6"});
  assert.deepEqual(towerLabel(""),{tip:"Control Tower",name:"Control Tower"});
  const view = readFileSync(new URL("./view.html", import.meta.url), "utf8"), mark = /<span id="tower-mark"[^>]*>/.exec(view)?.[0] || "";
  assert.match(mark,/tabindex="0"/); assert.match(mark,/role="img"/); assert.match(mark,/aria-label="Control Tower"/); assert.match(mark,/data-tip="Control Tower"/);
  assert.doesNotMatch(view,/Version \d|version \d/);
});

const examplePull = { number:4844, title:"Sample change", state:"open" };
const exampleMark = { status:"fresh", state:"open", review:"approved", checks:"passed", viewer:"Robin",
  approvedBy:["Sam","ROBIN"], changesBy:["Kit"], requested:["Kit"], unresolved:0, unresolvedMore:false, autoMerge:"off", checkedAt:1000 };
for (const [label, mark, pinned, word, icon, state, suffix, lines] of [
  ["approved",exampleMark,"","Approved","passed","open","Approved, checks passed.",["Approved by you and Sam","Checked 2 min ago"]],
  ["approved with count",{...exampleMark,approvalCount:2},"","Approved (2)","passed","open","Approved (2), checks passed.",["Approved by you and Sam","Checked 2 min ago"]],
  ["requested review",{...exampleMark,review:"required",checks:"running",requested:["Kit","robin","Sample Workshop"]},"","In review","running","open",
    "In review, checks running.",["Waiting for review from you, Kit and Sample Workshop","Checked 2 min ago"]],
  ["review without request",{...exampleMark,review:"required",requested:[],checks:"unknown"},"","In review","","open","In review, checks not confirmed.",["No review requested yet","Checked 2 min ago"]],
  ["missing requests",{...exampleMark,review:"required",requested:null,checks:"unknown"},"","In review","","open","In review, checks not confirmed.",["Review requests not confirmed","Checked 2 min ago"]],
  ["changes and comments",{...exampleMark,review:"changes",checks:"failing",unresolved:3},"","Changes requested","failing","open","Changes requested, checks failing.",
    ["Changes requested by Kit","3 unresolved comments","Checked 2 min ago"]],
  ["one comment",{...exampleMark,review:"changes",checks:"failing",unresolved:1},"","Changes requested","failing","open","Changes requested, checks failing.",
    ["Changes requested by Kit","1 unresolved comment","Checked 2 min ago"]],
  ["no review or checks",{...exampleMark,review:"none",checks:"none",requested:[]},"","Open","","open","Open, no checks reported.",["No review required","Checked 2 min ago"]],
  ["draft",{...exampleMark,state:"draft",review:"none",checks:"failing",requested:[]},"","Draft","failing","draft","Draft, checks failing.",
    ["No review requested yet","Checked 2 min ago"]],
  ["merged",{...exampleMark,state:"merged"},"","Merged","","merged","Merged.",[]],
  ["closed",{...exampleMark,state:"closed"},"","Closed","","closed","Closed.",[]],
  ["pinned ready",exampleMark,"ready","Ready to merge","","ready","Ready to merge.",["Approved by you and Sam","Checked 2 min ago"]],
  ["pinned recheck",exampleMark,"checking","Checking","","open","Checking.",["Checking current pull request status."]],
  ["pinned failure",exampleMark,"unconfirmed","Not confirmed","unknown","open","Not confirmed.",["Status unavailable. Open Board updates for details.","Checked 2 min ago"]],
  ["first read",{status:"first"},"","Checking","","open","Checking.",["Reading this pull request for the first time."]],
  ["failed",{status:"unconfirmed",checkedAt:1000},"","Not confirmed","unknown","open","Not confirmed.",["Status unavailable. Open Board updates for details.","Checked 2 min ago"]],
  ["unknown review",{...exampleMark,review:"unknown"},"","Not confirmed","unknown","open","Not confirmed.",["Status unavailable. Open Board updates for details.","Checked 2 min ago"]],
  ["number only",null,"","","","open","",[]],
]) test(`pull request mark: ${label}`, () => {
  const actual = pullMark({...examplePull,mark},{pinned,checked:mark?.checkedAt ? "2 min ago" : ""});
  const name = `Open pull request 4844${suffix ? `. ${suffix}` : ""}`, tone = ["Checking","Not confirmed"].includes(word) ? "muted" : "";
  const tip = [name,"Sample change",...lines], checkedLine = tip.findIndex(line=>line.startsWith("Checked "));
  assert.deepEqual(actual,{word,icon,state,name,tone,tip,checkedLine:checkedLine < 0 ? null : checkedLine});
});

test("a number-only draft keeps its state color and a nonclickable mark keeps the reason last", () => {
  const draft = pullMark({...examplePull,state:"draft"});
  assert.deepEqual([draft.word,draft.state],["","draft"]);
  const actual = pullMark({...examplePull,mark:{...exampleMark,review:"changes",unresolved:100,unresolvedMore:true}},{
    canOpen:false,checked:"2 min ago",reason:"The address could not be verified."
  });
  assert.deepEqual(actual.tip, ["Pull request 4844. Changes requested, checks passed.","Sample change","Changes requested by Kit",
    "100 or more unresolved comments","Checked 2 min ago","The address could not be verified."]);
  assert.equal(actual.checkedLine,4);
  assert.equal(pullMark({...examplePull,state:"merged",mark:exampleMark}).word,"Merged","a recorded merge takes precedence over an old read");
  assert.deepEqual(pullMark({...examplePull,mark:{...exampleMark,title:"Current title"}}).tip.slice(1,2),["Current title"]);
});

test("Details distinguishes missing facts, partial counts, and auto-merge without adding lines for a closed pull", () => {
  const details = mark => pullDetails({...examplePull,mark});
  assert.deepEqual(details(exampleMark),{status:"fresh",checkedAt:1000,review:"Approved by you and Sam",checks:"Passed",checkIcon:"passed",unresolved:"None",autoMerge:"Off"});
  assert.deepEqual(details({status:"first"}),{status:"first"});
  assert.deepEqual(details({status:"unconfirmed",checkedAt:1000}),{status:"unconfirmed",checkedAt:1000});
  assert.deepEqual(details({...exampleMark,review:"unknown",requested:null,checks:"unknown",unresolved:3,unresolvedMore:true,autoMerge:"on"}),
    {status:"fresh",checkedAt:1000,review:"Not confirmed",checks:"Not confirmed",checkIcon:"unknown",unresolved:"3 or more",autoMerge:"On"});
  assert.equal(details({...exampleMark,unresolved:0,unresolvedMore:true,autoMerge:"unknown"}).unresolved,"Not confirmed");
  assert.equal(details(null),null);
  assert.equal(pullDetails({...examplePull,state:"closed",mark:exampleMark}),null);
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
  assert.deepEqual(cardPlace({id:"a", lane:"needs", action}, {pins:new Set(["a"]), hidden:()=>false, lane:laneOf}), {group:"pinned", mark:"needs", status:"needs"});
});
