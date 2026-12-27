// The page side of watching a user: hears what they do before the page does. At a click or a key it halts the page, so that
// the host can read what it was done to; a text it only tells, since input that comes during a halt is lost. It runs in an isolated world, where the page can neither see nor call it, and counts only
// what Chrome marks as trusted: a click that a script makes is not the user's.

/** What was heard: a step, or one of `elsewhere` (in a document of another origin) and `lost` (what cannot be repeated). */
export type HeardKind = "click" | "check" | "uncheck" | "select" | "text" | "upload" | "press" | "maybe" | "confirmed" | "elsewhere" | "lost";

/**
 * The script for documents of `origin`; in others it tells only that the user did something. Each halt is a call of `hold`:
 * its kind, the element, and a function that gives the text, which the host calls only for a field that is not secret.
 * `binding` is a function of this world that calls the host: with the place in `told` of a text, or with nothing when the
 * page has changed.
 */
export const watchScript = (origin: string, name: string, binding: string): string => `(() => {
  // The host adds it when this script has begun, so it may still be missing for a moment.
  const call = (text) => { const to = self[${JSON.stringify(binding)}]; if (to) to(text); return Boolean(to); };
  const inShadow = (el) => el && el.getRootNode() !== document;
  // Changes in a shadow root are not seen, so what is in one is always read anew.
  const hold = (kind, target, value) => { if (inShadow(target)) call(''); debugger; };
  const told = self.told = [];
  const tell = (kind, target, value) => { if (inShadow(target)) call(''); if (!call(String(told.push({ kind, target, value }) - 1))) hold(kind, target, value); };
  const on = (type, hear) => addEventListener(type, (event) => { if (event.isTrusted) hear(event, event.composedPath().filter((one) => one.nodeType === 1)); }, true);
  if (self.origin !== ${JSON.stringify(origin)}) {
    let told = false;
    for (const type of ['click', 'keydown']) on(type, () => { if (!told) hold('elsewhere', undefined, () => self.origin); told = true; });
    return;
  }
  // At once for the first change, then at most every 50 ms.
  let resting = false, again = false;
  const changed = () => {
    again = resting;
    if (resting) return;
    resting = true;
    call('');
    setTimeout(() => { resting = false; if (again) changed(); }, 50);
  };
  new MutationObserver(changed).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const tag = (el) => String(el.localName), role = (el) => el.getAttribute('role') || '';
  const textless = ['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'hidden'];
  const isField = (el) => tag(el) === 'textarea' || (tag(el) === 'input' && !textless.includes(el.type)) || el.isContentEditable;
  const fieldOf = (path) => {
    const at = path.findIndex(isField);
    if (at < 0 || !path[at].isContentEditable) return path[at];
    return path.slice(at).findLast((el) => el.isContentEditable);
  };
  const textOf = (el) => el.isContentEditable ? el.innerText : el.value;

  // A text is told when the typing rests, when the field is left, and before anything else that the user does.
  let touched, timer;
  const flush = () => {
    clearTimeout(timer);
    const field = touched;
    touched = undefined;
    if (!field) return;
    const text = textOf(field); // The page may change it when the field is left.
    tell('text', field, () => text);
  };
  on('input', (event, path) => {
    const field = fieldOf(path);
    if (!field) return;
    if (touched !== field) flush();
    touched = field;
    clearTimeout(timer);
    timer = setTimeout(flush, 700);
  });
  on('focusout', flush);
  on('change', (event, [el]) => {
    flush();
    if (tag(el) === 'select') {
      if (el.multiple) hold('lost', undefined, () => 'choosing several entries of a list');
      else hold('select', el, () => el.selectedOptions[0] ? el.selectedOptions[0].label.trim() : '');
    } else if (el.type === 'file') hold('upload', el);
  });

  const roles = ['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'combobox'];
  const native = (el) => ['button', 'summary', 'select', 'option'].includes(tag(el)) || (['a', 'area'].includes(tag(el)) && el.hasAttribute('href')) || (tag(el) === 'input' && !isField(el));
  const isControl = (el) => native(el) || isField(el) || roles.includes(role(el)) || el.hasAttribute('tabindex') || (tag(el) === 'label' && el.control && !el.control.disabled);
  // Enter in a field makes a click on the button of its form. That click is the page's answer, not another step.
  let entered = false;
  on('mousedown', () => { entered = false; });
  on('keyup', () => { entered = false; });
  on('click', (event, path) => {
    flush();
    if (entered && event.detail === 0) return;
    const el = path.find(isControl) || path[0];
    // A click on a label is followed by one on what it belongs to; a list and a file field say what was chosen.
    if (tag(el) === 'label' || ['select', 'option'].includes(tag(el)) || el.type === 'file') return;
    if (isField(el)) {
      // That it got the keyboard is no step; that it opened a list or a calendar is.
      const field = fieldOf(path);
      if (field.ariaExpanded !== null || (field.ariaHasPopup || 'false') !== 'false') hold('click', field);
      return;
    }
    const own = tag(el) === 'input' && ['checkbox', 'radio'].includes(el.type);
    if (own) return hold(el.checked ? 'check' : 'uncheck', el); // It has its new state already.
    if (role(el) === 'radio') return hold('check', el);
    if (['checkbox', 'switch'].includes(role(el))) return hold(el.getAttribute('aria-checked') === 'true' ? 'uncheck' : 'check', el);
    hold('click', el);
  });
  on('dblclick', (event, path) => { if (!fieldOf(path)) hold('lost', undefined, () => 'a double click'); });
  on('contextmenu', () => hold('lost', undefined, () => 'a right click'));
  on('dragstart', () => hold('lost', undefined, () => 'dragging'));

  let arrows;
  on('keydown', (event, path) => {
    if (event.isComposing || event.keyCode === 229) return;
    const { key } = event, el = path[0], field = fieldOf(path);
    const held = [['Control', event.ctrlKey], ['Alt', event.altKey], ['Shift', event.shiftKey], ['Meta', event.metaKey]].filter(([, down]) => down).map(([name]) => name);
    const keys = [...held, key].join('+');
    if (field && /^Arrow(Up|Down)$/.test(key) && (role(field) === 'combobox' || field.hasAttribute('aria-autocomplete') || field.hasAttribute('aria-expanded') || field.list)) arrows = field;
    else if (key === 'Enter') {
      if (!field && native(el)) return; // It makes a click.
      flush();
      if (field && arrows === field) hold('lost', undefined, () => 'choosing with the arrow keys');
      else if (field && (tag(field) === 'textarea' || field.isContentEditable)) {
        // A new line, unless the page takes the key for itself, as a chat does.
        if (event.shiftKey) return;
        hold('maybe', field, () => keys);
        setTimeout(() => { if (event.defaultPrevented) hold('confirmed'); });
      } else {
        entered = Boolean(field);
        hold('press', field || el, () => keys);
      }
      arrows = undefined;
    } else if (key === 'Escape') { flush(); hold('press', el === document.body ? undefined : el, () => keys); }
    else if ((event.ctrlKey || event.metaKey) && key.length === 1 && !/^[acvxyz]$/i.test(key)) hold('lost', undefined, () => 'the keys ' + keys);
  });
})();
//# sourceURL=${name}`;
