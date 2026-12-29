import { updateStates } from "./updates.mjs";
import { boardLoadFailureCheck, settingsUpdateChecks } from "./settings.mjs";

async function emptySoundTips(page,check) {
  const loc=s=>page.locator(s), list=Promise.withResolvers();
  const noTip=select=>select.evaluate(n=>!n.options.length && !n.hasAttribute("data-tip") && !n.hasAttribute("aria-describedby") &&
    !document.querySelector("#board-tooltip:popover-open"));
  await page.route("**/api/sounds",async r=>{await list.promise;await r.fulfill({status:500,json:{}});},{times:1});
  try {
    await Promise.all([page.waitForRequest("**/api/sounds"),loc("#settings-button").click()]);
    await loc("[data-category=alerts-page]").click();
    await loc("#needsSound").hover();
    check(await noTip(loc("#needsSound")),"An empty sound list showed a tooltip while loading");
  } finally { list.resolve(); }
  await page.waitForFunction(()=>document.querySelector("#sound-note").textContent.includes("could not be read"));
  await loc("#finishedAlerts").press("Tab");
  check(await loc("#finishedSound").evaluate(n=>n===document.activeElement) && await noTip(loc("#finishedSound")),
    "Keyboard focus showed an empty tooltip after the sound list failed");
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.querySelector("#settings").hidden && document.activeElement.id==="settings-button");
}

async function settingsSizes(page,cdp,check,report,shot,theme) {
  const loc=s=>page.locator(s);
  for(const [width,height] of [[1280,840],[981,760],[656,630],[650,630],[450,660],[450,420]]) {
    await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
    await page.waitForFunction(([w,h])=>innerWidth===w && innerHeight===h,[width,height]);
    const boardTop=await loc("#workspace").evaluate(n=>n.scrollTop);
    await loc("#settings-button").click();
    await loc("#settings").waitFor();
    const narrow=width<656;
    check(await loc("#workspace").isHidden() && await loc("#categories").isVisible(),"Settings did not replace the board");
    check(await loc("#settings-detail").isVisible()===!narrow,"Settings did not open in the correct layout");
    const buttons=loc("#categories button"), rows=[];
    for (const button of await buttons.all()) {
      const id=await button.getAttribute("data-category");
      await button.click();
      await loc("#"+id).waitFor();
      rows.push(await loc("#"+id).evaluate(panel=>{
        const bounds=n=>{const r=n.getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
        const frame=panel.closest("#settings"),nav=frame.querySelector("nav"),header=panel.parentElement.querySelector("header");
        const fixed=()=>[bounds(frame),bounds(header),bounds(header.querySelector("[data-close-settings]")),...[...nav.children].map(bounds)];
        const before=fixed(), scroll=panel.scrollHeight-panel.clientHeight, atTop=panel.scrollTop===0;
        panel.scrollTop=panel.scrollHeight;
        const still=JSON.stringify(before)===JSON.stringify(fixed()), reached=scroll<=1 || panel.scrollTop>=scroll-1;
        panel.scrollTop=0;
        // On a scaled display the viewport can be a fraction of a CSS pixel wider than innerWidth.
        const viewport=document.body.getBoundingClientRect(),bar=document.querySelector(".topbar").getBoundingClientRect();
        const box=frame.getBoundingClientRect();
        return {id:panel.id,box:before[0],fixed:before,scroll,atTop,reached,still,
          fills:box.left===viewport.left && box.right===viewport.right && box.top===bar.bottom && box.bottom===viewport.bottom && bar.height===48,
          contentOnly:[frame,header,panel.parentElement].every(n=>n.scrollHeight<=n.clientHeight+1) && panel.scrollWidth<=panel.clientWidth+1,
          inactive:[...frame.querySelectorAll(".settings-section")].filter(n=>n!==panel).every(n=>n.hidden),
          fullWidth:panel.clientWidth>=innerWidth-14, categories:!!nav.getClientRects().length,
          selected:nav.querySelector("[aria-current]")?.dataset.category};
      }));
      await shot(`settings-${theme}-${id}-${width}-${height}`);
      if(narrow){
        await loc("#settings-return").click();
        check(await button.evaluate(n=>n===document.activeElement && n.matches("[aria-current]")),"Back lost the selected category");
        if(id==="about")await shot(`settings-${theme}-categories-${width}-${height}`);
      }
    }
    report.settingsSizes.push({theme,width,height,rows});
    check(rows.length===6 && rows.every(r=>JSON.stringify(r.fixed)===JSON.stringify(rows[0].fixed) && r.fills),
      `Settings moved its header, Close or categories, or did not fill the workspace at ${width}x${height}`);
    check(rows.every(r=>r.atTop && r.reached && r.still && r.contentOnly && r.inactive),"Settings clipped controls, moved navigation, or exposed inactive controls");
    check(rows.every(r=>r.categories!==narrow && r.fullWidth===narrow && r.selected===r.id),"The active section has the wrong width or navigation");
    check(rows.filter(r=>["timing","about"].includes(r.id)).some(r=>r.scroll>1),"A tall Settings section did not scroll");
    await loc("#settings-find").fill("Snooze");
    await loc("#settings-find").press("Enter");
    await loc("#timing").waitFor();
    check(await page.evaluate(()=>document.activeElement.contains(document.querySelector("#snoozeHours"))),"Settings search did not focus Snooze");
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>document.querySelector("#settings").hidden && document.activeElement.id==="settings-button");
    check(await loc("#workspace").evaluate(n=>n.scrollTop)===boardTop,"Closing Settings lost the reading position");
  }
}

async function settingsMessages(page,cdp,check,shot,theme) {
  const loc=s=>page.locator(s), warning="Needs you: the sound is unavailable. Windows will play its default sound.";
  await cdp.send("Emulation.setDeviceMetricsOverride",{width:1280,height:840,deviceScaleFactor:1,mobile:false});
  await page.route("**/api/sounds",r=>r.fulfill({json:{choices:[{value:"none",label:"None"}],note:warning}}),{times:1});
  await loc("#settings-button").click();
  await loc('[data-category="alerts-page"]').click();
  await page.waitForFunction(text=>document.querySelector("#sound-note").textContent===text,warning);
  await shot(`settings-${theme}-unavailable-sound`);
  await loc('[data-category="timing"]').click();
  await loc("#finishedHours").selectOption("custom");
  await loc("#finishedHours-custom").fill("-1");
  await loc("#finishedHours-custom").press("Enter");
  check(await loc("#finishedHours-error").innerText()==="Choose a value from 0 hours to 365 days. The saved value is unchanged.",
    "Settings did not keep the invalid timing message visible");
  await shot(`settings-${theme}-invalid-timing`);
  await loc("#finishedHours-custom").press("Escape");
  check(await loc("#finishedHours-custom").isHidden() && (await loc("#finishedHours-error").textContent())==="",
    "The invalid timing example carried over to the next Settings capture");
  await loc("#settings [data-close-settings]:visible").click();
  await page.waitForFunction(()=>document.querySelector("#settings").hidden);
}

