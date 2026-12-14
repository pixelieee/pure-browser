// Functions that run inside the page through Runtime.callFunctionOn, with `this` bound to the target element. Each is
// source text so it can be shipped as is. They throw Error("[CODE] message") for expected failures; actions.ts maps
// the bracketed code to a WebhandError.

/** A short description of an element for error messages: tag, role, id and accessible-ish name. */
export const DESCRIBE = `function () {
  const el = this;
  const name = String((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || el.innerText || el.value || el.textContent || '')
    .replace(/\\s+/g, ' ').trim().slice(0, 80);
  return { tag: String(el.tagName || '').toLowerCase(), role: (el.getAttribute && el.getAttribute('role')) || undefined,
    id: el.id || undefined, name: name || undefined };
}`;

/**
 * Finds a point inside the element that a real click would hit, in CSS pixels of the outermost same-process window.
 * Tries the centre and eight inner points of each client rect; a point hits when elementFromPoint (through shadow
 * roots) returns the element or a non-interactive descendant. Throws [TARGET_NOT_INTERACTABLE] when hidden, disabled
 * or outside the viewport, and [TARGET_BLOCKED] with the covering element when something else is on top.
 */
export const HIT_POINT = `function () {
  const doc = this.ownerDocument, view = doc && doc.defaultView;
  const describe = ${DESCRIBE};
  if (!view || typeof this.getClientRects !== 'function') throw new Error('[TARGET_NOT_INTERACTABLE] The element is not in a live document.');
  const parentOf = (node) => node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  for (let node = this; node; node = parentOf(node)) {
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || node.inert || (node === this && (style.visibility === 'hidden' || style.visibility === 'collapse'))) {
      throw new Error('[TARGET_NOT_INTERACTABLE] The element or an ancestor is hidden or inert: ' + JSON.stringify(describe.call(node)));
    }
  }
  if (this.matches && this.matches(':disabled')) throw new Error('[TARGET_NOT_INTERACTABLE] The element is disabled.');
  const width = view.innerWidth, height = view.innerHeight;
  const interactive = (node) => {
    const tag = String(node.tagName || '').toLowerCase(), role = String((node.getAttribute && node.getAttribute('role')) || '').toLowerCase();
    return ['a', 'button', 'input', 'select', 'textarea', 'summary', 'label'].includes(tag)
      || ['button', 'link', 'menuitem', 'option', 'tab', 'checkbox', 'radio', 'switch'].includes(role)
      || (node.hasAttribute && node.hasAttribute('tabindex'));
  };
  const deepHit = (x, y) => {
    let hit = doc.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    return hit;
  };
  // Converts a frame-viewport point to the outermost same-process window that is reachable; the host adds the
  // offsets of out-of-process frames.
  const toTop = (x, y) => {
    let w = view;
    while (w !== w.top) {
      let fe = null; try { fe = w.frameElement; } catch {}
      if (!fe) break;
      const r = fe.getBoundingClientRect(), s = w.parent.getComputedStyle(fe);
      x += r.left + fe.clientLeft + parseFloat(s.paddingLeft); y += r.top + fe.clientTop + parseFloat(s.paddingTop);
      w = w.parent;
    }
    return { x, y };
  };
  let blocker = null, sawVisibleArea = false;
  for (const rect of Array.from(this.getClientRects())) {
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top), right = Math.min(width, rect.right), bottom = Math.min(height, rect.bottom);
    if (right - left < 1 || bottom - top < 1) continue;
    sawVisibleArea = true;
    const xs = [(left + right) / 2, left + (right - left) * 0.25, right - (right - left) * 0.25];
    const ys = [(top + bottom) / 2, top + (bottom - top) * 0.25, bottom - (bottom - top) * 0.25];
    for (const y of ys) for (const x of xs) {
      const hit = deepHit(x, y);
      if (!hit) continue;
      if (hit === this) return toTop(x, y);
      if (this.contains(hit) || (this.shadowRoot && this.shadowRoot.contains(hit))) {
        let node = hit, intercepted = false;
        while (node && node !== this) { if (interactive(node)) { intercepted = true; break; } node = parentOf(node); }
        if (!intercepted) return toTop(x, y);
      }
      if (!blocker) blocker = hit;
    }
  }
  if (blocker) throw new Error('[TARGET_BLOCKED] Another element covers the target: ' + JSON.stringify(describe.call(blocker)));
  if (!sawVisibleArea) throw new Error('[TARGET_NOT_INTERACTABLE] The element has no visible area in the viewport.');
  throw new Error('[TARGET_NOT_INTERACTABLE] No point of the element can receive a click.');
}`;

