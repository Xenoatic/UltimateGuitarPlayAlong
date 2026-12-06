import { eventWallMs } from '../../shared/clock';

/**
 * Captures the tap key on the UG page (FR-T2). Installed at document_start so its
 * capture-phase listeners run before UG's own; while enabled, UG never sees the key
 * (Space would toggle UG's player).
 */
export class TapCapture {
  enabled = false;
  /** KeyboardEvent.code of the tap key. */
  code = 'Space';
  onTap: ((wallMs: number) => void) | null = null;

  constructor() {
    for (const type of ['keydown', 'keyup', 'keypress']) window.addEventListener(type, this.handle as EventListener, true);
  }

  private readonly handle = (e: KeyboardEvent): void => {
    if (!this.enabled || e.code !== this.code || isTextInput(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type === 'keydown' && !e.repeat) this.onTap?.(eventWallMs(e));
  };
}

/** True when the key goes to a text field (including ones inside our shadow root). */
function isTextInput(e: Event): boolean {
  const target = e.composedPath()[0];
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(target.type);
}
