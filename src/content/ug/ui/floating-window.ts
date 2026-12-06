import { loadJson, saveJson } from '../../../shared/storage';
import { button, h } from './dom';

export interface Geom {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloatingWindowOptions {
  /** Storage id: geometry, visibility and minimized state persist under ui:win:<id>. */
  id: string;
  title: string;
  defaultGeom: () => Geom;
  minW?: number;
  minH?: number;
}

interface SavedState {
  geom: Geom;
  visible: boolean;
  minimized: boolean;
}

let topZ = 1;

/** A draggable, resizable, minimizable window inside the extension's shadow root (FR-V1). */
export class FloatingWindow {
  readonly el: HTMLDivElement;
  readonly body: HTMLDivElement;
  private geom: Geom;
  private minimized = false;
  private readonly minimizeBtn: HTMLButtonElement;

  constructor(
    private readonly container: HTMLElement,
    private readonly opts: FloatingWindowOptions,
  ) {
    this.geom = opts.defaultGeom();
    this.minimizeBtn = button('–', () => this.setMinimized(!this.minimized), 'Minimize');
    const closeBtn = button('×', () => this.hide(), 'Close');
    const titlebar = h('div', { className: 'titlebar', title: 'Drag to move · double-click to minimize or restore' }, h('span', { className: 'title', textContent: opts.title }), this.minimizeBtn, closeBtn);
    const grip = h('div', { className: 'resize', title: 'Resize' });
    this.body = h('div', { className: 'body' });
    this.el = h('div', { className: 'win', hidden: true }, titlebar, this.body, grip);
    container.append(this.el);

    titlebar.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Element && e.target.closest('button'))) this.drag(e, 'move');
    });
    titlebar.addEventListener('dblclick', (e) => {
      if (!(e.target instanceof Element && e.target.closest('button'))) this.setMinimized(!this.minimized);
    });
    grip.addEventListener('pointerdown', (e) => this.drag(e, 'resize'));
    this.el.addEventListener('pointerdown', () => this.raise(), true);
    window.addEventListener('resize', () => this.apply());
  }

  /** Loads the saved geometry and visibility. */
  async restore(): Promise<void> {
    const saved = await loadJson<SavedState>(`ui:win:${this.opts.id}`);
    if (saved) {
      this.geom = { ...saved.geom };
      this.minimized = saved.minimized;
      this.el.hidden = !saved.visible;
    }
    this.apply();
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  show(): void {
    this.el.hidden = false;
    this.raise();
    this.apply();
    this.persist();
  }

  hide(): void {
    this.el.hidden = true;
    this.persist();
  }

  toggle(): void {
    if (this.visible) this.hide();
    else this.show();
  }

  setMinimized(minimized: boolean): void {
    this.minimized = minimized;
    this.apply();
    this.persist();
  }

  private raise(): void {
    this.el.style.zIndex = String(++topZ);
  }

  /** Clamps the geometry to the viewport and applies it. */
  private apply(): void {
    const g = this.geom;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    g.w = Math.min(Math.max(g.w, this.opts.minW ?? 240), vw);
    g.h = Math.min(Math.max(g.h, this.opts.minH ?? 140), vh);
    // Keep the whole window on screen, so its title bar buttons can always be reached.
    g.x = Math.min(Math.max(g.x, 0), Math.max(vw - g.w, 0));
    g.y = Math.min(Math.max(g.y, 0), Math.max(vh - 30, 0));
    this.el.classList.toggle('minimized', this.minimized);
    this.minimizeBtn.textContent = this.minimized ? '□' : '–';
    this.minimizeBtn.title = this.minimized ? 'Restore' : 'Minimize';
    Object.assign(this.el.style, {
      left: `${g.x}px`,
      top: `${g.y}px`,
      width: `${g.w}px`,
      height: this.minimized ? 'auto' : `${g.h}px`,
    });
  }

  private persist(): void {
    const state: SavedState = { geom: this.geom, visible: this.visible, minimized: this.minimized };
    void saveJson(`ui:win:${this.opts.id}`, state);
  }

  private drag(e: PointerEvent, mode: 'move' | 'resize'): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    // Iframes would swallow pointer events mid-drag; the class disables them meanwhile.
    this.container.classList.add('dragging');
    const start = { px: e.clientX, py: e.clientY, ...this.geom };

    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - start.px;
      const dy = ev.clientY - start.py;
      if (mode === 'move') {
        this.geom.x = start.x + dx;
        this.geom.y = start.y + dy;
      } else {
        this.geom.w = start.w + dx;
        this.geom.h = start.h + dy;
      }
      this.apply();
    };
    const onEnd = (): void => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      this.container.classList.remove('dragging');
      this.persist();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  }
}
