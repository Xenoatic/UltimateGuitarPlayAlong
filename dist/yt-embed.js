"use strict";
(() => {
  // src/shared/clock.ts
  var wallNowMs = () => performance.timeOrigin + performance.now();
  var eventWallMs = (e) => performance.timeOrigin + e.timeStamp;

  // src/shared/protocol.ts
  var PROTOCOL_VERSION = 1;
  var UG_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*ultimate-guitar\.com$/;
  var MIN_RATE = 0.0625;
  var MAX_RATE = 16;

  // src/content/yt-embed/index.ts
  var parentOrigin = location.ancestorOrigins?.item(0) ?? null;
  if (window !== window.top && parentOrigin !== null && UG_ORIGIN_RE.test(parentOrigin)) {
    startBridge(parentOrigin);
  }
  function startBridge(parentOrigin2) {
    const MEDIA_EVENTS = ["play", "pause", "playing", "waiting", "seeking", "seeked", "ended", "canplay", "loadedmetadata"];
    let port = null;
    let video = null;
    let desiredRate = 1;
    let desiredPitch = true;
    let mutedBefore = null;
    let tapKeyCode = null;
    let waiting = false;
    let lastStatus = "";
    let lastError = "";
    const send = (event) => port?.postMessage(event);
    const hello = () => {
      if (!port) window.parent.postMessage({ ugpa: "hello", v: PROTOCOL_VERSION }, parentOrigin2);
    };
    hello();
    const helloTimer = window.setInterval(hello, 500);
    window.addEventListener("message", (e) => {
      if (e.source !== window.parent || e.origin !== parentOrigin2) return;
      const data = e.data;
      const newPort = e.ports[0];
      if (data?.ugpa !== "connect" || data.v !== PROTOCOL_VERSION || !newPort) return;
      port?.close();
      port = newPort;
      port.onmessage = (ev) => handle(ev.data);
      window.clearInterval(helloTimer);
      lastStatus = "";
      lastError = "";
      tick();
    });
    const onKey = (e) => {
      if (tapKeyCode === null || e.code !== tapKeyCode && e.code !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "keydown" && !e.repeat) send({ t: "key", code: e.code, wallMs: eventWallMs(e) });
    };
    for (const type of ["keydown", "keyup", "keypress"]) window.addEventListener(type, onKey, true);
    const playerEl = () => document.querySelector(".html5-video-player");
    const isAd = () => playerEl()?.classList.contains("ad-showing") ?? false;
    function applyRate() {
      if (!video || isAd()) return;
      if (video.preservesPitch !== desiredPitch) video.preservesPitch = desiredPitch;
      if (video.playbackRate !== desiredRate) video.playbackRate = desiredRate;
    }
    function onMediaEvent(e) {
      if (e.type === "waiting") waiting = true;
      if (e.type === "playing" || e.type === "canplay" || e.type === "seeked") waiting = false;
      if (e.type === "playing" || e.type === "loadedmetadata") applyRate();
      if (e.type === "seeked" && video) send({ t: "seeked", wallMs: wallNowMs(), vSec: video.currentTime });
      if (e.type === "ended") send({ t: "status", status: "ended" });
      sendSample();
    }
    function onRateChange() {
      if (!video || isAd()) return;
      if (Math.abs(video.playbackRate - desiredRate) > 1e-9) {
        send({ t: "foreignRate", rate: video.playbackRate, wallMs: wallNowMs() });
        applyRate();
      }
      sendSample();
    }
    function ensureVideo() {
      const found = document.querySelector("video.html5-main-video") ?? document.querySelector("video");
      if (found !== video) {
        if (video) {
          for (const type of MEDIA_EVENTS) video.removeEventListener(type, onMediaEvent);
          video.removeEventListener("ratechange", onRateChange);
        }
        video = found;
        if (video) {
          for (const type of MEDIA_EVENTS) video.addEventListener(type, onMediaEvent);
          video.addEventListener("ratechange", onRateChange);
          applyRate();
        }
      }
      return video;
    }
    function sendSample() {
      if (!port || !video) return;
      send({
        t: "sample",
        wallMs: wallNowMs(),
        vSec: video.currentTime,
        rate: video.playbackRate,
        paused: video.paused,
        buffering: waiting || video.seeking || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA,
        ad: isAd(),
        durationSec: Number.isFinite(video.duration) ? video.duration : null,
        preservesPitch: video.preservesPitch
      });
    }
    let captionStyle = null;
    function hideCaptions(hide) {
      if (hide && !captionStyle) {
        captionStyle = document.createElement("style");
        captionStyle.textContent = ".ytp-caption-window-container, .caption-window { display: none !important; }";
        (document.head ?? document.documentElement).append(captionStyle);
      } else if (!hide && captionStyle) {
        captionStyle.remove();
        captionStyle = null;
      }
    }
    let capture = null;
    const DEFAULT_RATE = 11025;
    function stopCapture(detail) {
      if (capture) {
        capture.node.disconnect();
        capture.src?.disconnect();
        void capture.ctx.close();
        capture = null;
      }
      send({ t: "captureState", on: false, detail });
    }
    function startCapture(targetRate) {
      if (capture) return;
      const v = ensureVideo();
      const grab = v && v.captureStream;
      if (!v || !grab) return send({ t: "captureState", on: false, detail: v ? "This browser has no video.captureStream()." : "No video element yet." });
      let stream;
      try {
        stream = grab.call(v);
      } catch (err) {
        return send({ t: "captureState", on: false, detail: `captureStream() failed: ${String(err)}` });
      }
      const ctx = new AudioContext();
      const node = ctx.createScriptProcessor(4096, 2, 1);
      const cap = { ctx, node, stream, src: null };
      capture = cap;
      const factor = Math.max(1, Math.round(ctx.sampleRate / targetRate));
      node.onaudioprocess = (e) => {
        const input = e.inputBuffer;
        const chans = Array.from({ length: input.numberOfChannels }, (_, i) => input.getChannelData(i));
        const out = new Float32Array(Math.floor(input.length / factor));
        for (let i = 0; i < out.length; i++) {
          let sum = 0;
          for (let j = i * factor; j < (i + 1) * factor; j++) for (const c of chans) sum += c[j];
          out[i] = sum / (factor * chans.length);
        }
        const vid = video;
        const event = {
          t: "audio",
          wallMs: wallNowMs(),
          vSec: vid?.currentTime ?? 0,
          rate: vid?.playbackRate ?? 1,
          paused: vid?.paused ?? true,
          ad: isAd(),
          ctxSec: e.playbackTime,
          sampleRate: ctx.sampleRate / factor,
          samples: out
        };
        port?.postMessage(event, [out.buffer]);
      };
      node.connect(ctx.destination);
      const connect = () => {
        if (cap.src || capture !== cap || stream.getAudioTracks().length === 0) return !!cap.src;
        cap.src = ctx.createMediaStreamSource(stream);
        cap.src.connect(node);
        send({ t: "captureState", on: true, detail: `capturing at ${ctx.sampleRate} Hz \u2192 ${ctx.sampleRate / factor} Hz, audio ${ctx.state}` });
        return true;
      };
      if (!connect()) stream.addEventListener("addtrack", () => connect());
      void ctx.resume().catch(() => void 0);
    }
    function handle(cmd) {
      const v = ensureVideo();
      switch (cmd.t) {
        case "play":
          if (!v || !v.currentSrc && v.readyState === HTMLMediaElement.HAVE_NOTHING) {
            window.setTimeout(() => {
              const now = ensureVideo();
              if (now && (now.currentSrc || now.readyState > HTMLMediaElement.HAVE_NOTHING)) return;
              if (!playerEl()?.classList.contains("unstarted-mode")) return;
              const button = document.querySelector(".ytp-large-play-button");
              if (button?.checkVisibility()) button.click();
              else send({ t: "error", detail: "The video didn't start: click it once to load it." });
            }, 1e3);
          } else {
            v.play().catch((err) => {
              send({ t: "error", detail: `play() was rejected: ${err instanceof Error ? err.name : String(err)}` });
            });
          }
          break;
        case "pause":
          v?.pause();
          break;
        case "seek":
          if (v) v.currentTime = Math.max(0, cmd.vSec);
          break;
        case "setRate":
          desiredRate = Math.min(MAX_RATE, Math.max(MIN_RATE, cmd.rate));
          desiredPitch = cmd.preservesPitch ?? true;
          applyRate();
          break;
        case "setVolume":
          if (v) v.volume = Math.min(1, Math.max(0, cmd.volume));
          break;
        case "setMuted":
          if (!v) break;
          if (cmd.muted) {
            mutedBefore ??= v.muted;
            v.muted = true;
          } else if (mutedBefore !== null) {
            v.muted = mutedBefore;
            mutedBefore = null;
          }
          break;
        case "config":
          tapKeyCode = cmd.tapKeyCode;
          break;
        case "captions":
          hideCaptions(cmd.hide);
          break;
        case "capture":
          if (cmd.on) startCapture(cmd.sampleRate ?? DEFAULT_RATE);
          else stopCapture("stopped");
          break;
      }
      sendSample();
    }
    function tick() {
      ensureVideo();
      if (!port) return;
      const errorEl = document.querySelector(".ytp-error");
      const errorText = errorEl?.checkVisibility() ? (errorEl.textContent ?? "").replace(/\s+/g, " ").trim() : "";
      if (errorText !== lastError) {
        lastError = errorText;
        if (errorText) send({ t: "error", detail: `YouTube: ${errorText}` });
      }
      if (video && !isAd() && Math.abs(video.playbackRate - desiredRate) > 1e-9) onRateChange();
      const status = !video ? "no-video" : isAd() ? "ad" : "ready";
      if (status !== lastStatus) {
        if (lastStatus === "ad") applyRate();
        lastStatus = status;
        send({ t: "status", status });
      }
      sendSample();
    }
    window.setInterval(tick, 50);
  }
})();
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL3NoYXJlZC9jbG9jay50cyIsICIuLi9zcmMvc2hhcmVkL3Byb3RvY29sLnRzIiwgIi4uL3NyYy9jb250ZW50L3l0LWVtYmVkL2luZGV4LnRzIl0sCiAgInNvdXJjZXNDb250ZW50IjogWyIvKipcbiAqIFdhbGwgY2xvY2sgaW4gbWlsbGlzZWNvbmRzIHNpbmNlIHRoZSBVbml4IGVwb2NoLCBoaWdoIHJlc29sdXRpb24uXG4gKiBDb21wYXJhYmxlIGFjcm9zcyBmcmFtZXMsIGluY2x1ZGluZyB0aGUgY3Jvc3Mtb3JpZ2luIFlvdVR1YmUgaWZyYW1lIChQUk9EVUNULm1kIFx1MDBBNzYuNCkuXG4gKi9cbmV4cG9ydCBjb25zdCB3YWxsTm93TXMgPSAoKTogbnVtYmVyID0+IHBlcmZvcm1hbmNlLnRpbWVPcmlnaW4gKyBwZXJmb3JtYW5jZS5ub3coKTtcblxuLyoqIEFuIGV2ZW50J3MgdGltZVN0YW1wIChyZWxhdGl2ZSB0byB0aGlzIGZyYW1lJ3MgdGltZSBvcmlnaW4pIGFzIHdhbGwtY2xvY2sgbXMuICovXG5leHBvcnQgY29uc3QgZXZlbnRXYWxsTXMgPSAoZTogRXZlbnQpOiBudW1iZXIgPT4gcGVyZm9ybWFuY2UudGltZU9yaWdpbiArIGUudGltZVN0YW1wO1xuIiwgIi8qKlxyXG4gKiBWaWRlb0JyaWRnZSBwcm90b2NvbCAoUFJPRFVDVC5tZCBcdTAwQTc3LjIpLCBzaGFyZWQgYnkgdGhlIFVHIHBhZ2UgKGNsaWVudClcclxuICogYW5kIHRoZSBzY3JpcHQgY29udHJvbGxpbmcgdGhlIFlvdVR1YmUgPHZpZGVvPiAoc2VydmVyKS5cclxuICpcclxuICogSGFuZHNoYWtlOiB0aGUgWW91VHViZSBmcmFtZSBwb3N0cyBIZWxsb01lc3NhZ2UgdG8gaXRzIHBhcmVudCB1bnRpbCB0aGUgcGFyZW50XHJcbiAqIGFuc3dlcnMgd2l0aCBDb25uZWN0TWVzc2FnZSwgd2hpY2ggdHJhbnNmZXJzIGEgTWVzc2FnZVBvcnQuIEFsbCBmdXJ0aGVyIHRyYWZmaWNcclxuICogKFZpZGVvQ29tbWFuZCBcdTIxOTIgZnJhbWUsIFZpZGVvRXZlbnQgXHUyMTkyIHBhZ2UpIGdvZXMgb3ZlciB0aGF0IHBvcnQuXHJcbiAqL1xyXG5cclxuZXhwb3J0IGNvbnN0IFBST1RPQ09MX1ZFUlNJT04gPSAxO1xyXG5cclxuZXhwb3J0IGludGVyZmFjZSBIZWxsb01lc3NhZ2Uge1xyXG4gIHVncGE6ICdoZWxsbyc7XHJcbiAgdjogbnVtYmVyO1xyXG59XHJcblxyXG5leHBvcnQgaW50ZXJmYWNlIENvbm5lY3RNZXNzYWdlIHtcclxuICB1Z3BhOiAnY29ubmVjdCc7XHJcbiAgdjogbnVtYmVyO1xyXG59XHJcblxyXG5leHBvcnQgdHlwZSBWaWRlb0NvbW1hbmQgPVxyXG4gIHwgeyB0OiAncGxheScgfVxyXG4gIHwgeyB0OiAncGF1c2UnIH1cclxuICB8IHsgdDogJ3NlZWsnOyB2U2VjOiBudW1iZXIgfVxyXG4gIC8qKiBwcmVzZXJ2ZXNQaXRjaCBkZWZhdWx0cyB0byB0cnVlIChBdXRvLW1hcCByZWNvcmRzIGF0IDJcdTAwRDcgd2l0aG91dCBpdDogcGxhaW4gcmVzYW1wbGluZyBrZWVwcyBvbnNldHMgc2hhcnApLiAqL1xyXG4gIHwgeyB0OiAnc2V0UmF0ZSc7IHJhdGU6IG51bWJlcjsgcHJlc2VydmVzUGl0Y2g/OiBib29sZWFuIH1cclxuICB8IHsgdDogJ3NldFZvbHVtZSc7IHZvbHVtZTogbnVtYmVyIH1cclxuICAvKiogTXV0ZSB0aGUgdmlkZW8gKHRydWUpLCBvciBwdXQgYmFjayBob3cgaXQgd2FzIGJlZm9yZSAoZmFsc2UpLiAqL1xyXG4gIHwgeyB0OiAnc2V0TXV0ZWQnOyBtdXRlZDogYm9vbGVhbiB9XHJcbiAgLyoqIEhpZGUgWW91VHViZSdzIG93biBjYXB0aW9ucyAod2hpbGUgdGhlIGx5cmljcyB3aW5kb3cgc2hvd3MgdGhlIHdvcmRzLCBGUi1MNSkuICovXHJcbiAgfCB7IHQ6ICdjYXB0aW9ucyc7IGhpZGU6IGJvb2xlYW4gfVxyXG4gIC8qKiB0YXBLZXlDb2RlOiBLZXlib2FyZEV2ZW50LmNvZGUgdG8gY2FwdHVyZSBhbmQgZm9yd2FyZCAoZS5nLiAnU3BhY2UnKSwgb3IgbnVsbCB0byBzdG9wLiAqL1xyXG4gIHwgeyB0OiAnY29uZmlnJzsgdGFwS2V5Q29kZTogc3RyaW5nIHwgbnVsbCB9XHJcbiAgLyoqIFJlY29yZCB0aGUgdmlkZW8ncyBzb3VuZCAoQXV0by1tYXAsIFBoYXNlIDgpOiBgYXVkaW9gIGV2ZW50cyB3aGlsZSBvbi4gKi9cclxuICAvKiogc2FtcGxlUmF0ZTogYWJvdXQgaG93IG1hbnkgc2FtcGxlcyBwZXIgc2Vjb25kIHRvIHNlbmQgKGRlZmF1bHQgfjExIGtIeikuICovXHJcbiAgfCB7IHQ6ICdjYXB0dXJlJzsgb246IGJvb2xlYW47IHNhbXBsZVJhdGU/OiBudW1iZXIgfTtcclxuXHJcbi8qKiBBIGJsb2NrIG9mIHRoZSB2aWRlbydzIHNvdW5kLCBtb25vIGFuZCBkb3duc2FtcGxlZCAoQXV0by1tYXAsIFBoYXNlIDgpLiAqL1xyXG5leHBvcnQgaW50ZXJmYWNlIFZpZGVvQXVkaW9FdmVudCB7XHJcbiAgdDogJ2F1ZGlvJztcclxuICAvKiogV2FsbCBtcyBhbmQgdmlkZW8gdGltZSB3aGVuIHRoZSBibG9jayBhcnJpdmVkIChpdHMgbGFzdCBzYW1wbGUgaXMgYSBsaXR0bGUgZWFybGllcjogY2FwdHVyZSBsYXRlbmN5KS4gKi9cclxuICB3YWxsTXM6IG51bWJlcjtcclxuICB2U2VjOiBudW1iZXI7XHJcbiAgcmF0ZTogbnVtYmVyO1xyXG4gIHBhdXNlZDogYm9vbGVhbjtcclxuICAvKiogQW4gYWQgd2FzIHNob3dpbmcgKGl0cyBzb3VuZCBpc24ndCB0aGUgc29uZykuICovXHJcbiAgYWQ6IGJvb2xlYW47XHJcbiAgLyoqIFRoZSBhdWRpbyBjbG9jayAoQXVkaW9Db250ZXh0LmN1cnJlbnRUaW1lKSBhdCB0aGUgYmxvY2sncyBzdGFydCwgaW4gc2Vjb25kcy4gKi9cclxuICBjdHhTZWM6IG51bWJlcjtcclxuICBzYW1wbGVSYXRlOiBudW1iZXI7XHJcbiAgc2FtcGxlczogRmxvYXQzMkFycmF5O1xyXG59XHJcblxyXG5leHBvcnQgaW50ZXJmYWNlIFZpZGVvU2FtcGxlRXZlbnQge1xyXG4gIHQ6ICdzYW1wbGUnO1xyXG4gIC8qKiBXYWxsLWNsb2NrIG1zIHdoZW4gdlNlYyB3YXMgcmVhZCAoc2hhcmVkL2Nsb2NrLnRzKS4gKi9cclxuICB3YWxsTXM6IG51bWJlcjtcclxuICB2U2VjOiBudW1iZXI7XHJcbiAgcmF0ZTogbnVtYmVyO1xyXG4gIHBhdXNlZDogYm9vbGVhbjtcclxuICAvKiogV2FpdGluZyBmb3IgZGF0YSBvciBzZWVraW5nLiAqL1xyXG4gIGJ1ZmZlcmluZzogYm9vbGVhbjtcclxuICBhZDogYm9vbGVhbjtcclxuICBkdXJhdGlvblNlYzogbnVtYmVyIHwgbnVsbDtcclxuICBwcmVzZXJ2ZXNQaXRjaDogYm9vbGVhbjtcclxufVxyXG5cclxuZXhwb3J0IHR5cGUgVmlkZW9FdmVudCA9XHJcbiAgfCBWaWRlb1NhbXBsZUV2ZW50XHJcbiAgfCB7IHQ6ICdzdGF0dXMnOyBzdGF0dXM6ICduby12aWRlbycgfCAncmVhZHknIHwgJ2FkJyB8ICdlbmRlZCcgfVxyXG4gIHwgeyB0OiAnZXJyb3InOyBkZXRhaWw6IHN0cmluZyB9XHJcbiAgLyoqIEEgdGFwIGtleSBwcmVzc2VkIHdoaWxlIHRoZSBZb3VUdWJlIGZyYW1lIGhhZCBmb2N1cy4gKi9cclxuICB8IHsgdDogJ2tleSc7IGNvZGU6IHN0cmluZzsgd2FsbE1zOiBudW1iZXIgfVxyXG4gIC8qKiBZb3VUdWJlIGNoYW5nZWQgdGhlIHBsYXliYWNrIHJhdGUgYmVoaW5kIG91ciBiYWNrOyBpdCBoYXMgYmVlbiByZS1hcHBsaWVkLiAqL1xyXG4gIHwgeyB0OiAnZm9yZWlnblJhdGUnOyByYXRlOiBudW1iZXI7IHdhbGxNczogbnVtYmVyIH1cclxuICB8IHsgdDogJ3NlZWtlZCc7IHdhbGxNczogbnVtYmVyOyB2U2VjOiBudW1iZXIgfVxyXG4gIHwgVmlkZW9BdWRpb0V2ZW50XHJcbiAgLyoqIEF1ZGlvIGNhcHR1cmUgc3RhcnRlZCBvciBzdG9wcGVkIChvciBmYWlsZWQ6IGBkZXRhaWxgIHNheXMgd2h5KS4gKi9cclxuICB8IHsgdDogJ2NhcHR1cmVTdGF0ZSc7IG9uOiBib29sZWFuOyBkZXRhaWw6IHN0cmluZyB9O1xyXG5cclxuZXhwb3J0IGNvbnN0IFlPVVRVQkVfT1JJR0lOUzogcmVhZG9ubHkgc3RyaW5nW10gPSBbJ2h0dHBzOi8vd3d3LnlvdXR1YmUuY29tJywgJ2h0dHBzOi8vd3d3LnlvdXR1YmUtbm9jb29raWUuY29tJ107XHJcbmV4cG9ydCBjb25zdCBpc1lvdVR1YmVPcmlnaW4gPSAob3JpZ2luOiBzdHJpbmcpOiBib29sZWFuID0+IFlPVVRVQkVfT1JJR0lOUy5pbmNsdWRlcyhvcmlnaW4pO1xyXG5cclxuLyoqIE9yaWdpbnMgdGhlIFlvdVR1YmUgZnJhbWUgc2NyaXB0IHdpbGwgdGFsayB0by4gKi9cclxuZXhwb3J0IGNvbnN0IFVHX09SSUdJTl9SRSA9IC9eaHR0cHM6XFwvXFwvKFthLXowLTktXStcXC4pKnVsdGltYXRlLWd1aXRhclxcLmNvbSQvO1xyXG5cclxuLyoqIFJhbmdlIG9mIHBsYXliYWNrIHJhdGVzIENocm9tZSBwbGF5cyB3aXRoIGF1ZGlvLiAqL1xyXG5leHBvcnQgY29uc3QgTUlOX1JBVEUgPSAwLjA2MjU7XHJcbmV4cG9ydCBjb25zdCBNQVhfUkFURSA9IDE2O1xyXG4iLCAiLy8gVmlkZW9CcmlkZ2Ugc2VydmVyIGluc2lkZSBhIHlvdXR1YmUuY29tL2VtYmVkIGlmcmFtZSAoUFJPRFVDVC5tZCBcdTAwQTc3LjIsIEQxKS5cclxuLy8gVGhlIG1hbmlmZXN0IGluamVjdHMgdGhpcyBpbnRvIGV2ZXJ5IFlvdVR1YmUgZW1iZWQgb24gZXZlcnkgc2l0ZSwgc28gaXQgc3RheXNcclxuLy8gaW5lcnQgdW5sZXNzIHRoZSBlbWJlZGRpbmcgcGFnZSBpcyBVbHRpbWF0ZSBHdWl0YXIuXHJcblxyXG5pbXBvcnQgeyBldmVudFdhbGxNcywgd2FsbE5vd01zIH0gZnJvbSAnLi4vLi4vc2hhcmVkL2Nsb2NrJztcclxuaW1wb3J0IHtcclxuICBNQVhfUkFURSxcclxuICBNSU5fUkFURSxcclxuICBQUk9UT0NPTF9WRVJTSU9OLFxyXG4gIFVHX09SSUdJTl9SRSxcclxuICB0eXBlIENvbm5lY3RNZXNzYWdlLFxyXG4gIHR5cGUgSGVsbG9NZXNzYWdlLFxyXG4gIHR5cGUgVmlkZW9Db21tYW5kLFxyXG4gIHR5cGUgVmlkZW9FdmVudCxcclxufSBmcm9tICcuLi8uLi9zaGFyZWQvcHJvdG9jb2wnO1xyXG5cclxuY29uc3QgcGFyZW50T3JpZ2luID0gbG9jYXRpb24uYW5jZXN0b3JPcmlnaW5zPy5pdGVtKDApID8/IG51bGw7XHJcbmlmICh3aW5kb3cgIT09IHdpbmRvdy50b3AgJiYgcGFyZW50T3JpZ2luICE9PSBudWxsICYmIFVHX09SSUdJTl9SRS50ZXN0KHBhcmVudE9yaWdpbikpIHtcclxuICBzdGFydEJyaWRnZShwYXJlbnRPcmlnaW4pO1xyXG59XHJcblxyXG5mdW5jdGlvbiBzdGFydEJyaWRnZShwYXJlbnRPcmlnaW46IHN0cmluZyk6IHZvaWQge1xyXG4gIGNvbnN0IE1FRElBX0VWRU5UUyA9IFsncGxheScsICdwYXVzZScsICdwbGF5aW5nJywgJ3dhaXRpbmcnLCAnc2Vla2luZycsICdzZWVrZWQnLCAnZW5kZWQnLCAnY2FucGxheScsICdsb2FkZWRtZXRhZGF0YSddO1xyXG5cclxuICBsZXQgcG9ydDogTWVzc2FnZVBvcnQgfCBudWxsID0gbnVsbDtcclxuICBsZXQgdmlkZW86IEhUTUxWaWRlb0VsZW1lbnQgfCBudWxsID0gbnVsbDtcclxuICBsZXQgZGVzaXJlZFJhdGUgPSAxO1xyXG4gIGxldCBkZXNpcmVkUGl0Y2ggPSB0cnVlO1xyXG4gIC8qKiBXaGV0aGVyIHRoZSB2aWRlbyB3YXMgbXV0ZWQgYmVmb3JlIHdlIG11dGVkIGl0IChudWxsOiB3ZSBoYXZlbid0KS4gKi9cclxuICBsZXQgbXV0ZWRCZWZvcmU6IGJvb2xlYW4gfCBudWxsID0gbnVsbDtcclxuICBsZXQgdGFwS2V5Q29kZTogc3RyaW5nIHwgbnVsbCA9IG51bGw7XHJcbiAgbGV0IHdhaXRpbmcgPSBmYWxzZTtcclxuICBsZXQgbGFzdFN0YXR1cyA9ICcnO1xyXG4gIGxldCBsYXN0RXJyb3IgPSAnJztcclxuXHJcbiAgY29uc3Qgc2VuZCA9IChldmVudDogVmlkZW9FdmVudCk6IHZvaWQgPT4gcG9ydD8ucG9zdE1lc3NhZ2UoZXZlbnQpO1xyXG5cclxuICAvLyAtLS0gSGFuZHNoYWtlOiBhbm5vdW5jZSBvdXJzZWx2ZXMgdW50aWwgdGhlIFVHIHBhZ2UgaGFuZHMgdXMgYSBNZXNzYWdlUG9ydC5cclxuICBjb25zdCBoZWxsbyA9ICgpOiB2b2lkID0+IHtcclxuICAgIGlmICghcG9ydCkgd2luZG93LnBhcmVudC5wb3N0TWVzc2FnZSh7IHVncGE6ICdoZWxsbycsIHY6IFBST1RPQ09MX1ZFUlNJT04gfSBzYXRpc2ZpZXMgSGVsbG9NZXNzYWdlLCBwYXJlbnRPcmlnaW4pO1xyXG4gIH07XHJcbiAgaGVsbG8oKTtcclxuICBjb25zdCBoZWxsb1RpbWVyID0gd2luZG93LnNldEludGVydmFsKGhlbGxvLCA1MDApO1xyXG5cclxuICB3aW5kb3cuYWRkRXZlbnRMaXN0ZW5lcignbWVzc2FnZScsIChlKSA9PiB7XHJcbiAgICBpZiAoZS5zb3VyY2UgIT09IHdpbmRvdy5wYXJlbnQgfHwgZS5vcmlnaW4gIT09IHBhcmVudE9yaWdpbikgcmV0dXJuO1xyXG4gICAgY29uc3QgZGF0YSA9IGUuZGF0YSBhcyBQYXJ0aWFsPENvbm5lY3RNZXNzYWdlPiB8IG51bGw7XHJcbiAgICBjb25zdCBuZXdQb3J0ID0gZS5wb3J0c1swXTtcclxuICAgIGlmIChkYXRhPy51Z3BhICE9PSAnY29ubmVjdCcgfHwgZGF0YS52ICE9PSBQUk9UT0NPTF9WRVJTSU9OIHx8ICFuZXdQb3J0KSByZXR1cm47XHJcbiAgICBwb3J0Py5jbG9zZSgpO1xyXG4gICAgcG9ydCA9IG5ld1BvcnQ7XHJcbiAgICBwb3J0Lm9ubWVzc2FnZSA9IChldjogTWVzc2FnZUV2ZW50PFZpZGVvQ29tbWFuZD4pID0+IGhhbmRsZShldi5kYXRhKTtcclxuICAgIHdpbmRvdy5jbGVhckludGVydmFsKGhlbGxvVGltZXIpO1xyXG4gICAgbGFzdFN0YXR1cyA9ICcnO1xyXG4gICAgbGFzdEVycm9yID0gJyc7XHJcbiAgICB0aWNrKCk7XHJcbiAgfSk7XHJcblxyXG4gIC8vIC0tLSBUYXAga2V5czogd2hpbGUgYSB0YXAga2V5IGlzIGNvbmZpZ3VyZWQsIFlvdVR1YmUgbmV2ZXIgc2VlcyBpdCAoU3BhY2Ugd291bGRcclxuICAvLyB0b2dnbGUgcGxheSk7IHRoZSBwcmVzcyBpcyBmb3J3YXJkZWQgd2l0aCBpdHMgb3duIHRpbWVzdGFtcCAoRlItVjYpLlxyXG4gIC8vIFJlZ2lzdGVyZWQgYXQgZG9jdW1lbnRfc3RhcnQsIHNvIHRoaXMgcnVucyBiZWZvcmUgWW91VHViZSdzIG93biBrZXkgaGFuZGxlcnMuXHJcbiAgLy8gRXNjYXBlIGlzIGZvcndhcmRlZCB0b28gd2hpbGUgdGFwcGluZywgc28gaXQgY2FuIGVuZCBhIHJlY29yZGluZyBmcm9tIHRoZSB2aWRlby5cclxuICBjb25zdCBvbktleSA9IChlOiBLZXlib2FyZEV2ZW50KTogdm9pZCA9PiB7XHJcbiAgICBpZiAodGFwS2V5Q29kZSA9PT0gbnVsbCB8fCAoZS5jb2RlICE9PSB0YXBLZXlDb2RlICYmIGUuY29kZSAhPT0gJ0VzY2FwZScpKSByZXR1cm47XHJcbiAgICBlLnByZXZlbnREZWZhdWx0KCk7XHJcbiAgICBlLnN0b3BJbW1lZGlhdGVQcm9wYWdhdGlvbigpO1xyXG4gICAgaWYgKGUudHlwZSA9PT0gJ2tleWRvd24nICYmICFlLnJlcGVhdCkgc2VuZCh7IHQ6ICdrZXknLCBjb2RlOiBlLmNvZGUsIHdhbGxNczogZXZlbnRXYWxsTXMoZSkgfSk7XHJcbiAgfTtcclxuICBmb3IgKGNvbnN0IHR5cGUgb2YgWydrZXlkb3duJywgJ2tleXVwJywgJ2tleXByZXNzJ10pIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKHR5cGUsIG9uS2V5IGFzIEV2ZW50TGlzdGVuZXIsIHRydWUpO1xyXG5cclxuICAvLyAtLS0gVGhlIDx2aWRlbz4gZWxlbWVudC4gWW91VHViZSBjYW4gc3dhcCBpdCAoZS5nLiBhcm91bmQgYWRzKSwgc28gcmUtZmluZCBpdCBlYWNoIHRpY2suXHJcbiAgY29uc3QgcGxheWVyRWwgPSAoKTogSFRNTEVsZW1lbnQgfCBudWxsID0+IGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KCcuaHRtbDUtdmlkZW8tcGxheWVyJyk7XHJcbiAgY29uc3QgaXNBZCA9ICgpOiBib29sZWFuID0+IHBsYXllckVsKCk/LmNsYXNzTGlzdC5jb250YWlucygnYWQtc2hvd2luZycpID8/IGZhbHNlO1xyXG5cclxuICBmdW5jdGlvbiBhcHBseVJhdGUoKTogdm9pZCB7XHJcbiAgICBpZiAoIXZpZGVvIHx8IGlzQWQoKSkgcmV0dXJuO1xyXG4gICAgaWYgKHZpZGVvLnByZXNlcnZlc1BpdGNoICE9PSBkZXNpcmVkUGl0Y2gpIHZpZGVvLnByZXNlcnZlc1BpdGNoID0gZGVzaXJlZFBpdGNoO1xyXG4gICAgaWYgKHZpZGVvLnBsYXliYWNrUmF0ZSAhPT0gZGVzaXJlZFJhdGUpIHZpZGVvLnBsYXliYWNrUmF0ZSA9IGRlc2lyZWRSYXRlO1xyXG4gIH1cclxuXHJcbiAgZnVuY3Rpb24gb25NZWRpYUV2ZW50KGU6IEV2ZW50KTogdm9pZCB7XHJcbiAgICBpZiAoZS50eXBlID09PSAnd2FpdGluZycpIHdhaXRpbmcgPSB0cnVlO1xyXG4gICAgaWYgKGUudHlwZSA9PT0gJ3BsYXlpbmcnIHx8IGUudHlwZSA9PT0gJ2NhbnBsYXknIHx8IGUudHlwZSA9PT0gJ3NlZWtlZCcpIHdhaXRpbmcgPSBmYWxzZTtcclxuICAgIGlmIChlLnR5cGUgPT09ICdwbGF5aW5nJyB8fCBlLnR5cGUgPT09ICdsb2FkZWRtZXRhZGF0YScpIGFwcGx5UmF0ZSgpO1xyXG4gICAgaWYgKGUudHlwZSA9PT0gJ3NlZWtlZCcgJiYgdmlkZW8pIHNlbmQoeyB0OiAnc2Vla2VkJywgd2FsbE1zOiB3YWxsTm93TXMoKSwgdlNlYzogdmlkZW8uY3VycmVudFRpbWUgfSk7XHJcbiAgICBpZiAoZS50eXBlID09PSAnZW5kZWQnKSBzZW5kKHsgdDogJ3N0YXR1cycsIHN0YXR1czogJ2VuZGVkJyB9KTtcclxuICAgIHNlbmRTYW1wbGUoKTtcclxuICB9XHJcblxyXG4gIGZ1bmN0aW9uIG9uUmF0ZUNoYW5nZSgpOiB2b2lkIHtcclxuICAgIGlmICghdmlkZW8gfHwgaXNBZCgpKSByZXR1cm47XHJcbiAgICBpZiAoTWF0aC5hYnModmlkZW8ucGxheWJhY2tSYXRlIC0gZGVzaXJlZFJhdGUpID4gMWUtOSkge1xyXG4gICAgICBzZW5kKHsgdDogJ2ZvcmVpZ25SYXRlJywgcmF0ZTogdmlkZW8ucGxheWJhY2tSYXRlLCB3YWxsTXM6IHdhbGxOb3dNcygpIH0pO1xyXG4gICAgICBhcHBseVJhdGUoKTtcclxuICAgIH1cclxuICAgIHNlbmRTYW1wbGUoKTtcclxuICB9XHJcblxyXG4gIGZ1bmN0aW9uIGVuc3VyZVZpZGVvKCk6IEhUTUxWaWRlb0VsZW1lbnQgfCBudWxsIHtcclxuICAgIGNvbnN0IGZvdW5kID0gZG9jdW1lbnQucXVlcnlTZWxlY3RvcjxIVE1MVmlkZW9FbGVtZW50PigndmlkZW8uaHRtbDUtbWFpbi12aWRlbycpID8/IGRvY3VtZW50LnF1ZXJ5U2VsZWN0b3IoJ3ZpZGVvJyk7XHJcbiAgICBpZiAoZm91bmQgIT09IHZpZGVvKSB7XHJcbiAgICAgIGlmICh2aWRlbykge1xyXG4gICAgICAgIGZvciAoY29uc3QgdHlwZSBvZiBNRURJQV9FVkVOVFMpIHZpZGVvLnJlbW92ZUV2ZW50TGlzdGVuZXIodHlwZSwgb25NZWRpYUV2ZW50KTtcclxuICAgICAgICB2aWRlby5yZW1vdmVFdmVudExpc3RlbmVyKCdyYXRlY2hhbmdlJywgb25SYXRlQ2hhbmdlKTtcclxuICAgICAgfVxyXG4gICAgICB2aWRlbyA9IGZvdW5kO1xyXG4gICAgICBpZiAodmlkZW8pIHtcclxuICAgICAgICBmb3IgKGNvbnN0IHR5cGUgb2YgTUVESUFfRVZFTlRTKSB2aWRlby5hZGRFdmVudExpc3RlbmVyKHR5cGUsIG9uTWVkaWFFdmVudCk7XHJcbiAgICAgICAgdmlkZW8uYWRkRXZlbnRMaXN0ZW5lcigncmF0ZWNoYW5nZScsIG9uUmF0ZUNoYW5nZSk7XHJcbiAgICAgICAgYXBwbHlSYXRlKCk7XHJcbiAgICAgIH1cclxuICAgIH1cclxuICAgIHJldHVybiB2aWRlbztcclxuICB9XHJcblxyXG4gIGZ1bmN0aW9uIHNlbmRTYW1wbGUoKTogdm9pZCB7XHJcbiAgICBpZiAoIXBvcnQgfHwgIXZpZGVvKSByZXR1cm47XHJcbiAgICBzZW5kKHtcclxuICAgICAgdDogJ3NhbXBsZScsXHJcbiAgICAgIHdhbGxNczogd2FsbE5vd01zKCksXHJcbiAgICAgIHZTZWM6IHZpZGVvLmN1cnJlbnRUaW1lLFxyXG4gICAgICByYXRlOiB2aWRlby5wbGF5YmFja1JhdGUsXHJcbiAgICAgIHBhdXNlZDogdmlkZW8ucGF1c2VkLFxyXG4gICAgICBidWZmZXJpbmc6IHdhaXRpbmcgfHwgdmlkZW8uc2Vla2luZyB8fCB2aWRlby5yZWFkeVN0YXRlIDwgSFRNTE1lZGlhRWxlbWVudC5IQVZFX0ZVVFVSRV9EQVRBLFxyXG4gICAgICBhZDogaXNBZCgpLFxyXG4gICAgICBkdXJhdGlvblNlYzogTnVtYmVyLmlzRmluaXRlKHZpZGVvLmR1cmF0aW9uKSA/IHZpZGVvLmR1cmF0aW9uIDogbnVsbCxcclxuICAgICAgcHJlc2VydmVzUGl0Y2g6IHZpZGVvLnByZXNlcnZlc1BpdGNoLFxyXG4gICAgfSk7XHJcbiAgfVxyXG5cclxuICAvLyBZb3VUdWJlJ3MgY2FwdGlvbiBvdmVybGF5OyBoaWRkZW4gd2l0aCBhIHN0eWxlIHJ1bGUsIHNvIHRoZSB2aWV3ZXIncyBjYXB0aW9uIHNldHRpbmcgaXMgdW50b3VjaGVkLlxyXG4gIGxldCBjYXB0aW9uU3R5bGU6IEhUTUxTdHlsZUVsZW1lbnQgfCBudWxsID0gbnVsbDtcclxuICBmdW5jdGlvbiBoaWRlQ2FwdGlvbnMoaGlkZTogYm9vbGVhbik6IHZvaWQge1xyXG4gICAgaWYgKGhpZGUgJiYgIWNhcHRpb25TdHlsZSkge1xyXG4gICAgICBjYXB0aW9uU3R5bGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdzdHlsZScpO1xyXG4gICAgICBjYXB0aW9uU3R5bGUudGV4dENvbnRlbnQgPSAnLnl0cC1jYXB0aW9uLXdpbmRvdy1jb250YWluZXIsIC5jYXB0aW9uLXdpbmRvdyB7IGRpc3BsYXk6IG5vbmUgIWltcG9ydGFudDsgfSc7XHJcbiAgICAgIChkb2N1bWVudC5oZWFkID8/IGRvY3VtZW50LmRvY3VtZW50RWxlbWVudCkuYXBwZW5kKGNhcHRpb25TdHlsZSk7XHJcbiAgICB9IGVsc2UgaWYgKCFoaWRlICYmIGNhcHRpb25TdHlsZSkge1xyXG4gICAgICBjYXB0aW9uU3R5bGUucmVtb3ZlKCk7XHJcbiAgICAgIGNhcHRpb25TdHlsZSA9IG51bGw7XHJcbiAgICB9XHJcbiAgfVxyXG5cclxuICAvLyAtLS0gQXVkaW8gY2FwdHVyZSAoQXV0by1tYXAsIFBoYXNlIDgpOiB0aGUgdmlkZW8ncyBzb3VuZCB0aHJvdWdoIGNhcHR1cmVTdHJlYW0sIG1vbm8sXHJcbiAgLy8gZG93bnNhbXBsZWQgdG8gYWJvdXQgMTEga0h6LCBzZW50IGluIGJsb2NrcyBvZiB+OTMgbXMgd2l0aCB0aGUgdmlkZW8gdGltZS5cclxuICBsZXQgY2FwdHVyZTogeyBjdHg6IEF1ZGlvQ29udGV4dDsgbm9kZTogU2NyaXB0UHJvY2Vzc29yTm9kZTsgc3RyZWFtOiBNZWRpYVN0cmVhbTsgc3JjOiBNZWRpYVN0cmVhbUF1ZGlvU291cmNlTm9kZSB8IG51bGwgfSB8IG51bGwgPSBudWxsO1xyXG4gIGNvbnN0IERFRkFVTFRfUkFURSA9IDExMDI1O1xyXG5cclxuICBmdW5jdGlvbiBzdG9wQ2FwdHVyZShkZXRhaWw6IHN0cmluZyk6IHZvaWQge1xyXG4gICAgaWYgKGNhcHR1cmUpIHtcclxuICAgICAgY2FwdHVyZS5ub2RlLmRpc2Nvbm5lY3QoKTtcclxuICAgICAgY2FwdHVyZS5zcmM/LmRpc2Nvbm5lY3QoKTtcclxuICAgICAgdm9pZCBjYXB0dXJlLmN0eC5jbG9zZSgpO1xyXG4gICAgICBjYXB0dXJlID0gbnVsbDtcclxuICAgIH1cclxuICAgIHNlbmQoeyB0OiAnY2FwdHVyZVN0YXRlJywgb246IGZhbHNlLCBkZXRhaWwgfSk7XHJcbiAgfVxyXG5cclxuICBmdW5jdGlvbiBzdGFydENhcHR1cmUodGFyZ2V0UmF0ZTogbnVtYmVyKTogdm9pZCB7XHJcbiAgICBpZiAoY2FwdHVyZSkgcmV0dXJuO1xyXG4gICAgY29uc3QgdiA9IGVuc3VyZVZpZGVvKCk7XHJcbiAgICBjb25zdCBncmFiID0gdiAmJiAodiBhcyBIVE1MVmlkZW9FbGVtZW50ICYgeyBjYXB0dXJlU3RyZWFtPzogKCkgPT4gTWVkaWFTdHJlYW0gfSkuY2FwdHVyZVN0cmVhbTtcclxuICAgIGlmICghdiB8fCAhZ3JhYikgcmV0dXJuIHNlbmQoeyB0OiAnY2FwdHVyZVN0YXRlJywgb246IGZhbHNlLCBkZXRhaWw6IHYgPyAnVGhpcyBicm93c2VyIGhhcyBubyB2aWRlby5jYXB0dXJlU3RyZWFtKCkuJyA6ICdObyB2aWRlbyBlbGVtZW50IHlldC4nIH0pO1xyXG4gICAgbGV0IHN0cmVhbTogTWVkaWFTdHJlYW07XHJcbiAgICB0cnkge1xyXG4gICAgICBzdHJlYW0gPSBncmFiLmNhbGwodik7XHJcbiAgICB9IGNhdGNoIChlcnIpIHtcclxuICAgICAgcmV0dXJuIHNlbmQoeyB0OiAnY2FwdHVyZVN0YXRlJywgb246IGZhbHNlLCBkZXRhaWw6IGBjYXB0dXJlU3RyZWFtKCkgZmFpbGVkOiAke1N0cmluZyhlcnIpfWAgfSk7XHJcbiAgICB9XHJcbiAgICBjb25zdCBjdHggPSBuZXcgQXVkaW9Db250ZXh0KCk7XHJcbiAgICBjb25zdCBub2RlID0gY3R4LmNyZWF0ZVNjcmlwdFByb2Nlc3Nvcig0MDk2LCAyLCAxKTtcclxuICAgIGNvbnN0IGNhcCA9IHsgY3R4LCBub2RlLCBzdHJlYW0sIHNyYzogbnVsbCBhcyBNZWRpYVN0cmVhbUF1ZGlvU291cmNlTm9kZSB8IG51bGwgfTtcclxuICAgIGNhcHR1cmUgPSBjYXA7XHJcbiAgICBjb25zdCBmYWN0b3IgPSBNYXRoLm1heCgxLCBNYXRoLnJvdW5kKGN0eC5zYW1wbGVSYXRlIC8gdGFyZ2V0UmF0ZSkpO1xyXG4gICAgbm9kZS5vbmF1ZGlvcHJvY2VzcyA9IChlKSA9PiB7XHJcbiAgICAgIGNvbnN0IGlucHV0ID0gZS5pbnB1dEJ1ZmZlcjtcclxuICAgICAgY29uc3QgY2hhbnMgPSBBcnJheS5mcm9tKHsgbGVuZ3RoOiBpbnB1dC5udW1iZXJPZkNoYW5uZWxzIH0sIChfLCBpKSA9PiBpbnB1dC5nZXRDaGFubmVsRGF0YShpKSk7XHJcbiAgICAgIGNvbnN0IG91dCA9IG5ldyBGbG9hdDMyQXJyYXkoTWF0aC5mbG9vcihpbnB1dC5sZW5ndGggLyBmYWN0b3IpKTtcclxuICAgICAgZm9yIChsZXQgaSA9IDA7IGkgPCBvdXQubGVuZ3RoOyBpKyspIHtcclxuICAgICAgICBsZXQgc3VtID0gMDtcclxuICAgICAgICBmb3IgKGxldCBqID0gaSAqIGZhY3RvcjsgaiA8IChpICsgMSkgKiBmYWN0b3I7IGorKykgZm9yIChjb25zdCBjIG9mIGNoYW5zKSBzdW0gKz0gY1tqXSE7XHJcbiAgICAgICAgb3V0W2ldID0gc3VtIC8gKGZhY3RvciAqIGNoYW5zLmxlbmd0aCk7XHJcbiAgICAgIH1cclxuICAgICAgY29uc3QgdmlkID0gdmlkZW87XHJcbiAgICAgIGNvbnN0IGV2ZW50OiBWaWRlb0V2ZW50ID0ge1xyXG4gICAgICAgIHQ6ICdhdWRpbycsIHdhbGxNczogd2FsbE5vd01zKCksIHZTZWM6IHZpZD8uY3VycmVudFRpbWUgPz8gMCwgcmF0ZTogdmlkPy5wbGF5YmFja1JhdGUgPz8gMSwgcGF1c2VkOiB2aWQ/LnBhdXNlZCA/PyB0cnVlLCBhZDogaXNBZCgpLFxyXG4gICAgICAgIGN0eFNlYzogZS5wbGF5YmFja1RpbWUsIHNhbXBsZVJhdGU6IGN0eC5zYW1wbGVSYXRlIC8gZmFjdG9yLCBzYW1wbGVzOiBvdXQsXHJcbiAgICAgIH07XHJcbiAgICAgIHBvcnQ/LnBvc3RNZXNzYWdlKGV2ZW50LCBbb3V0LmJ1ZmZlcl0pO1xyXG4gICAgfTtcclxuICAgIG5vZGUuY29ubmVjdChjdHguZGVzdGluYXRpb24pOyAvLyBhIFNjcmlwdFByb2Nlc3NvciBvbmx5IHJ1bnMgd2hlbiBjb25uZWN0ZWQgKGl0cyBvdXRwdXQgaXMgc2lsZW5jZSlcclxuICAgIC8vIFRoZSBzdHJlYW0gaGFzIGFuIGF1ZGlvIHRyYWNrIG9ubHkgb25jZSB0aGUgdmlkZW8gaGFzIHNvdW5kOiBjb25uZWN0IHdoZW4gaXQgYXBwZWFycy5cclxuICAgIGNvbnN0IGNvbm5lY3QgPSAoKTogYm9vbGVhbiA9PiB7XHJcbiAgICAgIGlmIChjYXAuc3JjIHx8IGNhcHR1cmUgIT09IGNhcCB8fCBzdHJlYW0uZ2V0QXVkaW9UcmFja3MoKS5sZW5ndGggPT09IDApIHJldHVybiAhIWNhcC5zcmM7XHJcbiAgICAgIGNhcC5zcmMgPSBjdHguY3JlYXRlTWVkaWFTdHJlYW1Tb3VyY2Uoc3RyZWFtKTtcclxuICAgICAgY2FwLnNyYy5jb25uZWN0KG5vZGUpO1xyXG4gICAgICBzZW5kKHsgdDogJ2NhcHR1cmVTdGF0ZScsIG9uOiB0cnVlLCBkZXRhaWw6IGBjYXB0dXJpbmcgYXQgJHtjdHguc2FtcGxlUmF0ZX0gSHogXHUyMTkyICR7Y3R4LnNhbXBsZVJhdGUgLyBmYWN0b3J9IEh6LCBhdWRpbyAke2N0eC5zdGF0ZX1gIH0pO1xyXG4gICAgICByZXR1cm4gdHJ1ZTtcclxuICAgIH07XHJcbiAgICBpZiAoIWNvbm5lY3QoKSkgc3RyZWFtLmFkZEV2ZW50TGlzdGVuZXIoJ2FkZHRyYWNrJywgKCkgPT4gY29ubmVjdCgpKTtcclxuICAgIHZvaWQgY3R4LnJlc3VtZSgpLmNhdGNoKCgpID0+IHVuZGVmaW5lZCk7XHJcbiAgfVxyXG5cclxuICBmdW5jdGlvbiBoYW5kbGUoY21kOiBWaWRlb0NvbW1hbmQpOiB2b2lkIHtcclxuICAgIGNvbnN0IHYgPSBlbnN1cmVWaWRlbygpO1xyXG4gICAgc3dpdGNoIChjbWQudCkge1xyXG4gICAgICBjYXNlICdwbGF5JzpcclxuICAgICAgICBpZiAoIXYgfHwgKCF2LmN1cnJlbnRTcmMgJiYgdi5yZWFkeVN0YXRlID09PSBIVE1MTWVkaWFFbGVtZW50LkhBVkVfTk9USElORykpIHtcclxuICAgICAgICAgIC8vIEJlZm9yZSB0aGUgZmlyc3QgcGxheSB0aGUgZW1iZWQgaGFzbid0IGF0dGFjaGVkIGEgc291cmNlIHlldC4gVGhlIHBhZ2UgYXNrcyBZb3VUdWJlJ3NcclxuICAgICAgICAgIC8vIHBsYXllciB0byBzdGFydCAoSUZyYW1lIEFQSSk7IGlmIHRoYXQgaGFzbid0IHdvcmtlZCB3aXRoaW4gYSBzZWNvbmQsIHByZXNzIFlvdVR1YmUnc1xyXG4gICAgICAgICAgLy8gYmlnIHN0YXJ0IGJ1dHRvbiAob25seSB0aGF0IG9uZTogdGhlIGNvbnRyb2wtYmFyIGJ1dHRvbiB0b2dnbGVzLCBhbmQgY291bGQgcGF1c2UgaXQpLlxyXG4gICAgICAgICAgd2luZG93LnNldFRpbWVvdXQoKCkgPT4ge1xyXG4gICAgICAgICAgICBjb25zdCBub3cgPSBlbnN1cmVWaWRlbygpO1xyXG4gICAgICAgICAgICBpZiAobm93ICYmIChub3cuY3VycmVudFNyYyB8fCBub3cucmVhZHlTdGF0ZSA+IEhUTUxNZWRpYUVsZW1lbnQuSEFWRV9OT1RISU5HKSkgcmV0dXJuO1xyXG4gICAgICAgICAgICAvLyBPbmx5IHdoaWxlIFlvdVR1YmUgc3RpbGwgc2hvd3MgaXRzIHN0YXJ0IHNjcmVlbjogb25jZSBpdCBpcyBsb2FkaW5nLCBhIGNsaWNrIHdvdWxkIHBhdXNlIGl0LlxyXG4gICAgICAgICAgICBpZiAoIXBsYXllckVsKCk/LmNsYXNzTGlzdC5jb250YWlucygndW5zdGFydGVkLW1vZGUnKSkgcmV0dXJuO1xyXG4gICAgICAgICAgICBjb25zdCBidXR0b24gPSBkb2N1bWVudC5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PignLnl0cC1sYXJnZS1wbGF5LWJ1dHRvbicpO1xyXG4gICAgICAgICAgICBpZiAoYnV0dG9uPy5jaGVja1Zpc2liaWxpdHkoKSkgYnV0dG9uLmNsaWNrKCk7XHJcbiAgICAgICAgICAgIGVsc2Ugc2VuZCh7IHQ6ICdlcnJvcicsIGRldGFpbDogXCJUaGUgdmlkZW8gZGlkbid0IHN0YXJ0OiBjbGljayBpdCBvbmNlIHRvIGxvYWQgaXQuXCIgfSk7XHJcbiAgICAgICAgICB9LCAxMDAwKTtcclxuICAgICAgICB9IGVsc2Uge1xyXG4gICAgICAgICAgdi5wbGF5KCkuY2F0Y2goKGVycjogdW5rbm93bikgPT4ge1xyXG4gICAgICAgICAgICBzZW5kKHsgdDogJ2Vycm9yJywgZGV0YWlsOiBgcGxheSgpIHdhcyByZWplY3RlZDogJHtlcnIgaW5zdGFuY2VvZiBFcnJvciA/IGVyci5uYW1lIDogU3RyaW5nKGVycil9YCB9KTtcclxuICAgICAgICAgIH0pO1xyXG4gICAgICAgIH1cclxuICAgICAgICBicmVhaztcclxuICAgICAgY2FzZSAncGF1c2UnOlxyXG4gICAgICAgIHY/LnBhdXNlKCk7XHJcbiAgICAgICAgYnJlYWs7XHJcbiAgICAgIGNhc2UgJ3NlZWsnOlxyXG4gICAgICAgIGlmICh2KSB2LmN1cnJlbnRUaW1lID0gTWF0aC5tYXgoMCwgY21kLnZTZWMpO1xyXG4gICAgICAgIGJyZWFrO1xyXG4gICAgICBjYXNlICdzZXRSYXRlJzpcclxuICAgICAgICBkZXNpcmVkUmF0ZSA9IE1hdGgubWluKE1BWF9SQVRFLCBNYXRoLm1heChNSU5fUkFURSwgY21kLnJhdGUpKTtcclxuICAgICAgICBkZXNpcmVkUGl0Y2ggPSBjbWQucHJlc2VydmVzUGl0Y2ggPz8gdHJ1ZTtcclxuICAgICAgICBhcHBseVJhdGUoKTtcclxuICAgICAgICBicmVhaztcclxuICAgICAgY2FzZSAnc2V0Vm9sdW1lJzpcclxuICAgICAgICBpZiAodikgdi52b2x1bWUgPSBNYXRoLm1pbigxLCBNYXRoLm1heCgwLCBjbWQudm9sdW1lKSk7XHJcbiAgICAgICAgYnJlYWs7XHJcbiAgICAgIGNhc2UgJ3NldE11dGVkJzpcclxuICAgICAgICBpZiAoIXYpIGJyZWFrO1xyXG4gICAgICAgIGlmIChjbWQubXV0ZWQpIHtcclxuICAgICAgICAgIG11dGVkQmVmb3JlID8/PSB2Lm11dGVkO1xyXG4gICAgICAgICAgdi5tdXRlZCA9IHRydWU7XHJcbiAgICAgICAgfSBlbHNlIGlmIChtdXRlZEJlZm9yZSAhPT0gbnVsbCkge1xyXG4gICAgICAgICAgdi5tdXRlZCA9IG11dGVkQmVmb3JlO1xyXG4gICAgICAgICAgbXV0ZWRCZWZvcmUgPSBudWxsO1xyXG4gICAgICAgIH1cclxuICAgICAgICBicmVhaztcclxuICAgICAgY2FzZSAnY29uZmlnJzpcclxuICAgICAgICB0YXBLZXlDb2RlID0gY21kLnRhcEtleUNvZGU7XHJcbiAgICAgICAgYnJlYWs7XHJcbiAgICAgIGNhc2UgJ2NhcHRpb25zJzpcclxuICAgICAgICBoaWRlQ2FwdGlvbnMoY21kLmhpZGUpO1xyXG4gICAgICAgIGJyZWFrO1xyXG4gICAgICBjYXNlICdjYXB0dXJlJzpcclxuICAgICAgICBpZiAoY21kLm9uKSBzdGFydENhcHR1cmUoY21kLnNhbXBsZVJhdGUgPz8gREVGQVVMVF9SQVRFKTtcclxuICAgICAgICBlbHNlIHN0b3BDYXB0dXJlKCdzdG9wcGVkJyk7XHJcbiAgICAgICAgYnJlYWs7XHJcbiAgICB9XHJcbiAgICBzZW5kU2FtcGxlKCk7XHJcbiAgfVxyXG5cclxuICAvLyAtLS0gMjAgSHogdGljazogc2FtcGxlcywgc3RhdHVzIGNoYW5nZXMsIFlvdVR1YmUgZXJyb3Igc2NyZWVucy5cclxuICBmdW5jdGlvbiB0aWNrKCk6IHZvaWQge1xyXG4gICAgZW5zdXJlVmlkZW8oKTtcclxuICAgIGlmICghcG9ydCkgcmV0dXJuO1xyXG5cclxuICAgIGNvbnN0IGVycm9yRWwgPSBkb2N1bWVudC5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PignLnl0cC1lcnJvcicpO1xyXG4gICAgY29uc3QgZXJyb3JUZXh0ID0gZXJyb3JFbD8uY2hlY2tWaXNpYmlsaXR5KCkgPyAoZXJyb3JFbC50ZXh0Q29udGVudCA/PyAnJykucmVwbGFjZSgvXFxzKy9nLCAnICcpLnRyaW0oKSA6ICcnO1xyXG4gICAgaWYgKGVycm9yVGV4dCAhPT0gbGFzdEVycm9yKSB7XHJcbiAgICAgIGxhc3RFcnJvciA9IGVycm9yVGV4dDtcclxuICAgICAgaWYgKGVycm9yVGV4dCkgc2VuZCh7IHQ6ICdlcnJvcicsIGRldGFpbDogYFlvdVR1YmU6ICR7ZXJyb3JUZXh0fWAgfSk7XHJcbiAgICB9XHJcblxyXG4gICAgLy8gWW91VHViZSBjYW4gcmVzZXQgdGhlIHJhdGUgd2l0aG91dCBhIHJhdGVjaGFuZ2UgZXZlbnQgKGxvYWRpbmcgYSBuZXcgc291cmNlIHJlc2V0cyBpdCB0b1xyXG4gICAgLy8gdGhlIGRlZmF1bHQpOiBwdXQgb3VycyBiYWNrIHdoZW5ldmVyIGl0IGRpZmZlcnMuXHJcbiAgICBpZiAodmlkZW8gJiYgIWlzQWQoKSAmJiBNYXRoLmFicyh2aWRlby5wbGF5YmFja1JhdGUgLSBkZXNpcmVkUmF0ZSkgPiAxZS05KSBvblJhdGVDaGFuZ2UoKTtcclxuXHJcbiAgICBjb25zdCBzdGF0dXMgPSAhdmlkZW8gPyAnbm8tdmlkZW8nIDogaXNBZCgpID8gJ2FkJyA6ICdyZWFkeSc7XHJcbiAgICBpZiAoc3RhdHVzICE9PSBsYXN0U3RhdHVzKSB7XHJcbiAgICAgIGlmIChsYXN0U3RhdHVzID09PSAnYWQnKSBhcHBseVJhdGUoKTtcclxuICAgICAgbGFzdFN0YXR1cyA9IHN0YXR1cztcclxuICAgICAgc2VuZCh7IHQ6ICdzdGF0dXMnLCBzdGF0dXMgfSk7XHJcbiAgICB9XHJcbiAgICBzZW5kU2FtcGxlKCk7XHJcbiAgfVxyXG4gIHdpbmRvdy5zZXRJbnRlcnZhbCh0aWNrLCA1MCk7XHJcbn1cclxuIl0sCiAgIm1hcHBpbmdzIjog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LEtBQUs7QUFDSCxhQUFHLE1BQU07QUFDVDtBQUFBLFFBQ0YsS0FBSztBQUNILGNBQUksRUFBRyxHQUFFLGNBQWMsS0FBSyxJQUFJLEdBQUcsSUFBSSxJQUFJO0FBQzNDO0FBQUEsUUFDRixLQUFLO0FBQ0gsd0JBQWMsS0FBSyxJQUFJLFVBQVUsS0FBSyxJQUFJLFVBQVUsSUFBSSxJQUFJLENBQUM7QUFDN0QseUJBQWUsSUFBSSxrQkFBa0I7QUFDckMsb0JBQVU7QUFDVjtBQUFBLFFBQ0YsS0FBSztBQUNILGNBQUksRUFBRyxHQUFFLFNBQVMsS0FBSyxJQUFJLEdBQUcsS0FBSyxJQUFJLEdBQUcsSUFBSSxNQUFNLENBQUM7QUFDckQ7QUFBQSxRQUNGLEtBQUs7QUFDSCxjQUFJLENBQUMsRUFBRztBQUNSLGNBQUksSUFBSSxPQUFPO0FBQ2IsNEJBQWdCLEVBQUU7QUFDbEIsY0FBRSxRQUFRO0FBQUEsVUFDWixXQUFXLGdCQUFnQixNQUFNO0FBQy9CLGNBQUUsUUFBUTtBQUNWLDBCQUFjO0FBQUEsVUFDaEI7QUFDQTtBQUFBLFFBQ0YsS0FBSztBQUNILHVCQUFhLElBQUk7QUFDakI7QUFBQSxRQUNGLEtBQUs7QUFDSCx1QkFBYSxJQUFJLElBQUk7QUFDckI7QUFBQSxRQUNGLEtBQUs7QUFDSCxjQUFJLElBQUksR0FBSSxjQUFhLElBQUksY0FBYyxZQUFZO0FBQUEsY0FDbEQsYUFBWSxTQUFTO0FBQzFCO0FBQUEsTUFDSjtBQUNBLGlCQUFXO0FBQUEsSUFDYjtBQUdBLGFBQVMsT0FBYTtBQUNwQixrQkFBWTtBQUNaLFVBQUksQ0FBQyxLQUFNO0FBRVgsWUFBTSxVQUFVLFNBQVMsY0FBMkIsWUFBWTtBQUNoRSxZQUFNLFlBQVksU0FBUyxnQkFBZ0IsS0FBSyxRQUFRLGVBQWUsSUFBSSxRQUFRLFFBQVEsR0FBRyxFQUFFLEtBQUssSUFBSTtBQUN6RyxVQUFJLGNBQWMsV0FBVztBQUMzQixvQkFBWTtBQUNaLFlBQUksVUFBVyxNQUFLLEVBQUUsR0FBRyxTQUFTLFFBQVEsWUFBWSxTQUFTLEdBQUcsQ0FBQztBQUFBLE1BQ3JFO0FBSUEsVUFBSSxTQUFTLENBQUMsS0FBSyxLQUFLLEtBQUssSUFBSSxNQUFNLGVBQWUsV0FBVyxJQUFJLEtBQU0sY0FBYTtBQUV4RixZQUFNLFNBQVMsQ0FBQyxRQUFRLGFBQWEsS0FBSyxJQUFJLE9BQU87QUFDckQsVUFBSSxXQUFXLFlBQVk7QUFDekIsWUFBSSxlQUFlLEtBQU0sV0FBVTtBQUNuQyxxQkFBYTtBQUNiLGFBQUssRUFBRSxHQUFHLFVBQVUsT0FBTyxDQUFDO0FBQUEsTUFDOUI7QUFDQSxpQkFBVztBQUFBLElBQ2I7QUFDQSxXQUFPLFlBQVksTUFBTSxFQUFFO0FBQUEsRUFDN0I7IiwKICAibmFtZXMiOiBbInBhcmVudE9yaWdpbiJdCn0K
