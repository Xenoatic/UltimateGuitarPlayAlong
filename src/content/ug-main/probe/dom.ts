// DOM side of the probe: which elements change during playback (finds the cursor),
// what the user clicked (finds UG's controls), what is on the page, and what the
// front-end framework knows about the player components.

import type { ProbeState } from './state';
import { describe, isInterestingKey, selectorPath, wallMs } from './util';

const OUR_HOST = 'UGPA-ROOT';
const MUTATION_KEY_CAP = 1500;

interface MutationStat {
  count: number;
  firstMs: number;
  lastMs: number;
  values: string[];
  target: WeakRef<Element> | null;
}

export class DomRecorder {
  private readonly stats = new Map<string, MutationStat>();
  private readonly perSecond = new Map<number, number>();
  private observedFromMs: number | null = null;

  constructor(private readonly state: ProbeState) {}

  /** Starts counting DOM changes. Call once the page has loaded, so start-up noise is skipped. */
  observe(): void {
    this.observedFromMs = wallMs();
    new MutationObserver((list) => {
      for (const m of list) this.onMutation(m);
    }).observe(document.documentElement, { subtree: true, attributes: true, childList: true, characterData: true });
  }

  private onMutation(m: MutationRecord): void {
    const target = m.target instanceof Element ? m.target : m.target.parentElement;
    if (!target || target.closest(OUR_HOST.toLowerCase())) return;
    this.state.counts.domChanges++;
    const second = Math.floor((wallMs() - this.state.startedMs) / 1000);
    this.perSecond.set(second, (this.perSecond.get(second) ?? 0) + 1);

    const key = `${m.type}${m.attributeName ? `:${m.attributeName}` : ''} @ ${selectorPath(target)}`;
    let stat = this.stats.get(key);
    if (!stat) {
      if (this.stats.size >= MUTATION_KEY_CAP) return;
      stat = { count: 0, firstMs: wallMs(), lastMs: 0, values: [], target: new WeakRef(target) };
      this.stats.set(key, stat);
    }
    stat.count++;
    stat.lastMs = wallMs();
    let value = '';
    if (m.type === 'attributes' && m.attributeName) value = target.getAttribute(m.attributeName) ?? '';
    else if (m.type === 'characterData') value = m.target.textContent ?? '';
    else value = `+${m.addedNodes.length} −${m.removedNodes.length}`;
    value = value.slice(0, 120);
    if (stat.values[stat.values.length - 1] !== value) {
      stat.values.push(value);
      if (stat.values.length > 4) stat.values.shift();
    }
  }

  /** Logs clicks, key presses and control changes on UG's page (not on our own UI). */
  logInteractions(): void {
    const handler = (e: Event): void => {
      try {
        const path = e.composedPath();
        if (path.some((n) => n instanceof Element && n.tagName === OUR_HOST)) return;
        const target = path[0] instanceof Element ? path[0] : null;
        const control = target?.closest('button, [role=button], [role=slider], [role=menuitem], [role=option], a, select, input, label') ?? target;
        this.state.counts.interactions++;
        this.state.record(this.state.interactions, e.type, {
          code: e instanceof KeyboardEvent ? e.code : undefined,
          target: selectorPath(target),
          control: control && control !== target ? selectorPath(control) : undefined,
          text: (control?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
          aria: control?.getAttribute('aria-label') ?? undefined,
          title: control?.getAttribute('title') ?? undefined,
          value: control instanceof HTMLInputElement || control instanceof HTMLSelectElement ? control.value : undefined,
        });
      } catch {
        /* never break the page */
      }
    };
    for (const type of ['click', 'keydown', 'change']) window.addEventListener(type, handler, { capture: true, passive: true });
  }

  /** The most-changed elements: the playback cursor is usually among them. */
  topMutations(limit = 300): unknown[] {
    return [...this.stats]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, limit)
      .map(([change, s]) => ({ change, count: s.count, firstMs: Math.round(s.firstMs), lastMs: Math.round(s.lastMs), lastValues: s.values }));
  }

  topTargets(limit: number): Element[] {
    const out: Element[] = [];
    for (const [, s] of [...this.stats].sort((a, b) => b[1].count - a[1].count)) {
      const el = s.target?.deref();
      if (el && el.isConnected && !out.includes(el)) out.push(el);
      if (out.length >= limit) break;
    }
    return out;
  }

  summary(): unknown {
    return {
      observedFromMs: this.observedFromMs && Math.round(this.observedFromMs),
      perSecondSinceStart: [...this.perSecond].sort((a, b) => a[0] - b[0]),
      mutations: this.topMutations(),
    };
  }
}

/** Static picture of the page at save time. */
export function domInventory(): unknown {
  const rect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height) };
  };
  const svgs = [...document.querySelectorAll('svg')];
  return {
    url: location.href,
    title: document.title,
    htmlClass: document.documentElement.className,
    bodyClass: document.body?.className ?? '',
    canvases: [...document.querySelectorAll('canvas')].slice(0, 30).map((c) => ({ path: selectorPath(c), width: c.width, height: c.height, css: rect(c) })),
    svgCount: svgs.length,
    largestSvgs: svgs
      .map((s) => ({ el: s, area: rect(s).w * rect(s).h }))
      .sort((a, b) => b.area - a.area)
      .slice(0, 8)
      .map(({ el }) => ({ path: selectorPath(el), css: rect(el), descendants: el.getElementsByTagName('*').length })),
    mediaInDom: [...document.querySelectorAll('audio, video')].map((m) => ({ path: selectorPath(m), src: ((m as HTMLMediaElement).currentSrc || '').slice(0, 300) })),
    iframes: [...document.querySelectorAll('iframe')].map((f) => f.src.slice(0, 300)),
    scripts: [...document.scripts].map((s) => s.src || `(inline, ${s.text.length} chars)`),
    resources: performance.getEntriesByType('resource').map((r) => {
      const e = r as PerformanceResourceTiming;
      return { name: e.name.slice(0, 300), type: e.initiatorType, kb: Math.round(e.transferSize / 1024), startMs: Math.round(e.startTime), durMs: Math.round(e.duration) };
    }),
    pageStore: readPageStore(),
  };
}

