// Functions that run inside the page through Runtime.callFunctionOn, with `this` bound to the target element. Each is
// source text so it can be shipped as is. They throw Error("[CODE] message") for expected failures; actions.ts maps
// the bracketed code to a PureBrowserError.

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

/**
 * The element's test id or id, and whether it takes a password, a one-time code or a payment card (as far as its type and
 * autocomplete say so).
 */
export const IDENTITY = `function () {
  const attribute = ['data-testid', 'data-test-id', 'data-test', 'data-cy', 'data-qa', 'id'].find((name) => this.getAttribute && this.getAttribute(name));
  return { ...(attribute ? { id: attribute + '=' + this.getAttribute(attribute) } : {}),
    secret: this.type === 'password' || /password|passcode|one-time-code|cc-(number|csc|exp)/i.test(String(this.autocomplete || '')) };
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

/**
 * Walks from the focused element of a document into open shadow roots and same-origin iframes, to the element that
 * keys go to. `start` is a document; null when nothing has the focus. A cross-origin iframe is returned as itself.
 */
const DEEP_ACTIVE = `(start) => {
  let el = start.activeElement;
  while (el) {
    let inner = el.shadowRoot && el.shadowRoot.activeElement;
    if (!inner && /^i?frame$/i.test(el.tagName)) { try { inner = el.contentDocument && el.contentDocument.activeElement; } catch {} }
    if (!inner) return el;
    el = inner;
  }
  return null;
}`;

/** An expression for the element of a frame's document that has the focus; see DEEP_ACTIVE. */
export const ACTIVE_ELEMENT = `(${DEEP_ACTIVE})(document)`;

/** Focuses the element and tells whether it, or something inside it, now has the focus, and what has it instead. */
export const FOCUS = `function () {
  this.focus({ preventScroll: true });
  const active = (${DEEP_ACTIVE})(this.ownerDocument);
  const parentOf = (node) => node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
  let held = false;
  for (let node = active; node && !held; node = parentOf(node)) held = node === this;
  if (!held && active && active.ownerDocument !== this.ownerDocument) held = this.contains(this.ownerDocument.activeElement);
  return { held, active: active ? (${DESCRIBE}).call(active) : null };
}`;

/** What has the focus in the element's document: its EDIT_INFO and a description; null when nothing has it. */
export const ACTIVE_INFO = `function () {
  const active = (${DEEP_ACTIVE})(this.ownerDocument);
  return active ? { info: (${EDIT_INFO}).call(active), element: (${DESCRIBE}).call(active) } : null;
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

/**
 * Reads the element's current value and whether it is `expected`, comparing in the page so a masked value is judged
 * too. Differences no one would call one are ignored: line ending style, colour case, and in rich text the
 * width of blank space and the number of line breaks. Password-like fields come back masked.
 */
export const READ_VALUE = `function (expected) {
  const type = String(this.type || '').toLowerCase();
  const masked = type === 'password' || /password|passcode|one-time-code/i.test(String(this.autocomplete || ''));
  const value = this.isContentEditable ? this.innerText : String(this.value ?? '');
  const rich = this.isContentEditable;
  const plain = (text) => {
    const lines = String(text).replace(/\\r\\n?/g, '\\n');
    return rich ? lines.replace(/[ \\t\\u00a0]+/g, ' ').replace(/ *\\n[ \\n]*/g, '\\n').trim() : type === 'color' ? lines.toLowerCase() : lines;
  };
  return { value: masked ? '\\u2022'.repeat(value.length) : value, masked, matches: plain(value) === plain(expected) };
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
