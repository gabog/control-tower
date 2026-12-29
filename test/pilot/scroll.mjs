// Keep the card being read in place as other cards move, including a pinned session's status card. See docs/ux/motion.md.
// Feeds the real renderer a known long board through the same stream stub as the injected-board checks.
export const TOLERANCE = 2;
const sizes = [[1200, 800], [450, 660]], mixedSize = [900, 800];

export async function scrollChecks({page,cdp,shot,check,report}) {
  const base = await page.evaluate(async()=> (await fetch("api/board")).json()), now = Date.now();
  const lanes = ["working","done","waiting"], cards = base.cards, pinned = [cards[1].id,cards[4].id,cards[7].id,cards[10].id];
  const messages = cards.map(c => ({lastText:c.lastText, reason:c.reason}));
  const reset = () => cards.forEach((c,i)=>Object.assign(c,{...messages[i],lane:lanes[i%3],lastActivityAt:now-i*60000,lastUpdatedAt:now-i*60000,hidden:false,dismissed:false,
    question:null,permission:null,executionLocation:"local",remote:false,pr:null}));
  reset();
  Object.assign(base,{view:null,pinned,readyPulls:{items:[],notices:[]},loading:false});
  Object.assign(base.preferences,{visualEffects:"full",animateMoves:true});
  const pageUrl=page.url(), streamScript=new URL("pilot-events.js",pageUrl).href;
  const loadPage=async r=>{const response=await r.fetch();
    return r.fulfill({response,body:(await response.text()).replace('<script type="module"','<script src="pilot-events.js"></script><script type="module"')});};
  const loadStream=r=>r.fulfill({contentType:"text/javascript",body:"window.EventSource=class extends EventTarget{constructor(){super();window.pilotStream=this}};"});
  let holdPreference;
  const preferenceSave = request => new URL(request.url()).pathname.endsWith("/api/preferences") && request.method()==="POST";
  const route=async r=>{
    const path=new URL(r.request().url()).pathname.split("/api/").pop(), input=r.request().method()==="POST" ? r.request().postDataJSON() : null;
    if(path==="board") return r.fulfill({json:base});
    if(path==="preferences" && holdPreference) await holdPreference;
    if(path==="view") base.view=input; else if(path==="preferences") Object.assign(base.preferences,input); else return r.continue();
    base.generatedAt++; return r.fulfill({json:base});
  };
  const whileSaving = async run => {
    let release, response;
    holdPreference = new Promise(resolve => { release = resolve; });
    try {
      await Promise.all([page.waitForRequest(preferenceSave), page.evaluate(() => {
        const alerts = document.querySelector("#finishedAlerts");
        alerts.checked = !alerts.checked;
        alerts.dispatchEvent(new Event("change"));
      })]);
      response = page.waitForResponse(reply => preferenceSave(reply.request()));
      return await run();
    } finally {
      holdPreference = null;
      release();
      if (response) {
        const reply = await response;
        check(reply.ok() && !(await reply.finished()), "The held preference save failed");
        await frames();
      }
    }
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
    {name:"above the reading card while Settings is open",read:"done",settings:true,change:()=>top(ids("done").at(-3))},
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
    {name:"same-group reorder while a preference save is pending",pending:true},
    {name:"same-group reorder received while hidden",hidden:true},
  ];
  const mixedScenarios=[
    {name:"mixed-height reorder beside a visible heading",atBottom:false},
    {name:"mixed-height reorder shortens the board at its end",atBottom:true},
  ];
  report.scroll={tolerance:TOLERANCE,rows:[],headingRows:[]};
  await page.route(pageUrl,loadPage);await page.route(streamScript,loadStream);await page.route("**/api/**",route);
  try {
    await page.reload({waitUntil:"domcontentloaded"});await page.waitForFunction(()=>!!window.pilotStream);await update();
    await page.locator("#list-done .card").first().waitFor();
    for (const effects of ["full","reduced"]) for (const [width,height] of [...sizes,mixedSize]) {
      const mixed = width === mixedSize[0], group = mixed ? "waiting" : "done";
      await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
      for (const s of mixed ? [] : scenarios) {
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
        if(s.settings) await page.locator("#settings-button").press("Enter");
        s.change(picked);
        if(s.twice){await send();s.twice();}
        await update();
        if(s.settings){
          const first=await page.locator("#list-done .card").first().getAttribute("data-id");
          check(await page.locator("#workspace").isHidden()&&first===ids("done")[0].id,"The hidden board missed the live reorder");
          await page.locator("#settings [data-close-settings]:visible").press("Enter");
        }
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
      for (const s of mixed ? mixedScenarios : headingScenarios) {
        reset();base.pinned=[...pinned];base.preferences.visualEffects=effects;
        if (mixed) {
          ids(group).forEach((card, i) => {
            if (i < 4) {
              card.lastText = i % 2 ? "" : "This fictional session has a longer update that wraps across two lines on the Windows board. ".repeat(3);
              card.reason = "";
            } else if (s.atBottom) card.lane = "quiet";
          });
        }
        await update();await settle();
        await page.mouse.move(2,2);
        const heading = page.locator(`[data-group="${group}"] .group-head`), list = page.locator(`#list-${group}`);
        await heading.evaluate((node, {atTop,atBottom,edge}) => {
          const pane = document.querySelector("#workspace"), rect = node.getBoundingClientRect();
          const distance = edge === "clipped" ? 8 - rect.height : edge === "above" ? -8 - rect.height : 75;
          pane.scrollTop = atTop ? 0 : atBottom ? pane.scrollHeight : pane.scrollTop + rect.top - pane.getBoundingClientRect().top - distance;
        }, s);
        await frames();
        const reader = list.locator(".card").nth(1), readerId = await reader.getAttribute("data-id");
        if (s.focus) await reader.locator("h3 button").evaluate(node => node.focus({preventScroll:true}));
        else if (!s.atTop) {
          const box = await reader.locator(".card-status").boundingBox();
          check(box && box.y + box.height / 2 >= 0 && box.y + box.height / 2 < height, `The pointer target is out of view for ${s.name}`);
          // Move only the pointer: Playwright's hover can scroll a clipped ancestor into view first.
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForFunction(({id, group}) => {
            const hovered = document.querySelector(`#list-${group} .card[data-id="${id}"]:hover`);
            return hovered && hovered.getAnimations().every(animation => animation.playState !== "running");
          }, {id:readerId,group});
        }
        await frames();
        if (mixed && effects==="full" && !s.atBottom) await shot("scroll-waiting-mixed-before");
        const moving = ids(s.joins ? "working" : group).at(mixed ? 2 : -3);
        if (s.joins) moving.lane = "done";
        top(moving);
        base.generatedAt++;
        const sampleReorder = () => page.evaluate(({id, board, group, hidden}) => {
          const pane = document.querySelector("#workspace"), toolbar = document.querySelector(".topbar");
          const heading = document.querySelector(`[data-group="${group}"] .group-head`);
          const waitingHeading = document.querySelector('[data-group="waiting"] .group-head');
          const list = document.querySelector(`#list-${group}`), reader = list.querySelector(`[data-id="${id}"]`);
          const layoutTop = node => {
            let top = 0;
            for (; node; node = node.offsetParent) top += node.offsetTop;
            return top;
          };
          const measure = () => {
            const box = pane.getBoundingClientRect(), bar = toolbar.getBoundingClientRect(), head = heading.getBoundingClientRect();
            return {scroll:pane.scrollTop, maxScroll:pane.scrollHeight-pane.clientHeight, listHeight:list.offsetHeight,
              heading:head.top-bar.top, waiting:waitingHeading.getBoundingClientRect().top-bar.top,
              visible:head.bottom>box.top && head.top<box.bottom, clipped:head.top<box.top,
              // Layout positions exclude the card's intentional hover lift and glide.
              reader:layoutTop(reader)-layoutTop(toolbar)-pane.scrollTop,
              first:list.firstElementChild?.dataset.id, focused:reader.contains(document.activeElement)};
          };
          const before = measure(), samples = [], columns = getComputedStyle(list).gridTemplateColumns.split(/\s+/).length;
          if (hidden) {
            Object.defineProperty(document,"hidden",{configurable:true,value:true});
            document.dispatchEvent(new Event("visibilitychange"));
          }
          // Dispatch first so the board's draw runs before the first sampled frame.
          let firstWhileHidden;
          try {
            window.pilotStream.dispatchEvent(new MessageEvent("board",{data:JSON.stringify(board)}));
            if (hidden) firstWhileHidden = list.firstElementChild?.dataset.id;
          } finally {
            if (hidden) {
              delete document.hidden;
              document.dispatchEvent(new Event("visibilitychange"));
            }
          }
          const deadline = performance.now() + 900;
          return new Promise((resolve,reject) => {
            const sample = now => {
              try {
                samples.push(measure());
                if (now < deadline) requestAnimationFrame(sample);
                else resolve({before,samples,columns,firstWhileHidden});
              } catch (error) { reject(error); }
            };
            requestAnimationFrame(sample);
          });
        }, {id:readerId,board:base,group,hidden:Boolean(s.hidden)});
        const {before,samples,columns,firstWhileHidden} = s.pending ? await whileSaving(sampleReorder) : await sampleReorder();
        const headingExpected = s.edge === "above" ? !before.visible && before.clipped : before.visible && before.clipped === (s.edge === "clipped");
        check(s.atTop ? before.scroll === 0 : before.scroll > 0 && headingExpected,
          `Wrong starting scroll for ${s.name}: scroll ${before.scroll}, heading ${before.heading}, visible ${before.visible}, clipped ${before.clipped}`);
        check(!s.focus || before.focused, `Could not focus the reading card for ${s.name}`);
        check(!s.hidden || firstWhileHidden===before.first, `The cards reordered while hidden (${s.name})`);
        check(before.first !== moving.id, `Card already first before ${s.name}`);
        const soon = samples[1] ?? samples[0], after = samples.at(-1);
        check(!mixed || (columns===2 && after.listHeight<before.listHeight), `The mixed-height cards did not form two shorter rows (${s.name})`);
        check(!s.atBottom || (Math.abs(before.scroll-before.maxScroll)<TOLERANCE && after.maxScroll<before.scroll), `The old scroll offset is still reachable (${s.name})`);
        const offset = key => Math.max(...samples.map(frame => Math.abs(frame[key]-before[key])));
        const moved = s.atBottom ? Math.max(...samples.map(frame=>Math.abs(frame.scroll-Math.min(before.scroll,frame.maxScroll))))
          : s.focus || s.joins || s.edge === "above" ? offset("reader") : Math.max(offset("heading"),offset("scroll"),width===1200 ? offset("waiting") : 0);
        report.scroll.headingRows.push({scenario:s.name,effects,width,height,before,soon,after,
          reordered:after.first===moving.id,focusKept:!s.focus || after.focused,atTop:Boolean(s.atTop),stayedAtTop:samples.every(frame=>frame.scroll===0),
          sampledFrames:samples.length,moved});
        if (mixed && effects==="full" && !s.atBottom) await shot("scroll-waiting-mixed-after");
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
      if (r.atTop) check(r.stayedAtTop,`The board left the top (${context})`);
    }
    report.checks?.push({label:`Card being read stays within ${TOLERANCE}px while cards move: ${scenarios.length} changes, Full and Reduced, 1200 and 450px`,ok:true});
    report.checks?.push({label:`Reorders at the top, near a heading and at the end preserve the reading position: ${report.scroll.headingRows.length} cases`,ok:true});
  } finally {
    await page.unroute("**/api/**",route);await page.unroute(pageUrl,loadPage);await page.unroute(streamScript,loadStream);
    await cdp.send("Emulation.clearDeviceMetricsOverride");await page.reload({waitUntil:"domcontentloaded"});
  }
}
