// Tiny DOM builder. Text only ever goes through textContent; innerHTML is banned by lint.
type Attrs = Record<string, string | boolean | number | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: Array<Node | string>): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids) el.append(kid);
  return el;
}

export const clear = (el: Element): void => { el.textContent = ""; };

export function field(label: string, input: HTMLElement): HTMLLabelElement {
  return h("label", {}, label, input);
}

export function say(el: HTMLElement, text: string, good: boolean): void {
  el.textContent = text;
  el.className = text ? (good ? "good" : "bad") : "";
}
