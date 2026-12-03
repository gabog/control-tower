"""Builds the 0.1.6 item 10 baseline report (HTML with embedded SVG charts, plus JSON) from raw/<arm>.json.

Usage: python report.py <baseline folder>. Reads raw/*.json and optional notes.json ({"suggestions": [...], "notes": [...]}).
"""
import base64
import html
import json
import sys
from pathlib import Path

IDLE = ["visible-focused", "visible-unfocused", "minimized", "closed-to-tray"]
NAMES = {"visible-focused": "Visible, focused", "visible-unfocused": "Visible, not focused", "minimized": "Minimized",
         "closed-to-tray": "Closed to tray"}
CASES = {"scroll": "Scroll", "titleSearch": "Title search", "messageSearch": "Message search", "updateBurst": "Update burst",
         "repeatedWork": "Repeated work"}
CPU_LIMIT, MEM_LIMIT, PAUSE_MS = 1.0, 5.0, 50
COVERAGE_MIN = 0.95
LIGHT = {"bg": "#ffffff", "ink": "#242424", "muted": "#616161", "line": "#d1d1d1", "off": "#8a8886", "on": "#0F548C", "blank": "#c8c6c4"}


def esc(v):
    return html.escape(str(v))


def num(v, digits=2):
    return "Not available" if v is None else f"{v:.{digits}f}"


def pauses(case):
    return sum(1 for d in (case or {}).get("longTasks", []) if d > PAUSE_MS)


def trial(off, on):
    """Budget for one paired trial. CPU uses the average over the four idle states; memory is checked in every state."""
    rows, cpu_d, mem_ok = [], [], True
    for s in IDLE:
        a, b = off["states"].get(s), on["states"].get(s)
        if not a or not b:
            rows.append({"state": s, "missing": True}); mem_ok = False; continue
        dc = b["cpuOneProcessorPercent"] - a["cpuOneProcessorPercent"]
        dm = None if a["privateMiB"] is None or b["privateMiB"] is None else b["privateMiB"] - a["privateMiB"]
        cpu_d.append(dc)
        mem_ok = mem_ok and dm is not None and dm <= MEM_LIMIT
        rows.append({"state": s, "cpuOff": a["cpuOneProcessorPercent"], "cpuOn": b["cpuOneProcessorPercent"], "cpuDelta": dc,
                     "memOff": a["privateMiB"], "memOn": b["privateMiB"], "memDelta": dm,
                     "coverageOff": a["stateCorrectFraction"], "coverageOn": b["stateCorrectFraction"],
                     "secondsOff": a["seconds"], "secondsOn": b["seconds"], "sleepSuspected": a["possibleSleep"] or b["possibleSleep"]})
    avg = sum(cpu_d) / len(cpu_d) if len(cpu_d) == len(IDLE) else None
    cases = []
    for k in CASES:
        ca, cb = off.get("active", {}).get("cases", {}).get(k), on.get("active", {}).get("cases", {}).get(k)
        if not ca or not cb:
            cases.append({"case": k, "missing": True}); continue
        new = pauses(cb) - pauses(ca)
        scroll = (cb.get("over50ms", 0) - ca.get("over50ms", 0)) if k == "scroll" else 0
        cases.append({"case": k, "pausesOff": pauses(ca), "pausesOn": pauses(cb), "longestOff": max(ca.get("longTasks") or [0]),
                      "longestOn": max(cb.get("longTasks") or [0]), "scrollOver50Off": ca.get("over50ms"), "scrollOver50On": cb.get("over50ms"),
                      "extraPauses": new, "extraScrollFrames": scroll})
    # A new pause counts when the on arm has at least two more pauses over 50 ms than off in one case, so a single
    # scheduling blip on a shared machine does not decide the result, while a pause that repeats does.
    pause_ok = all(c.get("missing") is None and c["extraPauses"] < 2 and c["extraScrollFrames"] < 2 for c in cases)
    # A pair only compares like with like when both arms really held the window state for almost every sample.
    cov_ok = all(not r.get("missing") and min(r["coverageOff"], r["coverageOn"]) >= COVERAGE_MIN for r in rows)
    return {"rows": rows, "cpuAverageDelta": avg, "cpuPass": avg is not None and avg <= CPU_LIMIT, "memoryPass": mem_ok,
            "pausePass": pause_ok, "coverageOk": cov_ok, "cases": cases,
            "pass": avg is not None and avg <= CPU_LIMIT and mem_ok and pause_ok and cov_ok}


