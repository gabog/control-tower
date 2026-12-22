// Keep the card being read in place as other cards move, including a pinned session's status card. See docs/ux/motion.md.
// Feeds the real renderer a known long board through the same stream stub as the injected-board checks.
export const TOLERANCE = 2;
const sizes = [[1200, 800], [450, 660]];

export async function scrollChecks({page,cdp,shot,check,report}) {
  const base = await page.evaluate(async()=> (await fetch("api/board")).json()), now = Date.now();
  const lanes = ["working","done","waiting"], cards = base.cards, pinned = [cards[1].id,cards[4].id,cards[7].id,cards[10].id];
  const reset = () => cards.forEach((c,i)=>Object.assign(c,{lane:lanes[i%3],lastActivityAt:now-i*60000,lastUpdatedAt:now-i*60000,hidden:false,dismissed:false,
    question:null,permission:null,executionLocation:"local",remote:false,pr:null}));
  reset();
  Object.assign(base,{view:null,pinned,readyPulls:{items:[],notices:[]},loading:false});
  Object.assign(base.preferences,{visualEffects:"full",animateMoves:true});
  const pageUrl=page.url(), streamScript=new URL("pilot-events.js",pageUrl).href;
  const loadPage=async r=>{const response=await r.fetch();
    return r.fulfill({response,body:(await response.text()).replace('<script type="module"','<script src="pilot-events.js"></script><script type="module"')});};
  const loadStream=r=>r.fulfill({contentType:"text/javascript",body:"window.EventSource=class extends EventTarget{constructor(){super();window.pilotStream=this}};"});
  const route=async r=>{
    const path=new URL(r.request().url()).pathname.split("/api/").pop(), input=r.request().method()==="POST" ? r.request().postDataJSON() : null;
    if(path==="board") return r.fulfill({json:base});
    if(path==="view") base.view=input; else if(path==="preferences") Object.assign(base.preferences,input); else return r.continue();
    base.generatedAt++; return r.fulfill({json:base});
  };
  const frames=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const send=()=>{base.generatedAt++;return page.evaluate(b=>window.pilotStream.dispatchEvent(new MessageEvent("board",{data:JSON.stringify(b)})),base);};
  const update=async()=>{await send();await frames();};
  const settle=()=>page.evaluate(()=>document.getAnimations().forEach(a=>a.finish())).then(frames);
  const ids=lane=>cards.map((c,i)=>[c,i]).filter(([c])=>c.lane===lane && !pinned.includes(c.id)).sort((a,b)=>b[0].lastActivityAt-a[0].lastActivityAt).map(([c])=>c);
  let tick=0;
  const top=c=>{tick++;c.lastActivityAt=c.lastUpdatedAt=now+tick*1000;};
  // Each change names the group whose middle is read; the reader is the card there nearest the middle of the window.
  const scenarios=[
    {name:"within another group",read:"done",change:()=>top(ids("working").at(-8))},
    {name:"within the read group",read:"done",change:()=>top(ids("done").at(-3))},
    {name:"between groups",read:"done",change:()=>{const c=ids("working").at(-5);c.lane="done";top(c);}},
    {name:"pinned card changes lane",read:"done",change:()=>{cards.find(c=>c.id===pinned[1]).lane="working";}},
    {name:"several cards at once",read:"done",change:()=>{const a=ids("working").at(-4),b=ids("done").at(-2);a.lane="done";top(a);b.lane="waiting";top(b);top(ids("waiting").at(-6));}},
    {name:"two updates in one frame",read:"done",twice:()=>top(ids("done").at(-4)),change:()=>{const c=ids("working").at(-3);c.lane="done";top(c);}},
    {name:"top card in the window moves away",read:"done",change:({first})=>{const c=cards.find(c=>c.id===first);check(!!c,"No card at the top of the window to move");top(c);}},
    {name:"keyboard focus",read:"waiting",focus:true,change:()=>{top(ids("working").at(-3));top(ids("done").at(-3));}},
    {name:"pointer on the card",read:"waiting",hover:true,change:()=>{top(ids("working").at(-3));top(ids("done").at(-3));}},
    {name:"card being read moves itself",read:"done",hover:true,self:true,change:({reader})=>top(cards.find(c=>c.id===reader))},
  ];
  const headingScenarios=[
    {name:"same-group reorder beside a visible heading"},
    {name:"same-group reorder beside a partly visible heading",edge:"clipped"},
    {name:"reading card when its heading is just above the window",edge:"above"},
    {name:"same-group reorder at the top",atTop:true},
    {name:"keyboard reader beside a visible heading",focus:true},
    {name:"card joins the read group beside a visible heading",joins:true},
  ];
  report.scroll={tolerance:TOLERANCE,rows:[],headingRows:[]};
  await page.route(pageUrl,loadPage);await page.route(streamScript,loadStream);await page.route("**/api/**",route);
  try {
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForFunction(()=>!!window.pilotStream);await update();
    await page.locator("#list-done .card").first().waitFor();
    for (const effects of ["full","reduced"]) for (const [width,height] of sizes) {
      await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
      for (const s of scenarios) {
        reset();base.pinned=[...pinned];base.preferences.visualEffects=effects;await update();await settle();
        await page.mouse.move(2,2);
        const picked=await page.evaluate(group=>{
          const pane=document.querySelector("#workspace"),list=document.querySelector(`#list-${group}`),box=pane.getBoundingClientRect(),r=list.getBoundingClientRect();
          pane.scrollTop+=r.top+r.height/2-(box.top+pane.clientHeight/2);
          const mid=box.top+pane.clientHeight/2,x=Math.min(innerWidth/2,document.querySelector("#groups").getBoundingClientRect().left+80);
          const node=[...list.children].filter(n=>n.matches(".card")).sort((a,b)=>Math.abs(a.getBoundingClientRect().top-mid)-Math.abs(b.getBoundingClientRect().top-mid))[0];
          // The card the 0.1.5 anchor used: the first card fully in the window, in the first column.
          const first=[...document.querySelectorAll("#groups .card")].find(n=>{const c=n.getBoundingClientRect();return c.left<=x && c.right>=x && c.top>=box.top-1 && n!==node;});
          return {reader:node.dataset.id,prev:node.previousElementSibling?.dataset.id,first:first?.dataset.id};
        },s.read);
        const reader=s.self ? picked.prev : picked.reader;
        await frames();
        const card=page.locator(`#list-${s.read} .card[data-id="${picked.reader}"]`);
        if(s.focus) await card.locator("h3 button").focus();
        if(s.hover){await card.locator(".card-status").hover();await page.waitForTimeout(400);}
        const measure=()=>page.evaluate(id=>{
          const pane=document.querySelector("#workspace"),node=document.querySelector(`#groups .card[data-id="${id}"]:not(#list-pinned *)`);
          const columns=Object.fromEntries(["pinned","working","done","waiting"].map(g=>{const list=document.querySelector(`#list-${g}`),mid=pane.getBoundingClientRect().top+pane.clientHeight/2;
            const near=[...list?.children||[]].filter(n=>n.matches(".card")).sort((a,b)=>Math.abs(a.getBoundingClientRect().top-mid)-Math.abs(b.getBoundingClientRect().top-mid))[0];
            return [g,near?{id:near.dataset.id,top:Math.round(near.getBoundingClientRect().top*10)/10}:null];}));
          return {top:node.getBoundingClientRect().top,scrollTop:pane.scrollTop,focusInReader:node.contains(document.activeElement),columns};
        },reader);
        const before=await measure();
        s.change(picked);
        if(s.twice){await send();s.twice();}
        await update();
        const soon=await measure();
        await page.waitForTimeout(900);
        const after=await measure();
        const moved=Math.max(Math.abs(soon.top-before.top),Math.abs(after.top-before.top));
        report.scroll.rows.push({effects,width,height,scenario:s.name,reader,anchorBefore:picked.first,moved:Math.round(moved*10)/10,
          scrollBefore:before.scrollTop,scrollSoon:soon.scrollTop,scrollAfter:after.scrollTop,topBefore:before.top,topSoon:soon.top,topAfter:after.top,
          focusKept:!s.focus || after.focusInReader,columnsBefore:before.columns,columnsAfter:after.columns});
        if(s.name==="keyboard focus") await shot(`scroll-${effects}-${width}`);
        await page.locator("body").evaluate(()=>document.activeElement?.blur());
      }
      for (const s of headingScenarios) {
        reset();base.pinned=[...pinned];base.preferences.visualEffects=effects;await update();await settle();
        await page.mouse.move(2,2);
        const heading = page.locator('[data-group="done"] .group-head'), list = page.locator("#list-done");
        await heading.evaluate((node, {atTop,edge}) => {
          const pane = document.querySelector("#workspace"), rect = node.getBoundingClientRect();
          const distance = edge === "clipped" ? 8 - rect.height : edge === "above" ? -8 - rect.height : 75;
          pane.scrollTop = atTop ? 0 : pane.scrollTop + rect.top - pane.getBoundingClientRect().top - distance;
        }, s);
        await frames();
        const reader = list.locator(".card").nth(1), readerId = await reader.getAttribute("data-id");
        if (s.focus) await reader.locator("h3 button").evaluate(node => node.focus({preventScroll:true}));
        else if (!s.atTop) {
          const box = await reader.locator(".card-status").boundingBox();
          check(box && box.y + box.height / 2 >= 0 && box.y + box.height / 2 < height, `The pointer target is out of view for ${s.name}`);
          // Move only the pointer: Playwright's hover can scroll a clipped ancestor into view first.
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForFunction(id => {
            const hovered = document.querySelector(`#list-done .card[data-id="${id}"]:hover`);
            return hovered && hovered.getAnimations().every(animation => animation.playState !== "running");
          }, readerId);
        }
        await frames();
        const measure = () => page.evaluate(id => {
          const pane = document.querySelector("#workspace"), box = pane.getBoundingClientRect();
          const toolbar = document.querySelector(".topbar").getBoundingClientRect();
          const head = document.querySelector('[data-group="done"] .group-head').getBoundingClientRect();
          const waiting = document.querySelector('[data-group="waiting"] .group-head').getBoundingClientRect();
          const list = document.querySelector("#list-done"), reader = list.querySelector(`[data-id="${id}"]`);
          return {scroll:pane.scrollTop, heading:head.top-toolbar.top, waiting:waiting.top-toolbar.top,
            visible:head.bottom>box.top && head.top<box.bottom, clipped:head.top<box.top,
            reader:reader.getBoundingClientRect().top-toolbar.top,
            first:list.firstElementChild.dataset.id, focused:reader.contains(document.activeElement)};
        }, readerId);
        const before = await measure(), moving = ids(s.joins ? "working" : "done").at(-3);
        const headingExpected = s.edge === "above" ? !before.visible && before.clipped : before.visible && before.clipped === (s.edge === "clipped");
        check(s.atTop ? before.scroll === 0 : before.scroll > 0 && headingExpected,
          `Wrong starting scroll for ${s.name}: scroll ${before.scroll}, heading ${before.heading}, visible ${before.visible}, clipped ${before.clipped}`);
        check(!s.focus || before.focused, `Could not focus the reading card for ${s.name}`);
        check(before.first !== moving.id, `Card already first before ${s.name}`);
        if (s.joins) moving.lane = "done";
        top(moving);await update();
        const soon = await measure();
        await page.waitForTimeout(900);
        const after = await measure();
        const offset = key => Math.max(Math.abs(soon[key]-before[key]),Math.abs(after[key]-before[key]));
        report.scroll.headingRows.push({scenario:s.name,effects,width,height,before,soon,after,
          reordered:after.first===moving.id,focusKept:!s.focus || after.focused,atTop:Boolean(s.atTop),
          moved:s.focus || s.joins || s.edge === "above" ? offset("reader")
            : Math.max(offset("heading"),offset("scroll"),width===1200 ? offset("waiting") : 0)});
        await page.locator("body").evaluate(()=>document.activeElement?.blur());
      }
    }
    for (const r of report.scroll.rows) {
      check(r.moved<TOLERANCE,`The card being read moved ${r.moved}px (${r.scenario}, ${r.effects}, ${r.width}x${r.height})`);
      check(r.focusKept,`Keyboard focus left the card being read (${r.effects}, ${r.width}x${r.height})`);
    }
    for (const r of report.scroll.headingRows) {
      const context = `${r.scenario}, ${r.effects}, ${r.width}x${r.height}`;
      check(r.reordered,`The cards did not reorder (${context})`);
      check(r.focusKept,`Keyboard focus left the card being read (${context})`);
      check(r.moved<TOLERANCE,`The reading position moved ${r.moved}px (${context})`);
      if (r.atTop) check(r.soon.scroll===0 && r.after.scroll===0,`The board left the top (${context})`);
    }
    report.checks?.push({label:`Card being read stays within ${TOLERANCE}px while cards move: ${scenarios.length} changes, Full and Reduced, 1200 and 450px`,ok:true});
    report.checks?.push({label:`Reorders at the top and near a heading preserve the reading position: ${headingScenarios.length} cases, Full and Reduced, 1200 and 450px`,ok:true});
  } finally {
    await page.unroute("**/api/**",route);await page.unroute(pageUrl,loadPage);await page.unroute(streamScript,loadStream);
    await cdp.send("Emulation.clearDeviceMetricsOverride");await page.reload({waitUntil:"domcontentloaded"});
  }
}
