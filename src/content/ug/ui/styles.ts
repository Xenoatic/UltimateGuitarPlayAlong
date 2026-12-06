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
.editor-canvas { display: block; flex: 1; min-height: 110px; width: 100%; cursor: pointer; touch-action: none; }
button:disabled { opacity: .45; cursor: default; }

.launcher {
  position: fixed; right: 0; top: 38%; display: flex; flex-direction: column; gap: 4px;
  pointer-events: auto;
}
.launcher button { border-radius: 6px 0 0 6px; background: #1e1f22; box-shadow: 0 2px 8px rgba(0,0,0,.35); }
.launcher button:hover { background: #2b2d31; }
.launcher select { background: #1e1f22; border-radius: 6px 0 0 6px; max-width: 120px; box-shadow: 0 2px 8px rgba(0,0,0,.35); }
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
.launcher .dot { margin-right: 5px; color: #9aa0a6; }
.launcher .dot.ok { color: #5fd38d; }
.launcher .dot.waiting { color: #9aa0a6; }
.launcher .dot.warn { color: #f0c060; }
.launcher .dot.failed { color: #ff6b6b; }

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