def bars(title, groups, series, unit, limit=None):
    """Grouped bar chart as SVG; groups is a list of labels, series a list of (name, colour, values)."""
    w, h, left, top, bottom = 760, 300, 60, 36, 60
    vals = [v for _, _, vs in series for v in vs if v is not None]
    top_v = max(vals + [limit or 0, 1e-9]) * 1.15
    gw = (w - left - 20) / max(1, len(groups)); bw = gw * .8 / len(series)
    y = lambda v: top + (h - top - bottom) * (1 - v / top_v)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="Segoe UI,Arial,sans-serif">',
           f'<rect width="{w}" height="{h}" fill="{LIGHT["bg"]}"/>',
           f'<text x="{left}" y="20" font-size="14" font-weight="600" fill="{LIGHT["ink"]}">{esc(title)}</text>']
    for i in range(5):
        v = top_v * i / 4
        out.append(f'<line x1="{left}" x2="{w - 20}" y1="{y(v):.1f}" y2="{y(v):.1f}" stroke="{LIGHT["line"]}" stroke-width="1"/>')
        out.append(f'<text x="{left - 6}" y="{y(v) + 4:.1f}" font-size="11" text-anchor="end" fill="{LIGHT["muted"]}">{v:.1f}</text>')
    for gi, g in enumerate(groups):
        x0 = left + gi * gw + gw * .1
        for si, (_, colour, vs) in enumerate(series):
            v = vs[gi]
            if v is None:
                continue
            x = x0 + si * bw
            out.append(f'<rect x="{x:.1f}" y="{y(max(v, 0)):.1f}" width="{bw - 2:.1f}" height="{y(0) - y(max(v, 0)):.1f}" fill="{colour}"/>')
        out.append(f'<text x="{x0 + gw * .4:.1f}" y="{h - bottom + 16}" font-size="11" text-anchor="middle" fill="{LIGHT["ink"]}">{esc(g)}</text>')
    if limit is not None:
        out.append(f'<line x1="{left}" x2="{w - 20}" y1="{y(limit):.1f}" y2="{y(limit):.1f}" stroke="#c50f1f" stroke-dasharray="5 4"/>')
    lx = left
    for name, colour, _ in series:
        out.append(f'<rect x="{lx}" y="{h - 22}" width="12" height="12" fill="{colour}"/><text x="{lx + 16}" y="{h - 12}" font-size="12" fill="{LIGHT["ink"]}">{esc(name)}</text>')
        lx += 16 + 8 * len(name) + 24
    out.append(f'<text x="{w - 20}" y="20" font-size="11" text-anchor="end" fill="{LIGHT["muted"]}">{esc(unit)}</text></svg>')
    svg = "".join(out)
    return f'<img alt="{esc(title)}" src="data:image/svg+xml;base64,{base64.b64encode(svg.encode()).decode()}" style="max-width:100%;border:1px solid #d1d1d1;border-radius:6px;margin:8px 0">'


def costs(records):
    """Total measured time per operation over every collector record in the on arms, largest first."""
    total = {}
    for r in records:
        for k, h in (r.get("ops") or {}).items():
            t = total.setdefault(k, {"count": 0, "totalMs": 0.0, "max": 0.0, "failures": 0})
            t["count"] += h.get("count", 0); t["totalMs"] += h.get("totalMs", 0); t["failures"] += h.get("failures", 0)
            t["max"] = max(t["max"], h.get("max") or 0)
    return sorted(({"op": k, **v} for k, v in total.items()), key=lambda r: -r["totalMs"])


