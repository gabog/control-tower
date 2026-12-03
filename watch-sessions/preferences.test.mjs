import test from "node:test";
import assert from "node:assert/strict";
import { preferences, emptyView, updatePreferences, checkedView, snoozeDeadline } from "./preferences.mjs";

test("timing, alert and motion choices keep unrelated preferences", () => {
    const chosen = updatePreferences(preferences, { archiveDays:null, finishedHours:0, snoozeHours:0.25, needsSound:"none", animateMoves:false });
    assert.deepEqual(chosen, { ...preferences, archiveDays:null, finishedHours:0, snoozeHours:0.25, needsSound:"none", animateMoves:false });
    assert.equal(updatePreferences(chosen,{archiveDays:1.75}).archiveDays,1.75);
    for (const bad of [null, [], {archiveDays:-1},{snoozeHours:0},{quitOnClose:1},{flag:true},{finishedSound:"elsewhere:file.wav"},{needsSound:"windows:../file.wav"}])
        assert.throws(() => updatePreferences(preferences,bad));
});
test("session sources and visual effects take only their own values", () => {
    assert.deepEqual([preferences.appSessions, preferences.cliSessions, preferences.visualEffects], [true, false, "windows"]);
    for (const value of ["windows", "full", "reduced"]) assert.equal(updatePreferences(preferences, { visualEffects: value }).visualEffects, value);
    assert.deepEqual(updatePreferences(preferences, { appSessions: false, cliSessions: true }), { ...preferences, appSessions: false, cliSessions: true });
    for (const bad of [{ visualEffects: "other" }, { visualEffects: true }, { appSessions: 1 }, { cliSessions: "on" }])
        assert.throws(() => updatePreferences(preferences, bad));
});
test("performance recording is on by default and takes only a true or false choice", () => {
    assert.equal(preferences.recordPerformance, true);
    assert.deepEqual(updatePreferences(preferences, { recordPerformance: false }), { ...preferences, recordPerformance: false });
    for (const bad of [{ recordPerformance: 0 }, { recordPerformance: "off" }, { recordPerformance: null }]) assert.throws(() => updatePreferences(preferences, bad));
});
test("view restores individual location choices, query and folds and rejects invalid stored filters", () => {
    const v = { status:"needs", query:"Plan?", wide:true, withPr:true, chats:true, locations:["Location A","Location A"], folds:{working:false}, searchFolds:{needs:true} };
    assert.deepEqual(checkedView(v),{ ...v, projects:[], locations:["Location A"] });
    assert.deepEqual(checkedView({projects:["A","B","A"],folds:{ready:true}}).projects,["A","B"]);
    assert.deepEqual(checkedView({}),emptyView);
    for (const bad of [null,[],{unknown:true},{locations:"one"},{locations:[""]},{projects:[3]},{projects:"A"},{wide:1},{status:"other"},{query:"a".repeat(513)},{folds:{needs:2}},{searchFolds:{other:true}}])
        assert.throws(() => checkedView(bad));
});
test("notification retention accepts whole days from 1 to 365",()=>{
    assert.equal(preferences.notificationDays,7);
    for(const value of [1,2,3,7,30,365])assert.equal(updatePreferences(preferences,{notificationDays:value}).notificationDays,value);
    for(const value of [0,7.5,366,"7",null,true])assert.throws(()=>updatePreferences(preferences,{notificationDays:value}));
});
test("Snooze lasts the saved hours, or until the next local midnight for Until tomorrow",()=>{
    assert.equal(updatePreferences(preferences,{snoozeHours:"tomorrow"}).snoozeHours,"tomorrow");
    for(const bad of ["today",0,-1])assert.throws(()=>updatePreferences(preferences,{snoozeHours:bad}));
    const now=new Date(2026,11,3,15,20).getTime();
    assert.equal(snoozeDeadline(0.25,now),now+900000);
    assert.equal(snoozeDeadline(4,now),now+4*3600000);
    assert.equal(snoozeDeadline("tomorrow",now),new Date(2026,11,4).getTime());
    assert.equal(snoozeDeadline("tomorrow",new Date(2026,11,3,23,59).getTime()),new Date(2026,11,4).getTime());
});
