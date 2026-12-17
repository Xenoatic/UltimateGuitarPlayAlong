// Styles for everything inside the extension's shadow root (UG's CSS can't reach in).
export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
/* The hidden attribute must win over display rules like .row { display: flex }. */
[hidden] { display: none !important; }
.root {
  position: fixed; inset: 0; pointer-events: none; z-index: 2147483000;
  font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #e8e8e8;
}
.root.dragging { user-select: none; }
.root.dragging iframe { pointer-events: none; }

button {
  font: inherit; color: inherit; background: #3a3b40; border: 1px solid #4a4b52;
  border-radius: 4px; padding: 3px 8px; cursor: pointer;
}
button:hover { background: #46474e; }
button.on { background: #2f6f4f; border-color: #3f8f66; }
input[type=text], input[type=number] {
  font: inherit; color: inherit; background: #111214; border: 1px solid #4a4b52;
  border-radius: 4px; padding: 3px 6px;
}
input[type=range] { flex: 1; min-width: 140px; }
select {
  font: inherit; color: inherit; background: #111214; border: 1px solid #4a4b52;
  border-radius: 4px; padding: 2px 4px;
}
.flags .row { padding: 2px 8px; font-size: 12px; }
.lyr-body { padding: 0 6px 6px; }
.lyr-top { display: flex; align-items: center; justify-content: space-between; min-height: 24px; }
.lyr-top button { padding: 0 6px; background: transparent; border-color: transparent; color: #9aa0a6; }
.lyr-section { padding: 2px 8px 0; font-size: 11px; font-weight: 700; color: #9aa0a6; text-transform: uppercase; letter-spacing: .04em; }
.lyr-line { padding: 2px 8px; font-weight: 600; line-height: 1.25; color: #e8e8e8; min-height: 1.25em; }
.lyr-line .lyr-sung { color: #ffd54a; }
.lyr-line .lyr-rest { color: #6f737a; }
.lyr-fill { margin: 2px 8px 4px; height: 3px; border-radius: 2px; background: linear-gradient(90deg, #ffd54a calc(var(--p, 0) * 100%), #3a3b40 0); }
.lyr-next { padding: 2px 8px 6px; color: #8d9198; line-height: 1.25; min-height: 1.25em; }
.editor-canvas:focus { outline: none; }
.editor-canvas { display: block; flex: 1; min-height: 110px; width: 100%; cursor: pointer; touch-action: none; }
button:disabled { opacity: .45; cursor: default; }

/* The player panel (right edge). */
.panel { position: fixed; right: 0; top: 30%; pointer-events: none; display: flex; flex-direction: row; align-items: flex-start; gap: 6px; }
.panel > * { pointer-events: auto; }
.pside { display: flex; flex-direction: column; align-items: stretch; gap: 4px; }
.pside button {
  border-radius: 6px 0 0 6px; border-right: 0; background: #1e1f22; box-shadow: 0 2px 8px rgba(0,0,0,.35);
  text-align: left; white-space: nowrap;
}
.pside button:hover { background: #2b2d31; }
.pside button.on { background: #2b2d31; border-color: #5a5d66; }
.pside button.warn { background: #5a3f12; border-color: #a8741f; color: #ffe2a8; }
.pside .dot { margin-right: 2px; font-size: 9px; }
.pbody {
  width: 272px; background: #1b1c1f; border: 1px solid #34363c; border-radius: 12px;
  box-shadow: 0 10px 30px rgba(0,0,0,.45); padding: 10px 12px 10px; display: flex; flex-direction: column; gap: 6px;
}
.phead { display: flex; align-items: center; gap: 8px; }
.phead b { font-size: 14px; letter-spacing: .01em; }
.pdots { flex: 1; display: flex; gap: 2px; font-size: 10px; }
.pdots .dot { margin: 0; }
.pmin { background: transparent; border-color: transparent; color: #9aa0a6; padding: 0 6px; font-size: 16px; line-height: 16px; }
.pmin:hover { background: #2b2d31; }
.psong { font-weight: 600; color: #f2f2f2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pnote { font-size: 11.5px; color: #8d9198; line-height: 1.35; }
.pnote:empty { display: none; }
.psub { margin-top: 6px; font-size: 10.5px; font-weight: 700; color: #8d9198; text-transform: uppercase; letter-spacing: .06em; }
.pgrid { display: grid; grid-template-columns: 52px 1fr auto; gap: 6px 8px; align-items: center; margin-top: 4px; }
.prow { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.prow.tight { gap: 4px; flex-wrap: nowrap; }
.prow.tight button { padding: 3px 6px; font-variant-numeric: tabular-nums; }
.prow select { flex: 1; }
.pbody button { background: #2a2c31; border-color: #3a3c43; border-radius: 6px; }
.pbody button:hover { background: #34363d; }
.pbody .switch { justify-self: start; min-width: 52px; border-radius: 999px; background: #3a3c43; color: #c9ccd1; }
.pbody .switch.on { background: #2f7a52; border-color: #3f9a69; color: #fff; }
.pbody .plink { background: transparent; border-color: transparent; color: #b9bdc4; text-align: left; padding: 3px 0; }
.pbody .plink:hover { background: transparent; color: #fff; }
.pmore { display: flex; flex-direction: column; gap: 6px; padding: 2px 0 4px 10px; border-left: 2px solid #2b2d31; }
label { cursor: pointer; user-select: none; }

.win {
  position: fixed; pointer-events: auto; display: flex; flex-direction: column;
  background: #1e1f22; border: 1px solid #3a3b40; border-radius: 8px;
  box-shadow: 0 8px 28px rgba(0,0,0,.45); overflow: hidden;
}
.win[hidden] { display: none; }
.titlebar {
  display: flex; align-items: center; gap: 6px; padding: 4px 6px 4px 10px;
  background: #2b2d31; cursor: move; user-select: none; touch-action: none;
}
.titlebar .title { flex: 1; font-weight: 600; font-size: 12px; }
.titlebar button { padding: 0 7px; line-height: 18px; }
.body { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
.win.minimized .body, .win.minimized .resize { display: none; }
.resize {
  position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; cursor: nwse-resize; touch-action: none;
  background: linear-gradient(135deg, transparent 55%, #777 55%, #777 62%, transparent 62%,
    transparent 72%, #777 72%, #777 79%, transparent 79%);
}

.row { display: flex; gap: 6px; align-items: center; padding: 6px 8px; flex-wrap: wrap; }
.grow { flex: 1; min-width: 0; }
.k { color: #9a9a9a; }
.player { flex: 1; min-height: 120px; background: #000; position: relative; }
.player iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
.status { padding: 4px 8px; font-size: 12px; color: #b5b5b5; border-top: 1px solid #2b2d31; }
.status.ok { color: #8fd19e; }
.status.warn { color: #f0c060; }
.status.err { color: #ff7b7b; }
.grid {
  display: grid; grid-template-columns: auto 1fr auto 1fr; gap: 2px 10px; padding: 4px 8px;
  font-variant-numeric: tabular-nums;
}
.dot { margin-right: 5px; color: #9aa0a6; }
.dot.ok { color: #5fd38d; }
.dot.waiting { color: #6f737a; }
.dot.warn { color: #f0c060; }
.dot.failed { color: #ff6b6b; }
.strip { display: flex; flex-wrap: wrap; gap: 4px 14px; padding: 6px 8px 4px; font-size: 12px; border-bottom: 1px solid #2b2d31; }
.strip .chip { display: flex; align-items: center; gap: 5px; }
.strip .chip b { font-weight: 600; color: #e8e8e8; }
.strip .chip span { color: #b5b5b5; }
.strip button { padding: 1px 6px; font-size: 11px; }
.row.summary { padding: 3px 8px; flex-wrap: nowrap; border-top: 1px solid #2b2d31; }
.row.summary .status { border-top: 0; padding: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row.summary button { padding: 1px 6px; font-size: 11px; flex: none; }
.details { border-top: 1px solid #2b2d31; }

.layers { padding: 6px 8px 2px; font-size: 12px; }
.layer { padding: 1px 0; color: #cfcfcf; }
.layer .icon { display: inline-block; width: 16px; font-weight: 700; }
.layer.ok .icon { color: #5fd38d; }
.layer.waiting .icon { color: #9aa0a6; }
.layer.warn .icon { color: #f0c060; }
.layer.failed .icon { color: #ff6b6b; }
.bigbar { padding: 6px 8px; font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
.grid2 {
  display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; padding: 2px 8px 6px;
  font-size: 12px; font-variant-numeric: tabular-nums;
}
.section {
  padding: 6px 8px 0; font-size: 11px; font-weight: 700; color: #9aa0a6;
  text-transform: uppercase; letter-spacing: .04em; border-top: 1px solid #2b2d31; margin-top: 4px;
}
.hint { padding: 4px 8px; font-size: 12px; color: #9aa0a6; }
.hint:empty { display: none; }
.steps { margin: 4px 10px 10px 28px; padding: 0; font-size: 12px; color: #cfcfcf; }
.steps li { margin: 3px 0; }
.taps {
  padding: 2px 8px 8px; font: 12px/1.45 ui-monospace, Consolas, monospace; color: #cfcfcf; white-space: pre;
}
`;