/** UG's page data: the old `.js-store` data-content, or (since 2026) window.UGAPP.store. */
export function readPageStore(): unknown {
  const raw = document.querySelector('.js-store')?.getAttribute('data-content');
  if (!raw) return (window as unknown as { UGAPP?: { store?: unknown } }).UGAPP?.store ?? null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { parseError: true, length: raw.length };
  }
}

const CONTROL_TEXT_RE = /play|pause|stop|speed|tempo|loop|metronome|count|rewind|forward|mute|volume|backing|lyric/i;
const PLAYERISH_CLASS_RE = /cursor|player|playback|notation|score|staff|tab-?view|tablature|lyric/i;

/** Front-end framework internals behind the player's elements. */
export function probeFrameworks(dom: DomRecorder): unknown {
  const candidates = new Map<Element, string>();
  for (const el of dom.topTargets(15)) candidates.set(el, 'frequently changed during playback');
  for (const el of document.querySelectorAll('button, [role=button], [role=slider], select, input[type=range]')) {
    if (candidates.size >= 45) break;
    const label = `${el.textContent ?? ''} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''}`;
    if (CONTROL_TEXT_RE.test(label) && !candidates.has(el)) candidates.set(el, 'control');
  }
  for (const el of document.querySelectorAll('[class], [id]')) {
    if (candidates.size >= 70) break;
    if (PLAYERISH_CLASS_RE.test(`${el.getAttribute('class') ?? ''} ${el.id}`) && !candidates.has(el)) candidates.set(el, 'player-like class or id');
  }

  const anyEl = document.querySelector('body *');
  const keysOf = (el: Element | null) => (el ? Object.keys(el) : []);
  return {
    detected: {
      react: keysOf(anyEl).some((k) => k.startsWith('__react')) || [...candidates.keys()].some((el) => keysOf(el).some((k) => k.startsWith('__react'))),
      vue2: [...candidates.keys()].some((el) => '__vue__' in el),
      vue3: [...candidates.keys()].some((el) => '__vueParentComponent' in el),
      svelte: [...candidates.keys()].some((el) => '__svelte_meta' in el),
      angular: [...candidates.keys()].some((el) => '__ngContext__' in el),
    },
    elements: [...candidates].map(([el, reason]) => ({
      reason,
      path: selectorPath(el, 8),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60),
      aria: el.getAttribute('aria-label') ?? undefined,
      react: reactChain(el),
      vue: vueInfo(el),
    })),
  };
}

interface Fiber {
  type: unknown;
  memoizedProps: unknown;
  memoizedState: unknown;
  stateNode: unknown;
  return: Fiber | null;
}

function reactChain(el: Element): unknown[] | undefined {
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
  if (!key) return undefined;
  const chain: unknown[] = [];
  let fiber = (el as unknown as Record<string, Fiber | undefined>)[key] ?? null;
  for (let depth = 0; fiber && depth < 40 && chain.length < 20; depth++, fiber = fiber.return) {
    if (typeof fiber.type === 'string' || !fiber.type) continue; // host elements and roots
    const type = fiber.type as { displayName?: string; name?: string };
    const props = fiber.memoizedProps && typeof fiber.memoizedProps === 'object' ? (fiber.memoizedProps as Record<string, unknown>) : {};
    const propKeys = Object.keys(props);
    const interesting: Record<string, string> = {};
    for (const k of propKeys) if (isInterestingKey(k)) interesting[k] = describe(props[k]);
    chain.push({
      depth,
      name: type.displayName || type.name || '(anonymous)',
      propKeys: propKeys.slice(0, 30),
      interestingProps: interesting,
      hooks: hookValues(fiber.memoizedState),
      classState: classState(fiber.stateNode),
    });
  }
  return chain;
}

/** Function components keep hook state as a linked list on memoizedState. */
function hookValues(state: unknown): string[] | undefined {
  const out: string[] = [];
  let hook = state as { memoizedState?: unknown; next?: unknown } | null;
  if (!hook || typeof hook !== 'object' || !('next' in hook)) return undefined;
  for (let i = 0; hook && i < 20; i++, hook = hook.next as typeof hook) out.push(describe(hook.memoizedState, 60));
  return out;
}

function classState(stateNode: unknown): Record<string, string> | undefined {
  const state = (stateNode as { state?: unknown } | null)?.state;
  if (!state || typeof state !== 'object' || stateNode instanceof Element) return undefined;
  const out: Record<string, string> = {};
  for (const k of Object.keys(state).slice(0, 30)) out[k] = describe((state as Record<string, unknown>)[k], 60);
  return out;
}

function vueInfo(el: Element): unknown {
  const v2 = (el as unknown as { __vue__?: { $options?: { name?: string }; $data?: object; $props?: object } }).__vue__;
  if (v2) return { version: 2, name: v2.$options?.name, data: Object.keys(v2.$data ?? {}).slice(0, 30), props: Object.keys(v2.$props ?? {}).slice(0, 30) };
  const v3 = (el as unknown as { __vueParentComponent?: { type?: { name?: string; __name?: string }; setupState?: object; props?: object } }).__vueParentComponent;
  if (v3) return { version: 3, name: v3.type?.name ?? v3.type?.__name, setupState: Object.keys(v3.setupState ?? {}).slice(0, 30), props: Object.keys(v3.props ?? {}).slice(0, 30) };
  return undefined;
}