def main(folder):
    folder = Path(folder)
    arms = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in sorted((folder / "raw").glob("*.json"))}
    notes = json.loads((folder / "notes.json").read_text(encoding="utf-8")) if (folder / "notes.json").is_file() else {}
    failed = {k: v["failed"] for k, v in arms.items() if v.get("failed")}
    trials = {}
    for n in (1, 2, 3):
        off, on = arms.get(f"t{n}-off"), arms.get(f"t{n}-on")
        trials[n] = trial(off, on) if off and on and not off.get("failed") and not on.get("failed") else {"missing": True}
    blank = arms.get("blank") if arms.get("blank") and not arms["blank"].get("failed") else None
    records = [r for k, a in arms.items() if k.endswith("-on") and not a.get("failed") for r in a.get("collectorRecords", [])]
    dominant = costs(records)
    ctx = next((a["context"] for a in arms.values() if a.get("context")), {})
    data = {"schema": 1, "build": "0.1.6 (package version 0.1.5, unreleased tree)", "context": ctx, "limits": {"cpuPercentagePoints": CPU_LIMIT,
            "privateMiB": MEM_LIMIT, "pauseMs": PAUSE_MS}, "trials": trials, "failedArms": failed,
            "blank": {s: {k: v for k, v in blank["states"][s].items() if k != "raw"} for s in blank["states"]} if blank else None,
            "startup": {k: a.get("startup") for k, a in arms.items()}, "active": {k: a.get("active") for k, a in arms.items()},
            "window": next((a["active"]["window"] for a in arms.values() if a.get("active", {}).get("window")), None),
            "collector": {k: {"records": len(a.get("collectorRecords", [])), "bytes": a.get("collectorBytes")} for k, a in arms.items() if not a.get("failed")},
            "dominantCosts": dominant[:15], "notes": notes}
    (folder / "baseline-0.1.6.json").write_text(json.dumps(data, indent=1), encoding="utf-8")

    ok = [n for n, t in trials.items() if not t.get("missing")]
    td = 'style="border:1px solid #d1d1d1;padding:6px 8px;text-align:left;vertical-align:top"'
    th = 'style="border:1px solid #d1d1d1;padding:6px 8px;text-align:left;background:#f5f5f5"'
    table = lambda head, rows: (f'<table style="border-collapse:collapse;margin:8px 0;font-size:13px"><tr>{"".join(f"<th {th}>{esc(h)}</th>" for h in head)}</tr>'
                                + "".join("<tr>" + "".join(f"<td {td}>{c}</td>" for c in r) + "</tr>" for r in rows) + "</table>")
    verdict = lambda b: '<b style="color:#0e700e">Pass</b>' if b else '<b style="color:#c50f1f">Fail</b>'
    parts = ['<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Control Tower 0.1.6 performance baseline</title></head>',
             '<body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.45;color:#242424;max-width:1150px;margin:24px auto;padding:0 16px">',
             '<div style="border:1px solid #d1d1d1;border-radius:6px;padding:20px">',
             '<h1 style="color:#0F548C;margin-top:0">Control Tower 0.1.6 performance baseline</h1>',
             f'<p style="color:#616161">Three paired trials with recording off and on, plus a blank Electron window, on the same synthetic workload of {esc(ctx.get("fixtureSessions"))} sessions and the same computer. '
             'Each idle window state had a 60 second warmup and five measured minutes. Disposable profiles only; no real sessions were read.</p>']
    parts.append('<h2 style="color:#1f1f1f">Summary</h2>')
    rows = []
    for n in (1, 2, 3):
        t = trials[n]
        if t.get("missing"):
            rows.append([f"Trial {n}", "Not measured", "", "", ""]); continue
        worst = max((r["memDelta"] for r in t["rows"] if r.get("memDelta") is not None), default=None)
        rows.append([f"Trial {n}", f'{verdict(t["cpuPass"])}: {num(t["cpuAverageDelta"])} points', f'{verdict(t["memoryPass"])}: largest {num(worst, 1)} MiB',
                     verdict(t["pausePass"]), verdict(t["pass"]) + ("" if t["coverageOk"] else f": a window state was held for under {COVERAGE_MIN:.0%} of samples")])
    parts.append(table(["Trial", f"Average idle processor, on minus off (limit {CPU_LIMIT} point)", f"Private memory, on minus off, each state (limit {MEM_LIMIT} MiB)",
                        f"New repeatable pause over {PAUSE_MS} ms", "Result"], rows))
    if failed:
        parts.append('<div style="border-left:4px solid #c50f1f;background:#fde7e9;padding:8px 12px">Runs that did not finish: ' +
                     esc("; ".join(f"{k}: {v}" for k, v in failed.items())) + '</div>')

    parts.append('<h2 style="color:#1f1f1f">Idle window states</h2>')
    for n in ok:
        t = trials[n]
        g = [NAMES[r["state"]] for r in t["rows"] if not r.get("missing")]
        rr = [r for r in t["rows"] if not r.get("missing")]
        series_cpu = [("Recording off", LIGHT["off"], [r["cpuOff"] for r in rr]), ("Recording on", LIGHT["on"], [r["cpuOn"] for r in rr])]
        series_mem = [("Recording off", LIGHT["off"], [r["memOff"] for r in rr]), ("Recording on", LIGHT["on"], [r["memOn"] for r in rr])]
        if blank:
            series_cpu.append(("Blank Electron", LIGHT["blank"], [blank["states"].get(s, {}).get("cpuOneProcessorPercent") for s in IDLE if s in [r["state"] for r in rr]]))
            series_mem.append(("Blank Electron", LIGHT["blank"], [blank["states"].get(s, {}).get("privateMiB") for s in IDLE if s in [r["state"] for r in rr]]))
        parts.append(f'<h3>Trial {n}</h3>')
        parts.append(bars(f"Trial {n}: processor use, percent of one logical processor", g, series_cpu, "percent"))
        parts.append(bars(f"Trial {n}: private memory, all Control Tower processes", g, series_mem, "MiB"))
        parts.append(table(["Window state", "Processor off / on / difference (points)", "Private memory off / on / difference (MiB)", "Samples in the right state, off / on", "Measured seconds, off / on"],
                           [[NAMES[r["state"]], f'{num(r["cpuOff"])} / {num(r["cpuOn"])} / {num(r["cpuDelta"])}',
                             f'{num(r["memOff"], 1)} / {num(r["memOn"], 1)} / {num(r["memDelta"], 1)}',
                             f'{r["coverageOff"]:.0%} / {r["coverageOn"]:.0%}', f'{r["secondsOff"]:.0f} / {r["secondsOn"]:.0f}' + (" (a gap over 15 s was seen)" if r["sleepSuspected"] else "")]
                            for r in rr]))
    parts.append('<h2 style="color:#1f1f1f">Startup and active work</h2>')
    st = []
    for k, a in arms.items():
        s = a.get("startup") or {}
        if a.get("failed") or not s:
            continue
        st.append([esc(k), num(s.get("windowSeconds")), num(s.get("boardReadySeconds")) + (" (upper bound)" if s.get("boardReadyIsUpperBound") else "")])
    parts.append(table(["Run", "Window shown (s)", "Board ready (s)"], st))
    ac = []
    for k, a in arms.items():
        c = (a.get("active") or {}).get("cases")
        if not c:
            continue
        ac.append([esc(k), f'{num(c["scroll"]["frames"]["p95"], 1)} ms p95, {c["scroll"]["over50ms"]} frames over 50 ms',
                   f'{num(c["titleSearch"]["ms"]["p50"], 0)} ms typical, {num(c["titleSearch"]["ms"]["max"], 0)} ms longest',
                   f'{num(c["messageSearch"]["ms"]["p50"], 0)} ms typical', f'{num(c["updateBurst"]["drawnMs"], 0)} ms for {c["updateBurst"]["sessions"]} sessions',
                   f'{num(c["repeatedWork"]["ms"]["p50"], 0)} ms per round; first {num(c["repeatedWork"]["firstMs"], 0)}, last {num(c["repeatedWork"]["lastMs"], 0)}; board heap {num(c["repeatedWork"]["rendererHeapMiB"]["first"], 1)} to {num(c["repeatedWork"]["rendererHeapMiB"]["last"], 1)} MiB'])
    parts.append(table(["Run", "Scroll (frame gap)", "Title search", "Message search", "Update burst", "Repeated work (20 rounds)"], ac))
    for n in ok:
        parts.append(f'<h3>Trial {n}: pauses over {PAUSE_MS} ms during active work</h3>')
        parts.append(table(["Case", "Pauses off / on", "Longest off / on (ms)", "Scroll frames over 50 ms off / on"],
                           [[CASES[c["case"]], f'{c["pausesOff"]} / {c["pausesOn"]}', f'{c["longestOff"]:.0f} / {c["longestOn"]:.0f}',
                             f'{c["scrollOver50Off"]} / {c["scrollOver50On"]}' if c["case"] == "scroll" else ""] for c in trials[n]["cases"] if not c.get("missing")]))
    parts.append('<h2 style="color:#1f1f1f">Dominant measured costs</h2><p>Total time per operation, from the collector\'s own records in the three recording-on runs.</p>')
    parts.append(table(["Operation", "Runs", "Total (ms)", "Longest (ms)", "Failed"],
                       [[esc(d["op"]), d["count"], f'{d["totalMs"]:.0f}', f'{d["max"]:.0f}', d["failures"]] for d in dominant[:15]]))
    parts.append('<h2 style="color:#1f1f1f">Context</h2>')
    win = data["window"] or {}
    parts.append(table(["Item", "Value"], [[esc(k), esc(v)] for k, v in ctx.items()] + [["Board window (CSS pixels, scale)", esc(f'{win.get("width")} x {win.get("height")} at {win.get("scale")}')]]))
    for title, key in (("Suggestions for later versions", "suggestions"), ("Measurement method and checks", "notes")):
        if notes.get(key):
            parts.append(f'<h2 style="color:#1f1f1f">{title}</h2><ul>' + "".join(f"<li>{esc(s)}</li>" for s in notes[key]) + "</ul>")
    parts.append('<p style="border-top:1px solid #e0e0e0;padding-top:8px;color:#616161">Raw data: baseline-0.1.6.json and raw\\*.json next to this file.</p></div></body></html>')
    (folder / "baseline-0.1.6.html").write_text("".join(parts), encoding="utf-8")
    print(json.dumps({n: (t.get("pass") if not t.get("missing") else None) for n, t in trials.items()}))


if __name__ == "__main__":
    main(sys.argv[1])
