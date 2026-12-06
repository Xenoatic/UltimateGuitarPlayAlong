/** Creates an element, assigns properties and appends children. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  Object.assign(el, props);
  el.append(...children);
  return el;
}

/** A button that runs `onClick`. */
export function button(label: string, onClick: () => void, title = ''): HTMLButtonElement {
  const b = h('button', { textContent: label, title });
  b.addEventListener('click', onClick);
  return b;
}