async function pullMarkScreens({page,cdp,records,shot,check,report,base,update}) {
  const saved = { cards:base.cards, readyPulls:base.readyPulls, pinned:base.pinned, theme:base.theme };
  const checkedAt = Date.now()-120000, fresh = {status:"fresh",state:"open",review:"approved",approvalCount:2,
    approvedBy:["Robin","Sam"],checks:"passed",unresolved:0,autoMerge:"off",checkedAt};
  const examples = [
    ["Write the export", "working",{...fresh,state:"draft",review:"none",requested:[],checks:"failing"},"Draft","failing"],
    ["Read the new loader", "working",{status:"first"},"Checking",""],
    ["Rename sample folders","done",{...fresh,state:"merged"},"Merged",""],
    ["Review Kit's change","done",{...fresh,review:"required",requested:["Kit"],checks:"running"},"In review","running"],
    ["Update workshop docs","waiting",fresh,"Approved (2)","passed"],
    ["Clean up sample tests","waiting",{...fresh,review:"changes",changesBy:["Kit"],checks:"failing",unresolved:3},"Changes requested","failing"],
    ["Move the settings","waiting",{status:"unconfirmed",checkedAt},"Not confirmed","unknown"],
    ["Read an unsupported pull request","waiting",null,"",""],
    ["Close the old example","done",{...fresh,state:"closed"},"Closed",""],
    ["Open a change without review","waiting",{...fresh,review:"none",checks:"none",requested:[]},"Open",""],
    ["Keep the ready shortcut and the Working card","working",fresh,"Approved (2)","passed"]
  ].map(([title,lane,mark,word,icon],i)=>({ card:{id:records[i].id,name:records[i].title,lane,sessionKind:"workspace",project:"Sample.Workshop",
    lastActivityAt:checkedAt-i*1000,selectedModel:"Auto",pr:{number:4840+i,title,state:"open",mark},actions:mark ? {"open-pr":true} : {}},word,icon }));
  const pinned = examples.at(-1).card, changed = examples[5].card;
  const row = {id:"c".repeat(64),repo:"sample/workshop",host:"github.com",title:pinned.pr.title,number:pinned.pr.number,status:"ready",
    checks:"passed",approvalCount:2,review:"approved",autoMerge:"off",sessionIds:[pinned.id]};
  const exampleCards = new Map(examples.map(({card})=>[card.id,card]));
  Object.assign(base,{cards:saved.cards.map(card=>exampleCards.get(card.id) ?? {...card,hidden:true,dismissed:true}),
    pinned:[pinned.id],readyPulls:{items:[row],notices:[]}});
  const caption=(id, group)=>page.locator(`#list-${group} [data-id="${id}"]`);
  report.pullMarks=[];
  try {
    for (const theme of ["dark","light","breeze"]) {
      base.theme=theme;
      for (const [width,height] of [[1280,840],[981,760],[740,620],[540,600],[450,420]]) {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false}); await update();
        await caption(pinned.id,"pinned").locator('[data-state="ready"]').waitFor();
        for (const {card,word,icon} of examples) {
          const mark=caption(card.id,card.lane).locator('[data-part="pr-mark"]');
          const actual=await mark.evaluate(n=>({word:n.querySelector(".pr-word")?.textContent || "", icon:n.querySelector(".pr-check")?.dataset.checks || "",
            fits:n.getBoundingClientRect().right<=n.closest(".card").getBoundingClientRect().right, tip:n.dataset.tip}));
          check(actual.word===word && actual.icon===icon && actual.fits,`${card.name} has the wrong pull request mark at ${width}x${height}`);
          check(!word || actual.tip.split("\n")[0]===await mark.getAttribute("aria-label"),`${card.name} has a different tooltip and accessible name`);
        }
        check(await caption(pinned.id,"pinned").locator(".pr-word").innerText()==="Ready to merge" &&
          await caption(pinned.id,"pinned").locator(".pr-check").count()===0,"Only the shortcut shows its ready word, without a check icon");
        check((await page.locator(".ready-card .pr-fact").allTextContents()).join(",")==="Checks passed,Approved (2),Auto-merge off","The Ready to merge facts changed");
        await page.locator("#workspace").evaluate(n=>n.scrollTop=0);
        await shot(`pull-marks-board-${theme}-${width}-${height}`);
        const mark=caption(changed.id,"waiting").locator(".pr-link");
        await mark.focus();
        await page.waitForFunction(()=>document.querySelector("#board-tooltip").textContent.includes("3 unresolved comments"));
        await shot(`pull-marks-tip-${theme}-${width}-${height}`);
        await caption(changed.id,"waiting").locator(".details-link").click();
        await page.waitForFunction(()=>document.querySelector("#detail[open]")?.getAnimations().length===0);
        const facts=await page.locator("#detail .facts").innerText();
        check(/Changes requested by Kit[\s\S]*Failing[\s\S]*Unresolved comments\s+3[\s\S]*Auto-merge\s+Off/.test(facts),"Details lost the review, checks, comments or auto-merge");
        if (height<=600) await page.locator("#detail .facts").evaluate(n=>{
          const pane=n.closest("#detail-scroll");
          pane.scrollTop+=n.getBoundingClientRect().top-pane.getBoundingClientRect().top-10;
        });
        await shot(`pull-marks-details-${theme}-${width}-${height}`);
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>!document.querySelector("#detail").open);
        report.pullMarks.push({theme,width,height});
      }
    }
    base.readyPulls.items=[{...row,status:"unconfirmed",previousStatus:"ready",pending:true}]; await update();
    check(await caption(pinned.id,"pinned").locator(".pr-word").innerText()==="Checking" &&
      await caption(pinned.id,"working").locator(".pr-word").innerText()==="Approved (2)","Rechecking changed the ordinary card's mark");
  } finally {
    Object.assign(base,saved); await cdp.send("Emulation.clearDeviceMetricsOverride"); await update();
  }
}

