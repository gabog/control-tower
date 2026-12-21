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
  report.scroll={tolerance:TOLERANCE,rows:[]};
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
    }
    for (const r of report.scroll.rows) {
      check(r.moved<TOLERANCE,`The card being read moved ${r.moved}px (${r.scenario}, ${r.effects}, ${r.width}x${r.height})`);
      check(r.focusKept,`Keyboard focus left the card being read (${r.effects}, ${r.width}x${r.height})`);
    }
    report.checks?.push({label:`Card being read stays within ${TOLERANCE}px while cards move: ${scenarios.length} changes, Full and Reduced, 1200 and 450px`,ok:true});
  } finally {
    await page.unroute("**/api/**",route);await page.unroute(pageUrl,loadPage);await page.unroute(streamScript,loadStream);
    await cdp.send("Emulation.clearDeviceMetricsOverride");await page.reload({waitUntil:"domcontentloaded"});
  }
}