/** What kind of text control the element is: input, textarea, contenteditable, select or none. */
export const EDIT_INFO = `function () {
  const el = this, tag = String(el.tagName || '').toLowerCase(), type = String(el.type || '').toLowerCase();
  const textless = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'];
  let kind = 'none';
  if (tag === 'textarea') kind = 'textarea';
  else if (tag === 'input' && !textless.includes(type)) kind = 'input';
  else if (tag === 'select') kind = 'select';
  else if (el.isContentEditable) kind = 'contenteditable';
  return { kind, type, disabled: !!(el.matches && el.matches(':disabled')), readOnly: !!el.readOnly,
    password: type === 'password' || /password|passcode|one-time-code/i.test(String(el.autocomplete || '')) };
}`;

/** Input types where typing does not set the value; they get the native value setter plus input/change events. */
export const SETTER_TYPES = ["date", "time", "datetime-local", "month", "week", "color", "range"];

/** Focuses the element and selects its whole content, so the next insertText replaces it. Returns true when focused. */
export const FOCUS_SELECT_ALL = `function () {
  this.focus({ preventScroll: true });
  if (typeof this.select === 'function') { try { this.select(); } catch {} }
  else if (this.isContentEditable) {
    const range = this.ownerDocument.createRange(); range.selectNodeContents(this);
    const selection = this.ownerDocument.defaultView.getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
  const active = this.ownerDocument.activeElement;
  return active === this || this.contains(active) || (this.shadowRoot && this.shadowRoot.contains(active));
}`;

/** Sets a value through the native setter and fires input and change, for inputs that typing cannot fill. */
export const SET_NATIVE_VALUE = `function (value) {
  const proto = Object.getPrototypeOf(this), descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  descriptor && descriptor.set ? descriptor.set.call(this, value) : (this.value = value);
  this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true }));
}`;

/** Reads the element's current value. Password-like fields come back masked. */
export const READ_VALUE = `function () {
  const type = String(this.type || '').toLowerCase();
  const masked = type === 'password' || /password|passcode|one-time-code/i.test(String(this.autocomplete || ''));
  const value = this.isContentEditable ? this.innerText : String(this.value ?? '');
  return { value: masked ? '\\u2022'.repeat(value.length) : value, masked };
}`;

/** Selects an option of a <select> by value, then by visible label. Throws [OPTION_NOT_FOUND] with the choices. */
export const SELECT_OPTION = `function (wanted) {
  if (String(this.tagName).toLowerCase() !== 'select') throw new Error('[TARGET_NOT_EDITABLE] The element is not a <select>.');
  const options = Array.from(this.options);
  const option = options.find((o) => o.value === wanted) || options.find((o) => o.label.trim() === wanted || o.text.trim() === wanted);
  if (!option) throw new Error('[OPTION_NOT_FOUND] No option "' + wanted + '". Options: ' + JSON.stringify(options.slice(0, 30).map((o) => o.label.trim() || o.value)));
  if (option.disabled) throw new Error('[TARGET_NOT_INTERACTABLE] The option "' + wanted + '" is disabled.');
  this.focus({ preventScroll: true });
  option.selected = true;
  this.dispatchEvent(new Event('input', { bubbles: true })); this.dispatchEvent(new Event('change', { bubbles: true }));
  return { value: option.value, label: option.label.trim() };
}`;

/** The element's visible text, whitespace collapsed. */
export const INNER_TEXT = `function () { return String(this.innerText ?? this.textContent ?? ''); }`;