// Feed the real packaged renderer a known board. No host account, sign-in or navigation is needed.
export async function changedScreens({page,cdp,records,shot,rawShot,check,report,collect,close}) {
  const base = await page.evaluate(async()=> (await fetch("api/board")).json());
  const row = i=>records[i].id, find = i=>base.cards.find(c=>c.id===row(i)), now=Date.now();
  const linked=row(10), urgent=row(0), projects=[{id:row(30),name:"Project 10"},{id:row(31),name:"Project 2"}];
  const locations=[{id:"pilot-b",name:"Location 2",kind:"folder",path:"\\\\?\\D:\\src\\Kit",displayPath:"D:\\src\\Kit"},
    {id:"pilot-a",name:"location 2",kind:"repository",path:"C:\\src\\Kit"},
    {id:"pilot-c",name:"Location 10",kind:"collection",path:""},{id:"pilot-d",name:"Workshop",repositoryUrl:"example.invalid/workshop"},{id:"pilot-e",name:"Workshop"}];
  Object.assign(base,{lastScanAt:now,projects,locations,projectMembershipIncomplete:true,view:null,pinned:[row(11),row(13)],readyPulls:{
    items:[{id:"a".repeat(64),repo:"synthetic/sample",host:"example.invalid",title:"Verified pilot pull",number:10,status:"ready",checks:"passed",autoMerge:"off",review:"approved",approvalCount:2,sessionIds:[linked,urgent]},
      {id:"b".repeat(64),repo:"synthetic/sample",host:"example.invalid",title:"Unchecked pilot pull",number:11,status:"unconfirmed",checks:"unknown",autoMerge:"unknown",review:"unknown",approvalCount:null,warning:"The host did not report all checks.",sessionIds:[]}],
    notices:[{host:"Pilot host",message:"Account not confirmed. Check access, then select Refresh."}]}});
  const okHost={name:"example.invalid",attemptAt:now,successAt:now,failure:"",cause:""};
  // The injected board keeps every pull and session state it sets, so the fixture's duplicate-records warning would mask them.
  Object.assign(base,{desktopDbDuplicates:0,pullStatus:{outcome:"ok",checkedAt:now,expiresAt:now+3600000,lifetime:300000,pending:false,hosts:[okHost]},
    sessionRead:{attemptAt:now,successAt:now,failure:""},timing:{stillWaiting:1000,reconcileEvery:60000,fullReread:600000,pullLifetime:300000}});
  base.theme="dark"; Object.assign(base.preferences,{visualEffects:"full",animateMoves:true});
  for (const c of base.cards) { c.projectIds=[]; c.locationId=""; c.chat=false; }
  const allCards=[...base.cards];
  Object.assign(find(10),{lane:"done",projectIds:[row(30)],locationId:"pilot-b",sessionKind:"workspace",parentId:row(30),parentName:"Project 10",automation:true,executionLocation:"cloud"});
  Object.assign(find(0),{projectIds:[row(30)],locationId:"pilot-b",sessionKind:"workspace",pr:{number:10}});
  Object.assign(find(13),{source:"cli",sessionKind:"cli",agency:true,automation:true,executionLocation:"cloud",remote:true});
  Object.assign(find(11),{lane:"done",projectIds:[row(31)],chat:true,sessionKind:"chat",locationId:""});
  Object.assign(find(12),{projectIds:[row(30)],locationId:"pilot-a",sessionKind:"workspace"});
  find(31).sessionKind="project";
  base.inbox.items.unshift({id:row(11),title:records[11].title,key:"pilot-rich",kind:"finished",at:now,read:true,text:"A plain preview",
    rawText:"First **bold** and `code`.\n\n- item one\n- item two\n\n```text\n<html>\n```"});
  const historyTemplate=structuredClone(base.inbox.items.filter(item=>item.id!==row(11)));
  while(base.inbox.items.length<1000)base.inbox.items.push({...historyTemplate[base.inbox.items.length%historyTemplate.length],key:`pilot-history-${base.inbox.items.length}`,read:true});
  const calls=[], previews=[];
  let holdPreference, preferenceStarted;
  const pageUrl=page.url(), streamScript=new URL("pilot-events.js",pageUrl).href;
  // The server writes the saved theme into the page; a test that sets its own theme writes that one instead, as the server would.
  const loadPage=async r=>{const response=await r.fetch();let body=(await response.text()).replace('<script type="module"', '<script src="pilot-events.js"></script><script type="module"');
    if(refresh.pageTheme)body=body.replace(/(<html[^>]*data-theme=")[a-z]+"/,`$1${refresh.pageTheme}"`);return r.fulfill({response,body});};
  const loadStream=r=>r.fulfill({contentType:"text/javascript",body:"window.EventSource=class extends EventTarget{constructor(){super();window.pilotStream=this}};"});
  await page.route(pageUrl,loadPage);await page.route(streamScript,loadStream);
  const refresh={status:200,delay:0,apply:null,calls:0,boardStatus:200,pageTheme:null};
  const route=async r=>{
    const url=new URL(r.request().url()), path=url.pathname.split("/api/").pop(), input=r.request().method()==="POST" ? r.request().postDataJSON() : null;
    if(path==="board") return refresh.boardStatus===200 ? r.fulfill({json:base}) : r.fulfill({status:refresh.boardStatus,body:"unavailable"});
    if(path==="refresh"){
      refresh.calls++;
      if(refresh.delay) await new Promise(done=>setTimeout(done,refresh.delay));
      if(refresh.status!==200) return r.fulfill({status:refresh.status,body:"unavailable"});
      base.generatedAt++; return r.fulfill({json:refresh.apply?.(base) ?? base});
    }
    else if(path==="theme") base.theme=input.theme;
    else if(path==="view") base.view=input;
    else if(path==="pin" && !input.pinned) base.pinned=base.pinned.filter(id=>id!==input.id);
    else if(path==="restore") Object.assign(base.cards.find(c=>c.id===input.id),{hidden:false,snoozedUntil:0});
    else if(path==="preferences") {
      if (holdPreference) { preferenceStarted(); await holdPreference; }
      Object.assign(base.preferences,input);
    }
    else if(path==="ready-pull/open"){calls.push(input);return r.fulfill({json:{ok:true}});}
    else if(path==="sound/preview"){previews.push(input);return r.fulfill({status:previews.length===2 ? 500 : 200,json:{played:previews.length===3}});}
    else return r.continue();
    base.generatedAt++; return r.fulfill({json:base});
  };
  await page.route("**/api/**",route);
  const loc=s=>page.locator(s), click=s=>loc(s).click(), escape=()=>page.keyboard.press("Escape");
  report.reviewFindings=[];
  const finding=(id,condition,evidence)=>{
    check(condition,`UX finding ${id}: ${evidence}`);
    const row=report.reviewFindings.find(row=>row.id===id);
    if(row) row.evidence=evidence; else report.reviewFindings.push({id,ok:true,evidence});
  };
  const box=()=>loc("#workspace").evaluate(n=>JSON.stringify([n.offsetLeft,n.offsetTop,n.clientWidth,n.clientHeight]));
  const update=async pinId=>{
    base.generatedAt++;
    return page.evaluate(({board,pinId})=>{
      window.pilotStream.dispatchEvent(new MessageEvent("board",{data:JSON.stringify(board)}));
      // Read both effects in the draw frame, before a busy desktop can let the shorter dot animation finish.
      return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const node=pinId && document.querySelector(`#list-pinned [data-id="${pinId}"]`);
        resolve(node ? node.getAnimations({subtree:true}).map(a=>a.effect.getTiming().duration) : []);
      })));
    },{board:base,pinId});
  };
  try {
    await boardLoadFailureCheck(page,check);
    const readyBeforeLoading=base.readyPulls;
    base.loading=true;base.readyPulls={items:[],notices:[]};
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForFunction(()=>!!window.pilotStream);await update();
    await page.waitForFunction(()=>document.querySelector("#updates-label").textContent==="Reading");
    check((await loc("#connection").getAttribute("aria-label")).includes("Pull request checks: Waiting."),"Loading board claimed pull requests were already checked");
    report.pullLoadingHonest=true;
    base.loading=false;base.readyPulls=readyBeforeLoading;await update();await loc(".ready-card").first().waitFor();
    await emptySoundTips(page,check);
    await settingsUpdateChecks({page,cdp,check});
    report.settingsSizes=[];
    for (const theme of ["dark","light","breeze"]) {
      base.theme=theme;await update();
      await settingsSizes(page,cdp,check,report,shot,theme);
      await settingsMessages(page,cdp,check,shot,theme);
    }
    base.theme="dark";await update();await cdp.send("Emulation.clearDeviceMetricsOverride");
    await pullMarkScreens({page,cdp,records,shot,check,report,base,update});
    report.pullStatusTransitions=[];
    const originalPulls=structuredClone(base.readyPulls), originalStatus=structuredClone(base.pullStatus);
    const originalPins=base.pinned, originalCards=base.cards;
    base.pinned=[linked,...originalPins];
    base.cards=originalCards.map(card=>card.id===linked ? {...card,pr:{number:10,state:"open",title:"Verified pilot pull"},
      project:"Sample.Workshop II",selectedModel:"Auto",lastResponseModel:null,reasoningEffort:""} : card);
    const recheckingPin=loc(`#list-pinned [data-id="${linked}"].card`);
    for (const width of [981,450]) {
      await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:660,deviceScaleFactor:1,mobile:false});
      const positions=()=>page.locator("#workspace,.group,.card").evaluateAll(nodes=>nodes.filter(n=>n.getClientRects().length).map(n=>{
        const r=n.getBoundingClientRect();return [n.dataset.id || n.dataset.pull || n.dataset.group || n.id,r.x,r.y,r.width,r.height];
      }));
      base.readyPulls={items:structuredClone(originalPulls.items),notices:[]};base.pullStatus=structuredClone(originalStatus);await update();
      // Opening Board updates moves the pointer off any raised card. Start with the same resting positions.
      await page.mouse.move(2,2);
      await page.waitForFunction(()=>!document.getAnimations().some(a=>a.effect?.target?.matches(".card")));
      const before=await positions(), buttonBefore=await loc("#connection").boundingBox();
      if(width===450)check(await recheckingPin.locator(".card-actions").evaluate(n=>
        n.getBoundingClientRect().top>=n.parentElement.querySelector('[data-part="pr-mark"]').getBoundingClientRect().bottom),
        "The narrow pinned shortcut did not exercise a wrapped Ready to merge mark");
      await shot(`pull-status-done-before-${width}`);
      for (const state of ["checking","done","failed","retry","done"]) {
        const checking=state==="checking" || state==="retry",failed=state==="failed";
        if(state==="checking")await loc("#settings-button").press("Enter");
        base.readyPulls={items:originalPulls.items.map(p=>checking || failed ? {...p,previousStatus:p.status,status:"unconfirmed",
          checks:"unknown",review:"unknown",approvalCount:null,autoMerge:"unknown",pending:checking,stale:failed}:structuredClone(p)),notices:[]};
        base.pullStatus={...structuredClone(originalStatus),pending:checking,outcome:failed?"failed":"ok",
          hosts:[failed?{...okHost,failure:"read failed",cause:""}:okHost]};
        await update();
        if(checking || failed){
          if(state!=="checking")await loc("#settings-button").press("Enter");
          await update();
          await loc("#settings-button").press("Enter");
        }
        const after=await positions(), buttonAfter=await loc("#connection").boundingBox(),expected=checking?"Live":"Check updates";
        check(JSON.stringify(before)===JSON.stringify(after),`Pull ${state} moved board/card positions at ${width}px`);
        check(JSON.stringify(buttonBefore)===JSON.stringify(buttonAfter),`Pull ${state} resized the Live control at ${width}px`);
        check(await loc("#updates-label").innerText()===expected,"The indicator did not report the pull status");
        check(await recheckingPin.locator(".pr-word").innerText()===(failed?"Not confirmed":checking?"Checking":"Ready to merge"),"The pinned shortcut did not show the current pull status");
        if(checking || failed)check(await loc("[data-toggle=ready] b").innerText()==="0" &&
          !/Checks passed|Approved \(/.test(await loc("#list-ready").innerText()) &&
          !/Ready to merge|all checks passed/.test(await recheckingPin.innerText()) &&
          await loc(`[data-id="${linked}"].card`).count()===1,"Stale facts counted as ready or duplicated the pinned shortcut");
        await shot(`pull-status-${state}-${width}`);
        await click("#connection");
        check(await loc("#updates-pullbadge").innerText()===(failed?"Not confirmed":checking?"Checking":"Incomplete"),"Board updates omitted pull progress");
        check(await loc("#updates-problem").isVisible()===!checking,"Routine progress became an error or a problem lost its explanation");
        if(failed)check((await loc("#updates-reason").textContent()).includes("example.invalid: Control Tower could not read all pull requests."),"Failure did not explain the failed host");
        await shot(`pull-status-panel-${state}-${width}`);await escape();
        report.pullStatusTransitions.push({width,state,positions:after.length,stationary:true,buttonStationary:true,staleFactsHidden:checking || failed});
      }
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    base.cards=originalCards; base.pinned=originalPins;
    base.readyPulls=originalPulls;base.pullStatus={...structuredClone(originalStatus),outcome:"partial",
      hosts:[{...okHost,name:"github.com"},{...okHost,name:"example.ghe.com",successAt:now-360000,failure:"read failed"}]};await update();
    finding(1,await loc("header.topbar").count()===1,"One current header, also used when opening Live; approved historical samples are kept separately.");
    check(await loc("[data-toggle=ready] b").innerText()==="1" && await loc("[data-group=ready] .hint").innerText()==="1 not confirmed","Unknown pull counted as ready");
    check((await loc(".ready-card").first().innerText()).includes("Approved (2)") && await loc(".ready-card .ready-warning").count()===1,"Pull detail facts missing");
    check(await loc(`[data-id="${linked}"].card`).count()===0 && await loc(`[data-id="${urgent}"].card`).count()===1,"Ready work duplicated or urgent card suppressed");
    finding(4,true,"Confirmed work has one Ready to merge card and a related-session link; the unanswered request remains visible.");
    finding(5,true,"Ready count is 1, the separate count is 1 not confirmed, and only the unconfirmed card has a warning.");
    await click("#connection");
    check(await loc("#updates-label").innerText()==="Check updates" && await loc("#updates-pullbadge").innerText()==="Partly checked","Failed host not reported");
    check((await loc("#updates-pulltext").textContent()).includes("example.ghe.com: could not check.") &&
      (await loc("#updates-reason").textContent()).startsWith("example.ghe.com: Control Tower could not read all pull requests."),"Missing host explanation");
    finding(6,true,"The indicator reads Check updates for a failed host; its anchored Board updates panel names the failed host, says pull requests from it are not marked ready, and offers Check again without starting a sign-in. Checking and completion keep the same board positions.");
    await escape();
    await click(".ready-card:first-child [data-cmd=open-pull]");await page.waitForFunction(()=>document.querySelector("#toast").textContent==="Open request sent.");
    check(JSON.stringify(calls)===JSON.stringify([{id:base.readyPulls.items[0].id}]),"Pull action sent an address instead of the host-checked ID");
    const bounds=await box();await click(`[data-related="${linked}"]`);
    check(await box()===bounds && (await loc("#detail-title").innerText())===records[10].title,"Related details shifted board or chose wrong session");
    check(await loc("#detail").evaluate(n=>n.matches(":popover-open")&&!n.matches(":modal")),"Details made the board modal");
    finding(15,await loc("#detail-content > .state-line").count()===1 && await loc("#find-session").evaluate(n=>n.localName==="button"&&!!n.querySelector("svg")),"Details uses the status line and the existing search button.");
    await click("#detail [data-cmd=close]");
    await page.waitForFunction(()=>!document.querySelector("#detail").open&&!document.querySelector("#detail").matches(":popover-open"));
    check(await page.evaluate(()=>document.activeElement?.dataset.related)===linked,"Closing Details lost the related-session focus");
    await click(`[data-related="${linked}"]`);
    await loc("#detail").evaluate(n=>n.dispatchEvent(new Event("close")));
    check(await loc("#detail").evaluate(n=>n.open && n.matches(":popover-open")),"A queued close event hid a reopened drawer");
    await escape();
    await click("#activity-button");
    check(await loc("#activity").evaluate(n=>n.open&&n.matches(":popover-open")&&!n.matches(":modal")),"Notifications made the board modal");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const history=await loc("#events .event").evaluateAll(nodes=>({total:nodes.length,rendered:nodes.filter(n=>n.querySelector(".details-link").checkVisibility({contentVisibilityAuto:true})).length}));
    report.historyVisibility=history;
    check(history.total===1000&&history.rendered>0&&history.rendered<history.total/2,"Offscreen notification contents were not deferred");
    await shot("notifications-performance");
    const lastEvent=loc("#events .event").last();
    await lastEvent.locator(".details-link").focus();
    check(await lastEvent.evaluate(n=>n.querySelector(".details-link").checkVisibility({contentVisibilityAuto:true})&&n.contains(document.activeElement)),"Deferred notification is not reachable by keyboard focus");
    await loc("#search").click();
    await page.waitForFunction(()=>!document.querySelector("#activity").open);
    check(await page.evaluate(()=>document.activeElement.id)==="search","Light dismissal stole focus from the clicked control");
    await click(`[data-related="${linked}"]`);
    await escape();await click("#choose-filters");check(await box()===bounds,"Filters shifted the board");
    check((await loc("#projects label").allTextContents()).join()==="Project 2,Project 10","Project sort is not natural");
    const locationIcon=loc('[data-tip^="Folder: Location 2"]');
    await loc("#location-list").evaluate(n=>n.open=true);
    await locationIcon.focus();
    check(await loc("#board-tooltip").isVisible() && (await loc("#board-tooltip").innerText()).includes("Path: D:\\src\\Kit"),"Location tooltip did not show the plain drive on keyboard focus");
    await locationIcon.hover();
    check(await loc("#board-tooltip").isVisible(),"Location tooltip failed on hover");
    check(await loc("#locations .location-row").first().evaluate(n=>[...n.children].map(c=>c.matches("input[type=checkbox]")?"box":c.classList.contains("location-kind")?"icon":c.tagName==="LABEL"&&c.control===n.querySelector("input")?"name":"other").join())==="box,icon,name","Location rows are not checkbox, type icon, then name");
    check((await loc("#locations label small").allTextContents()).join()==="C:\\src\\Kit,D:\\src\\Kit,example.invalid/workshop,Path not recorded","Repeated names, including case variants, need plain paths in display order, a repository or an explicit missing label");
    await loc("#filter-search").fill("D:\\src");
    check(await loc("#locations input").count()===0,"Filter search matched the path rather than the name");
    await loc("#filter-search").fill("location 2");
    check(await loc("#locations input").count()===2 && await loc("#locations input").first().getAttribute("data-location")==="pilot-a","Same-name locations were merged or unordered");
    await loc("#filter-search").fill("");await loc(`[data-project="${row(30)}"]`).check();await loc(`[data-project="${row(31)}"]`).check();
    await loc("#chats").check();await loc('[data-location="pilot-b"]').check();
    finding(7,(await loc("#filter-chips").innerText()).includes("Project:")&&(await loc("#filter-chips").innerText()).includes("Location:")&&(await loc("#filter-chips").innerText()).includes("Type: Chats"),"Location has a type icon and keyboard/hover tooltip; selected chips name Project, Location and Type.");
    check((await loc("#filter-count").innerText()).includes("Showing 3 of") && (await loc("#membership-note").innerText()).includes("incomplete"),"Project union or membership notice is incorrect");
    await loc("#with-pr").check();await loc('[data-location="pilot-b"]').uncheck();
    check((await loc("#filter-count").innerText()).includes("Showing 0 of") && (await loc("#filter-count").innerText()).includes("Remove"),"Empty filter has no corrective action");
    finding(8,await box()===bounds,"Filters and Details retain the board bounds; Filters reports live result counts; all six Settings sections keep one frame at all three tested sizes.");
    finding(9,(await loc("#filter-options").innerText()).includes("any selected"),"Filter headings explain the selection union; the empty result names a removable filter.");
    await click("#filter-options [data-cmd=clear-filters]");await escape();
    // A selected Project shows its own pinned root card with its descendants; another Project's sessions stay out and the counts match the cards.
    const pins=base.pinned;base.pinned=[...pins,row(31)];await update();
    await click("#choose-filters");await loc(`[data-project="${row(31)}"]`).check();await escape();
    const projectView=await page.evaluate(()=>[...document.querySelectorAll("#groups section.group")].filter(s=>s.dataset.group!=="ready").map(s=>[s.dataset.group,Number(s.querySelector(".count").textContent),[...s.querySelectorAll(".card[data-id]")].map(c=>c.dataset.id)]));
    const pinnedIds=projectView.find(([group])=>group==="pinned")[2], shownIds=projectView.flatMap(([,,ids])=>ids);
    check(pinnedIds.join()===[row(11),row(31)].join() && new Set(shownIds).size===2,`A selected Project did not show its pinned root with its descendant: ${JSON.stringify(projectView)}`);
    check(projectView.reduce((sum,[,n])=>sum+n,0)===4 && (await loc("#filter-count").textContent()).includes("Showing 2 of"),"Two pins must give four placements and two matching sessions");
    check(![row(30),row(10),row(0),row(12)].some(id=>shownIds.includes(id)),"Another Project's sessions showed under a Project filter");
    await shot("project-filter-root");
    await click("#choose-filters");await click("#filter-options [data-cmd=clear-filters]");await escape();base.pinned=pins;await update();
    await click(`#list-pinned .card[data-id="${row(11)}"] .details-link`);
    const textWidth=await loc("#detail-content").evaluate(n=>n.clientWidth);
    await click("#detail .history summary");
    check(await loc("#detail-content").evaluate(n=>n.clientWidth)===textWidth && await loc(".activity-text strong").first().innerText()==="bold" &&
      await loc(".activity-text pre code").first().innerText()==="<html>" && await loc(".activity-text ul li").count()===2,"Expanded activity changed width or lost safe formatting");
    await escape();await click("#connection");
    check((await loc("#updates-sessiontime").innerText()).includes("Last successful session read") && (await loc("#updates-timing").textContent()).includes("10 minutes"),"Board updates does not explain the session scan");
    await shot("live-panel");
    await escape();
    await click("#settings-button");await click("[data-category=sessions]");
    const originalSources={appSessions:base.preferences.appSessions,cliSessions:base.preferences.cliSessions}, dbStatus=base.desktopDbStatus;
    Object.assign(base.preferences,{appSessions:false,cliSessions:false});
    for(const status of ["ok","missing","unavailable"]){
      base.desktopDbStatus=status;await update();
      const message=await loc("#sources-result").innerText();
      check(status==="ok"?message.includes("show no sessions"):message.includes("cannot apply")&&message.includes("stay visible"),
        `Source filtering explanation was wrong for ${status}`);
      check((await loc("#cli-note").innerText()).includes("does not apply")===(status!=="ok"), "The unavailable command-line limit was presented as active");
    }
    base.preferences.appSessions=true;await update();
    check((await loc("#sources-result").innerText()).includes("cannot apply"),"Turning a source on hid the missing records warning");
    Object.assign(base.preferences,originalSources);base.desktopDbStatus=dbStatus;await update();
    const cli=loc("#cliSessions"), old=await cli.isChecked();
    let releasePreference;
    const started=new Promise(resolve=>{preferenceStarted=resolve;});
    holdPreference=new Promise(resolve=>{releasePreference=resolve;});
    try {
      await cli.click();await started;await update();
      check(await cli.isChecked()!==old,"A board update undid the session switch while its save was pending");
    } finally {releasePreference();holdPreference=null;}
    await page.waitForFunction(value=>document.querySelector("#cliSessions").checked===value,!old);
    await click("[data-category=alerts-page]");
    check(await loc("#notificationDays option").evaluateAll(nodes=>nodes.map(n=>n.value).join())==="1,3,7,30,custom" &&
      await loc("#notificationDays").inputValue()==="7","Notification retention choices or default are incorrect");
    for (const days of ["1","3","7","30"]) {
      await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname.endsWith("/api/preferences") && r.request().method()==="POST"),loc("#notificationDays").selectOption(days)]);
      check(base.preferences.notificationDays===Number(days),"Notification retention was not saved as a day count");
    }
    await loc("#notificationDays").selectOption("7");
    await shot("notification-retention");
    finding(11,(await loc("#alerts-page").innerText()).includes("Needs you alerts")&&(await loc("#alerts-page").innerText()).includes("Finished turn alerts")&&await loc('[aria-label="Play Needs you sound"]').count()===1&&await loc('[aria-label="Play Finished sound"]').count()===1,"Needs-you and Finished alerts, sound lists and Play controls have separate names.");
    await escape();
    for (const [key,label] of [["needsSound","No sound is selected."],["finishedSound","The selected sound could not be played. Choose another sound."],["finishedSound","Playing the selected sound."]]) {
      await page.waitForFunction(()=>document.querySelector("#settings").hidden && document.activeElement.id==="settings-button");
      const list=Promise.withResolvers(), value=`windows:Chime${previews.length+1}.wav`;
      await page.route("**/api/sounds",async r=>r.fulfill({json:await list.promise}),{times:1});
      try {
        await Promise.all([page.waitForRequest("**/api/sounds"),click("#settings-button")]);
        await click("[data-category=alerts-page]");
        await click(`[data-preview="${key}"]`);await page.waitForFunction(t=>document.querySelector("#sound-note").textContent===t,label);
      } finally {
        list.resolve({choices:[{value:"none",label:"None"},{value,label:value}],note:"If a sound is unavailable, Windows plays its default sound."});
      }
      // A different choice each time proves that both lists updated after Play.
      await page.waitForFunction(v=>["needsSound","finishedSound"].every(id=>[...document.getElementById(id).options].some(o=>o.value===v)),value);
      check(await loc("#sound-note").textContent()===label,`A late sound list replaced the Play result: ${label}`);
      await escape();
    }
    check(previews.every(p=>Object.keys(p).join()==="key") && previews.map(p=>p.key).join()==="needsSound,finishedSound,finishedSound","Sound preview sent a file instead of the selected setting");
    report.checks.push({label:"Both sound lists updated without replacing any of the three Play results",ok:true});
    const sound=`Windows: ${"Workshop".repeat(9)}.wav`, choices=Promise.withResolvers();
    Object.assign(base.preferences,{needsSound:"workshop",finishedSound:"custom"});await update();
    await page.route("**/api/sounds",async r=>r.fulfill({json:await choices.promise}),{times:1});
    try {
      await Promise.all([page.waitForRequest("**/api/sounds"),click("#settings-button")]);
      await click("[data-category=alerts-page]");
      await loc("#needsSound").focus();
    } finally { choices.resolve({choices:[{value:"workshop",label:sound}]}); }
    await page.waitForFunction(s=>document.querySelector("#needsSound").selectedOptions[0]?.text===s,sound);
    check(await loc("#needsSound:focus").count() && await loc("#board-tooltip").isVisible() && await loc("#board-tooltip").innerText()===sound,
      "The keyboard tooltip lost the selected sound name when the list arrived late");
    check(await loc("#board-tooltip").evaluate(tip=>tip.scrollWidth<=tip.clientWidth &&
      tip.getBoundingClientRect().bottom<=document.querySelector("#needsSound").parentElement.getBoundingClientRect().top),
      "A long sound name overflowed or covered the next row");
    // Scrolling dismisses hover tooltips. Bring the row into view before moving the pointer.
    await loc("#finishedSound").scrollIntoViewIfNeeded();
    await loc("#finishedSound").hover();
    check(await loc("#board-tooltip").isVisible() && await loc("#board-tooltip").innerText()==="Selected sound file","The custom sound tooltip was missing or showed a file name");
    base.preferences.finishedSound="unlisted";await update();
    check(!await loc("#board-tooltip").isVisible() && await loc("#finishedSound").evaluate(n=>!n.hasAttribute("aria-describedby") && !n.hasAttribute("data-tip")),
      "A sound that lost its selected label kept its tooltip");
    base.preferences.finishedSound="custom";await update();
    check(await loc("#board-tooltip").isVisible() && await loc("#board-tooltip").innerText()==="Selected sound file",
      "The tooltip did not return with the selected label under the pointer");
    await escape();await loc("#settings").waitFor({state:"hidden"});
    const unread=base.inbox.unread;
    base.inbox.unread=1000;await update();
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:450,height:420,deviceScaleFactor:1,mobile:false});
    for (const scope of ["find-all","find-titles"]) {
      await click("#scope");await click(`[data-cmd=${scope}]`);
      check(await loc("#search").evaluate(input=>{
        const context=document.createElement("canvas").getContext("2d");
        context.font=getComputedStyle(input).font;
        return !document.querySelector("#attention-mark").hidden && document.querySelector("#unread").innerText==="1000" &&
          input.clientWidth>=context.measureText(input.placeholder).width;
      }),`Both notification marks cut off ${scope} at 450px`);
    }
    base.inbox.unread=unread;await update();
    for (const width of [981,450]) {
      await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:660,deviceScaleFactor:1,mobile:false});
      await page.waitForFunction(w=>innerWidth===w,width);
      check(await loc("#search").getAttribute("placeholder")===(width===450?"Find…":"Find session titles…") && await loc("#search").getAttribute("aria-label")==="Find session titles","Resizing lost the search prompt or its full accessible name");
      check(await loc("#more-actions").isVisible()===(width===450) && await loc(".header-action").first().isVisible()===(width!==450),"Header actions do not adapt to width");
      finding(2,await loc("#connection").evaluate(n=>{const r=n.getBoundingClientRect();return r.height>=24&&parseFloat(getComputedStyle(n).borderTopWidth)>0;}),"Live is a bordered control; Go to and Refresh are beside search at 981px and in More board actions at 450px.");
      if(width===450){await click("#more-actions");await click("#board-actions [data-cmd=palette]");await loc("#palette-input").waitFor();await escape();}
      for (const theme of ["light","dark","breeze"]) {
        await click("#settings-button");await click("[data-category=appearance]");await click(`[data-theme-choice=${theme}]`);
        await page.waitForFunction(t=>document.documentElement.dataset.theme===t && document.querySelector(`[data-theme-choice=${t}]`).getAttribute("aria-pressed")==="true",theme);
        check(await loc("#theme .miniature").evaluateAll(ns=>new Set(ns.map(n=>getComputedStyle(n).backgroundColor)).size)===3,"Theme previews all use the current palette");
        finding(10,true,"Appearance previews all three palettes at 981px and 450px, while Settings keeps its fixed frame.");
        await shot(`appearance-${theme}-${width}`);
        if(width<656)await click("#settings-return");
        await click("[data-category=about]");
        check(await loc("#about-last").innerText()===await loc("#updates-sessiontime").textContent(),"About and Board updates disagree");
        await escape();
        const marks=await page.evaluate(()=>{
          const style=getComputedStyle(document.documentElement),unread=getComputedStyle(document.querySelector("#unread")),mark=getComputedStyle(document.querySelector("#attention-mark"));
          return {neutral:unread.backgroundColor!==mark.backgroundColor,label:document.querySelector("#activity-button").getAttribute("aria-label"),
            needs:style.getPropertyValue("--needs").trim(),background:mark.backgroundColor,color:mark.color};
        });
        (report.bellMarks??={})[theme]=marks;
        finding(3,marks.neutral&&/^Notifications: \d[\d,]* unread, \d[\d,]* requests? waiting for you$/.test(marks.label),"Unread count is neutral; only the request mark uses Needs you color, with the full accessible count.");
        if (width===981) {
          const type=loc(`#list-pinned .card[data-id="${row(13)}"] .session-type`);
          await type.scrollIntoViewIfNeeded();
          const bounds={};
          for(const [name,node] of [["clock",type.locator(".snooze")],["cloud",type.locator(".cloud")],["request",loc("#attention-mark")]]) {
            bounds[name]=await node.boundingBox();
            check(bounds[name]!==null,`Missing ${name} mark in ${theme}`);
          }
          (report.markBounds??={})[theme]=bounds;
          const contrast=await type.evaluate(node=>{
            const canvas=document.createElement("canvas");canvas.width=canvas.height=1;
            const ctx=canvas.getContext("2d",{willReadFrequently:true});
            const rgba=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].map((v,i)=>i===3?v/255:v);};
            const blend=(a,b)=>a.slice(0,3).map((v,i)=>v*a[3]+b[i]*(1-a[3]));
            const light=c=>c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
            const ratio=n=>{
              let bg=rgba(getComputedStyle(document.documentElement).getPropertyValue("--page"));
              const parents=[];for(let p=n;p;p=p.parentElement)parents.unshift(p);
              for(const p of parents)bg=blend(rgba(getComputedStyle(p).backgroundColor),bg);
              const style=getComputedStyle(n),fg=rgba(style.color);fg[3]*=+style.opacity;
              const a=light(blend(fg,bg)),b=light(bg);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
            };
            return {clock:ratio(node.querySelector(".snooze")),cloud:ratio(node.querySelector(".cloud")),session:ratio(node),
              request:ratio(document.querySelector("#attention-mark"))};
          });
          (report.markContrast??={})[theme]=contrast;
          finding(18,Object.values(contrast).every(n=>n>=3),"Clock, cloud, session and request marks meet 3:1 from computed theme colors including opacity; exact ratios are in markContrast.");
          await shot(`marks-${theme}`);
        }
        // The browser queues the toggle event that updates aria-expanded in both directions.
        const filterState=expanded=>page.waitForFunction(value=>document.querySelector("#choose-filters").getAttribute("aria-expanded")===value,expanded,{timeout:1000});
        await click("#choose-filters");await filterState("true");
        check((await loc("#choose-filters").innerText()).trim()===""&&await loc("#choose-filters svg").count()===1,"Filters is not the icon-only button");
        check(await page.evaluate(()=>{const b=document.querySelector("#choose-filters").getBoundingClientRect(),t=document.querySelector(".board-tools").getBoundingClientRect();return t.right-b.right<2;}),"Filters is not at the right end of its row");
        {const g=await page.evaluate(()=>{const b=document.querySelector("#choose-filters").getBoundingClientRect(),p=document.querySelector("#filter-options").getBoundingClientRect();return {ok:p.top>=b.bottom-1&&p.bottom<=innerHeight,text:`button ${Math.round(b.top)}-${Math.round(b.bottom)}, panel ${Math.round(p.top)}-${Math.round(p.bottom)}, window ${innerWidth}x${innerHeight}`};});check(g.ok,`The Filters panel covers its button or leaves the window (${g.text})`);}
        await shot(`filters-${theme}-${width}`);await escape();
        await filterState("false");
        await click(`#list-pinned .card[data-id="${row(11)}"] .details-link`);await shot(`details-${theme}-${width}`);await escape();
        const repo=loc(".pull-repo").first();await page.mouse.move(2,2);await repo.focus();
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        check(await loc("#board-tooltip").isVisible()&&(await loc("#board-tooltip").innerText())==="synthetic/sample","Repository tooltip failed on keyboard focus");
        await repo.hover();check(await loc("#board-tooltip").isVisible(),"Repository tooltip failed on hover");
        const related=loc(`[data-related="${linked}"]`);await page.mouse.move(2,2);await related.focus();
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        check((await loc("#board-tooltip").innerText())===records[10].title,"Related-session tooltip failed on keyboard focus");
        await related.hover();
        finding(13,(await loc("#board-tooltip").innerText())===records[10].title,"Full repository and related-session names are available with keyboard focus and hover.");
        finding(16,await loc("#list-needs .request-kind").count()>0,"Needs you cards name the request rather than relying on color.");
        if(width===450) finding(17,await loc(`#list-pinned [data-id="${row(13)}"].card`).evaluate(n=>{
          const tag=n.querySelector(".card-tags"),title=n.querySelector(".card-top h3");
          return tag&&tag.getBoundingClientRect().top>=title.getBoundingClientRect().bottom-1;
        }),"At narrow card width, CLI Preview and Agency stay below the title as approved, not in the footer.");
        finding(19,await loc(".card .state-line time").first().getAttribute("datetime")!==null&&!(await loc(".card .state-line").first().innerText()).includes("recently"),"Last updated uses a dated time and elapsed wording, not recently.");
        check(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth && document.querySelector("#workspace").scrollWidth===document.querySelector("#workspace").clientWidth),"Horizontal overflow");
      }
    }
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    const pin=loc(`#list-pinned [data-id="${row(11)}"]`);await pin.scrollIntoViewIfNeeded();
    find(11).lane="working";const full=await update(row(11));
    const anim=n=>n.getAnimations({subtree:true}).map(a=>a.effect.getTiming().duration);
    check(full.includes(2200) && full.includes(900),`Pinned Full effect lacks ring or dot: ${full}`);
    await pin.evaluate(n=>n.getAnimations({subtree:true}).forEach(a=>a.finish()));await update();
    check(!(await pin.evaluate(anim)).includes(2200),"Unchanged read replayed the pinned effect");
    base.preferences.visualEffects="reduced";find(11).lane="done";const reduced=await update(row(11));
    check(reduced.includes(2200) && !reduced.includes(900),"Reduced pinned effect moved the dot");
    await pin.evaluate(n=>n.getAnimations({subtree:true}).forEach(a=>a.finish()));
    await page.evaluate(()=>{Object.defineProperty(document,"hidden",{configurable:true,value:true});document.dispatchEvent(new Event("visibilitychange"));});
    find(11).lane="working";await update();check(!(await pin.evaluate(anim)).includes(2200),"Hidden board drew a ring");
    await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event("visibilitychange"));});
    check((await pin.evaluate(anim)).includes(2200),"Hidden pinned change did not replay");
    await pin.evaluate(n=>n.getAnimations({subtree:true}).forEach(a=>a.finish()));await update();check(!(await pin.evaluate(anim)).includes(2200),"Hidden change replayed twice");
    // Keep four cards inside the viewport on both sides of the sort, with no user-driven rearrangement.
    base.cards=records.slice(40,44).map((_,i)=>Object.assign(find(40+i),{lane:"working",lastActivityAt:now+i+1,lastUpdatedAt:now+i+1,sessionKind:"workspace",executionLocation:"local",remote:false}));
    base.readyPulls={items:[],notices:[]};base.pinned=[];base.preferences.visualEffects="full";await update();
    await loc("#list-working article").first().scrollIntoViewIfNeeded();
    const moving=()=>loc("#list-working article").evaluateAll(nodes=>nodes.filter(n=>n.getAnimations().some(a=>a.effect.getTiming().duration===350)).map(n=>n.dataset.id));
    for (let i=0;i<base.cards.length;i++) base.cards[i].lastUpdatedAt=now+20-i;
    await update();check((await moving()).length===4,"Four cards moving together did not all travel");
    await loc("#list-working article").evaluateAll(nodes=>nodes.forEach(n=>n.getAnimations().forEach(a=>a.finish())));await update();
    check(!(await moving()).length,"An unchanged refresh replayed the four flights");
    finding(12,true,"All four simultaneous cards travel for 350ms; unchanged reads do not replay; Full, Reduced and hidden pinned replay all passed.");
    base.cards=base.cards.slice(0,3);
    const first=base.cards[0], second=base.cards[1];
    base.pinned=[first.id]; await update();
    const count=async selector=>Number(await loc(selector).textContent());
    check(await count("[data-filter=all] b")===3 && await count("[data-filter=working] b")===3 && await count("[data-toggle=working] b")===3 &&
      await loc("#list-working article").count()===3 && await loc("#list-pinned article").count()===1,"A Working pin changed the session totals or hid its Working card");
    const ordinary=`#list-working [data-id="${first.id}"]`, shortcut=`#list-pinned [data-id="${first.id}"]`;
    for (const selector of [ordinary,shortcut]) {
      await loc(`${selector} .details-link`).press("Enter"); await loc("#detail[open] [data-cmd=pin][aria-pressed=true]").waitFor();
      await escape(); await page.waitForFunction(s=>document.activeElement===document.querySelector(`${s} .details-link`),selector);
    }
    const scroll=()=>loc("#workspace").evaluate(n=>n.scrollTop);
    const afterDetailsUpdate=async (opener,change,target)=>{
      await loc(opener).press("Enter");
      await loc(`#detail[open] #detail-content[data-id="${first.id}"]`).waitFor();
      change(); await update();
      const before=await scroll();
      await close();
      const after=await scroll();
      check(await loc(target).evaluate(n=>n===document.activeElement && n.matches(":focus-visible")) && Math.abs(after-before)<2,
        `Closing Details from ${opener} missed ${target} or scrolled from ${before} to ${after}`);
    };
    const actions=first.actions;
    for (const selector of [ordinary,shortcut]) {
      first.actions={...actions,"open-session":false}; await update();
      await afterDetailsUpdate(`${selector} .session-title[data-cmd=details]`,()=>{first.actions["open-session"]=true;},`${selector} .session-title[data-cmd=open-session]`);
    }
    first.actions=actions;
    const readyPin={...originalPulls.items.find(p=>p.status==="ready"),sessionIds:[first.id]};
    const link=`#list-ready [data-related="${first.id}"]`;
    base.readyPulls.items=[{...readyPin,sessionIds:[first.id,second.id]}]; await update();
    await afterDetailsUpdate(link,()=>{base.readyPulls.items[0].sessionIds.reverse();},link);
    base.readyPulls.items=[readyPin]; await update();
    check(await loc(link).evaluate(n=>n===document.activeElement),"Removing the preceding link moved focus off the selected session");
    await afterDetailsUpdate(link,()=>{base.readyPulls.items=[{...readyPin,id:"c".repeat(64),number:12}];},link);
    await afterDetailsUpdate(link,()=>{base.readyPulls.items=[];},`${ordinary} .session-title`);
    const originalCost=first.cost;
    for (const [dollars,amount,digits] of [[0.416,0.41,2],[0.007,0.007,3]]) {
      first.cost={calls:2,pricedCalls:1,dollars,models:[{model:"Kit",calls:1,pricedCalls:1,dollars},{model:"Workshop",calls:1,pricedCalls:0,dollars:null}]};
      await update();
      const price=await page.evaluate(([n,d])=>new Intl.NumberFormat(undefined,{style:"currency",currency:"USD",minimumFractionDigits:d}).format(n),[amount,digits]);
      const tip=await loc(`${shortcut} .cost-chip`).getAttribute("title");
      check(tip.includes(`Total: At least ${price}\n`) && tip.includes(`Kit: ${price}\n`) && tip.includes("Workshop: Not recorded"),"Tooltip rounded a model above the partial total");
      await loc(`${ordinary} .details-link`).press("Enter"); await click("#detail .cost summary");
      check(await loc("#detail .cost summary strong").textContent()===`At least ${price}` &&
        (await loc("#detail .model-line strong").allTextContents()).join()===`${price},Not recorded`,"Details rounded a model above the partial total");
      await escape(); await page.waitForFunction(s=>document.activeElement===document.querySelector(`${s} .details-link`),ordinary);
    }
    first.cost=originalCost;
    const pull=first.pr;
    Object.assign(first,{pr:{number:10},actions:{...actions,"open-pr":true}}); await update();
    await loc(`${shortcut} .pr-link`).focus();
    Object.assign(first,{pr:pull,actions}); await update();
    check(await loc(`${shortcut} .session-title`).evaluate(n=>n===document.activeElement),"A replaced control moved focus off the shortcut");
    const goToPin=async (group,target)=>{
      if (group) await click(`[data-toggle=${group}]`);
      await page.keyboard.press("Control+k"); await loc("#palette-input").fill(first.name);
      check(await loc(`[data-palette-id="${first.id}"]`).count()===1,"Go to duplicated the pinned session");
      await loc("#palette-input").press("Enter");await loc("#detail[open]").waitFor();await escape();
      await page.waitForFunction(s=>document.activeElement===document.querySelector(s),target);
    };
    await goToPin("working",`${ordinary} .session-title`);
    await loc("#search").fill(second.name);
    await goToPin(null,"#search");
    check(await loc("#search").inputValue()===second.name && !await loc(shortcut).count(),"Go to changed the search to reveal an excluded pin");
    await loc("#search").fill("");
    Object.assign(first,{lane:"needs",question:{at:now,text:"Choose a door"}});
    await update();
    check(await loc(shortcut).getAttribute("data-mark")==="needs" && await loc("#list-needs article").count()===1 &&
      await loc("#list-needs .pin-button, #list-needs .pin-mark").count()===0 && await page.title()==="(1) Control Tower","A pinned question needs one request and only one coloured pin mark");
    await loc("[data-filter=working]").press("Enter");
    await goToPin(null,"[data-filter=working]");
    check(await loc("[data-filter=working]").getAttribute("aria-pressed")==="true" && !await loc(shortcut).count(),"Go to cleared a status filter that excluded a pin");
    await click("[data-filter=all]");
    base.pinned=[first.id,second.id];
    Object.assign(first,{lane:"done",question:null,lastUpdatedAt:now+30}); Object.assign(second,{lane:"done",lastUpdatedAt:now+40});await update();
    check(await loc("#list-pinned article").first().getAttribute("data-id")===first.id && await loc("#list-done article").first().getAttribute("data-id")===second.id,"Pinned order overrode Finished order");
    const placements=()=>loc(`#groups .card[data-id="${first.id}"]`).evaluateAll(nodes=>nodes.map(n=>n.parentElement.id));
    first.lane="waiting"; await update();
    await loc(`#list-waiting [data-id="${first.id}"] .details-link`).press("Enter"); await loc("#detail[open]").waitFor();
    for (const status of ["ready","pending","stale"]) {
      base.readyPulls.items=[status==="ready"?readyPin:{...readyPin,previousStatus:"ready",status:"unconfirmed",[status]:true}]; await update();
      if (status==="ready") {
        await escape();
        await page.waitForFunction(s=>document.activeElement===document.querySelector(`${s} .session-title`),shortcut);
      }
      const places=await placements(), linkedRows=await loc(link).count();
      check(places.join()==="list-pinned" && linkedRows===1,`Expected Pinned and a ${status} row, got ${places.join()} and ${linkedRows} rows`);
      check(await loc(`${shortcut} .pr-row`).count()===Number(status==="ready") && await count("[data-toggle=ready] b")===Number(status==="ready"),`Wrong ready line or count while ${status}`);
      if (status==="ready") await goToPin("ready",link);
      Object.assign(first,{lane:"needs",question:{at:now,text:"Which door?"}});await update();
      check((await placements()).join()==="list-needs,list-pinned" && await loc(link).count()===1 &&
        await count("[data-filter=needs] b")===1 && await page.title()==="(1) Control Tower" &&
        (await loc("#activity-button").getAttribute("aria-label")).endsWith(", 1 request waiting for you") &&
        !await loc("#list-needs .pr-row").count() && await loc(`${shortcut} .pr-row`).count()===Number(status==="ready"),
        `A ${status} row hid or double-counted a pinned request or put its ready line on the wrong card`);
      if (status==="ready") await goToPin("needs",`#list-needs [data-id="${first.id}"] .session-title`);
      Object.assign(first,{lane:"done",question:null});
    }
    base.readyPulls.items=[];
    for (const group of ["snoozed","dismissed"]) {
      Object.assign(first,{hidden:true,dismissed:group==="dismissed",snoozedUntil:group==="snoozed"?now+60000:0});await update();
      await click(`[data-toggle=${group}]`);
      check((await placements()).join()===`list-${group}`,"A hidden pin appeared more than once");
    }
    Object.assign(first,{hidden:false,dismissed:false,snoozedUntil:0}); await update();
    check((await placements()).join()==="list-pinned,list-done","Restore did not bring back both placements");
    base.pinned=[]; await update();
    check((await placements()).join()==="list-done","Unpin removed the ordinary Finished card");
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:450,height:420,deviceScaleFactor:1,mobile:false});
    base.preferences.animateMoves=false;
    // A wrapping Restore footer would change the scroll offset to hold the next card still, independently of focus.
    base.cards=records.slice(40,58).map(({id,title},i)=>({...first,id,name:title,lane:"working",lastActivityAt:now+i,lastUpdatedAt:now+i,pr:null,project:"Kit"}));
    const subject=base.cards[0], workingTitle=`#list-working [data-id="${subject.id}"] .session-title`;
    const keyboardAction=async (group,cmd,target)=>{
      const control=loc(`#list-${group} [data-id="${subject.id}"] [data-cmd="${cmd}"]`);
      await control.evaluate(n=>{n.scrollIntoView({block:"center"});n.focus()});
      const before=await scroll();
      await page.keyboard.press("Enter"); await control.waitFor({state:"detached"});
      const after=await scroll();
      check(await loc(target).evaluate(n=>n===document.activeElement) && Math.abs(after-before)<2,
        `Keyboard ${cmd} missed ${target} or scrolled from ${before} to ${after}`);
    };
    // Put the session second on a shared row, above the window, so the wrong link and a scroll jump both fail.
    const shared=[base.cards[1].id,subject.id];
    subject.lane="waiting";
    base.readyPulls.items=[{...readyPin,sessionIds:shared}];
    for (const expanded of [true,false]) {
      base.pinned=shared; await update();
      await keyboardAction("pinned","pin",expanded ? `#list-ready [data-related="${subject.id}"]` : "#search");
      check(await loc("[data-toggle=ready]").getAttribute("aria-expanded")===String(expanded),"Unpin changed the Ready to merge group expansion");
      await click("[data-toggle=ready]");
    }
    subject.lane="working"; base.readyPulls.items=[]; base.pinned=[subject.id]; await update();
    await keyboardAction("pinned","pin",workingTitle);
    // Leave more snoozed cards below the control so removing it cannot shorten the page past the reading position.
    for (const c of base.cards.slice(0,6)) Object.assign(c,{hidden:true,snoozedUntil:now+60000});
    subject.lastUpdatedAt=now+50; await update();
    if (await loc("[data-toggle=snoozed]").getAttribute("aria-expanded")==="false") await click("[data-toggle=snoozed]");
    await keyboardAction("snoozed","restore",workingTitle);
    base.preferences.animateMoves=true;
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    finding(20,await loc(".tower").evaluate(n=>n.getAttribute("aria-hidden")==="true"&&!n.closest("button,a"))&&await loc("#about").count()===1,"Tower remains decorative as approved; About remains in Settings.");
    // Screenshots are allowed only when every fixture session is on the board, so restore the cards the sort check removed.
    base.cards=allCards;
    // Board updates opens a fresh page. Count the interactions on this one before Chromium discards it.
    await collect();
    await updateStates({page,cdp,base,pulls:originalPulls.items,refresh,update,check,report,shot,rawShot});
    report.checks.push({label:"Injected board: confirmed and unconfirmed pulls, host notice, ancestry and location filters, safe activity, themes at 981 and 450px, pinned Full, Reduced and one-time replay",ok:true});
  } catch (error) {
    report.injectedDiagnostics=await page.evaluate(()=>({groups:document.querySelectorAll(".group").length,pulls:document.querySelectorAll(".ready-card").length,
      count:document.querySelector("[data-filter=all] b")?.textContent,tip:document.querySelector("#board-tooltip")?.textContent,visible:document.visibilityState,
      stream:!!window.pilotStream,connection:document.querySelector("#updates-label")?.textContent}));
    report.injectedErrors=(await page.pageErrors()).map(e=>e.message);
    throw error;
  } finally {
    await page.unroute("**/api/**",route);await page.unroute(pageUrl,loadPage);await page.unroute(streamScript,loadStream);
    await cdp.send("Emulation.clearDeviceMetricsOverride");await page.reload({waitUntil:"domcontentloaded"});
  }
}
