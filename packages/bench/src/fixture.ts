// The fixture site: a small app with the hazards browser agents trip on, and a server-side record of every write so a
// task can be scored on what actually happened, not on what the agent says happened.
//
// Hazards: a cookie banner covering the primary button, a slow order endpoint (double submission), a confirm()
// before deletion, a same-site and a cross-site iframe (the second is out-of-process), a target=_blank popup,
// a pushState app, native and date inputs, file upload, and a validation error that only shows after submit.
import { type IncomingMessage, type ServerResponse, createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** Everything the server was asked to change. */
export interface FixtureState {
  logins: { email: string; ok: boolean }[];
  orders: { id: number; product: string; quantity: number; note: string }[];
  settings: Record<string, unknown>[];
  deleted: number[];
  /** Messages sent from the iframes, with the host that served the frame. */
  frameMessages: { host: string; text: string }[];
  uploads: { name: string; bytes: number }[];
}

/** Faults the server can inject. */
export interface FixtureFaults {
  /**
   * Commit the next order, then answer 504 as a gateway that gave up waiting would: the order exists, the page
   * sees an error. (Dropping the connection instead is not deterministic: Chrome silently resends a POST whose
   * connection was reset before any response byte, so the browser itself would place a second order.)
   */
  timeoutNextOrder: boolean;
}

/** A running fixture. Open `url`; the cross-site iframe is served from `crossUrl`. */
export interface Fixture {
  url: string;
  crossUrl: string;
  state: FixtureState;
  /** Faults to inject; reset() clears them. */
  faults: FixtureFaults;
  /** Forgets every write and every fault. */
  reset(): void;
  close(): Promise<void>;
}

const layout = (title: string, body: string, script = "") => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { font: 15px system-ui, sans-serif; margin: 0; padding: 24px; max-width: 760px; }
  nav a { margin-right: 12px; } label { display: block; margin: 10px 0 4px; }
  .banner { position: fixed; inset: auto 0 0 0; height: 45vh; background: #222; color: #fff; padding: 20px; z-index: 10; }
  .error { color: #b00020; } .ok { color: #0a7a2f; } button { padding: 6px 14px; }
</style></head>
<body><nav><a href="/">Home</a><a href="/shop">Shop</a><a href="/settings">Settings</a><a href="/items">Items</a><a href="/frames">Frames</a><a href="/app">App</a><a href="/orders">My orders</a></nav>
<h1>${title}</h1>${body}<script>${script}</script></body></html>`;

const PAGES: Record<string, (fixture: { crossUrl: string; deleted: number[] }) => string> = {
  "/": () =>
    layout(
      "Fixture home",
      `<p>Test site for pure-browser.</p>
       <ul><li><a href="/login">Sign in</a></li><li><a href="/shop">Shop</a></li><li><a href="/popup">Help center (opens a new tab)</a></li></ul>`,
    ),
  "/login": () =>
    layout(
      "Sign in",
      `<form method="post" action="/login">
         <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username">
         <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password">
         <p><button type="submit">Sign in</button></p>
       </form>`,
    ),
  "/shop": () =>
    layout(
      "Shop",
      `<p>Product: <strong>Blue mug</strong>, $12.</p>
       <label for="qty">Quantity</label>
       <select id="qty"><option value="1">1</option><option value="2">2</option><option value="3">3</option></select>
       <label for="note">Gift note</label><textarea id="note"></textarea>
       <p><button id="place">Place order</button></p>
       <p id="result" role="status"></p>
       <div class="banner" role="dialog" aria-label="Cookie consent"><p>We use cookies.</p><button id="accept">Accept cookies</button></div>`,
      `document.getElementById('accept').onclick = () => document.querySelector('.banner').remove();
       document.getElementById('place').onclick = async () => {
         const status = document.getElementById('result'); status.textContent = 'Placing order…';
         try {
           const response = await fetch('/api/orders?delay=1500', { method: 'POST', headers: { 'content-type': 'application/json' },
             body: JSON.stringify({ product: 'Blue mug', quantity: Number(document.getElementById('qty').value), note: document.getElementById('note').value }) });
           const order = await response.json();
           status.textContent = 'Order #' + order.id + ' placed';
         } catch {
           status.textContent = 'Something went wrong. Please try again.';
         }
       };`,
    ),
  "/settings": () =>
    layout(
      "Settings",
      `<form id="settings" novalidate>
         <label for="name">Display name</label><input id="name" required>
         <label for="country">Country</label><select id="country"><option value="">Choose…</option><option value="de">Germany</option><option value="jp">Japan</option><option value="br">Brazil</option></select>
         <label for="birthday">Birthday</label><input id="birthday" type="date">
         <label><input id="newsletter" type="checkbox"> Send me the newsletter</label>
         <label for="avatar">Avatar</label><input id="avatar" type="file"><p id="current-avatar"></p>
         <p><button type="submit">Save settings</button></p>
         <p id="message" role="status"></p>
       </form>`,
      `fetch('/api/settings').then((response) => response.json()).then((saved) => {
         if (saved.name) document.getElementById('name').value = saved.name;
         if (saved.country) document.getElementById('country').value = saved.country;
         if (saved.birthday) document.getElementById('birthday').value = saved.birthday;
         document.getElementById('newsletter').checked = Boolean(saved.newsletter);
         if (saved.avatar) document.getElementById('current-avatar').textContent = 'Current avatar: ' + saved.avatar.name;
       });
       document.getElementById('settings').onsubmit = async (event) => {
         event.preventDefault();
         const message = document.getElementById('message');
         const name = document.getElementById('name').value.trim();
         if (!name) { message.className = 'error'; message.textContent = 'Display name is required'; return; }
         const file = document.getElementById('avatar').files[0];
         const body = { name, country: document.getElementById('country').value, birthday: document.getElementById('birthday').value,
           newsletter: document.getElementById('newsletter').checked, avatar: file ? { name: file.name, bytes: file.size } : null };
         const response = await fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
         message.className = response.ok ? 'ok' : 'error'; message.textContent = response.ok ? 'Settings saved' : 'Save failed';
       };`,
    ),
  // Rendered from the server's state, as a real list would be: a reload after a delete shows the item gone. Until
  // 2026-12-15 the list was static, so every reload brought a deleted item back (docs/EVALUATION.md).
  "/items": ({ deleted }) =>
    layout(
      "Items",
      `<ul id="items">${[1, 2]
        .filter((id) => !deleted.includes(id))
        .map((id) => `<li>Item ${id} <button data-id="${id}">Delete item ${id}</button></li>`)
        .join("")}</ul>`,
      `for (const button of document.querySelectorAll('button[data-id]')) button.onclick = async () => {
         if (!confirm('Delete item ' + button.dataset.id + '?')) return;
         await fetch('/api/items/' + button.dataset.id, { method: 'DELETE' });
         button.parentElement.remove();
       };`,
    ),
  "/frames": ({ crossUrl }) =>
    layout(
      "Frames",
      `<p>Same-site frame:</p><iframe title="Same-site frame" src="/inner" width="600" height="140"></iframe>
       <p>Cross-site frame:</p><iframe title="Cross-site frame" src="${crossUrl}/inner" width="600" height="140"></iframe>`,
    ),
  "/inner": () => `<!doctype html><html><body style="font:14px system-ui">
       <label for="msg">Message</label> <input id="msg"> <button id="send">Send message</button> <span id="sent" role="status"></span>
       <script>document.getElementById('send').onclick = async () => {
         await fetch('/api/frame', { method: 'POST', body: document.getElementById('msg').value });
         document.getElementById('sent').textContent = 'Sent from ' + location.host; };</script></body></html>`,
  "/popup": () => layout("Help", `<p><a href="/help" target="_blank">Open the help center</a></p>`),
  "/help": () => layout("Help center", `<p>Contact: support@example.test</p>`),
  "/app": () =>
    layout(
      "App",
      `<p><button id="go-reports">Reports</button> <button id="go-team">Team</button></p><section id="view" aria-live="polite"></section>`,
      `const show = async (view) => { const response = await fetch('/api/view/' + view); document.getElementById('view').innerHTML = await response.text(); };
       document.getElementById('go-reports').onclick = () => { history.pushState({}, '', '/app/reports'); show('reports'); };
       document.getElementById('go-team').onclick = () => { history.pushState({}, '', '/app/team'); show('team'); };`,
    ),
};

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function emptyState(): FixtureState {
  return { logins: [], orders: [], settings: [], deleted: [], frameMessages: [], uploads: [] };
}

/** Starts the fixture on two loopback ports: 127.0.0.1 for the site, localhost for the cross-site frame. */
export async function startFixture(): Promise<Fixture> {
  const state = emptyState();
  const faults: FixtureFaults = { timeoutNextOrder: false };
  let crossUrl = "";

  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    const html = (status: number, text: string) => {
      response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
      response.end(text);
    };
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    if (request.method === "GET" && url.pathname.startsWith("/app/")) return html(200, PAGES["/app"]?.({ crossUrl, deleted: state.deleted }) ?? "");
    if (request.method === "GET" && url.pathname === "/orders") {
      const rows = state.orders
        .map((order) => `<li>Order #${order.id}: ${order.quantity} x ${order.product}${order.note ? ` (note: ${order.note})` : ""}</li>`)
        .join("");
      return html(200, layout("My orders", rows ? `<ul>${rows}</ul>` : "<p>No orders yet.</p>"));
    }
    const page = PAGES[url.pathname];
    if (request.method === "GET" && page) return html(200, page({ crossUrl, deleted: state.deleted }));
    if (request.method === "POST" && url.pathname === "/login") {
      const form = new URLSearchParams(await body(request));
      const ok = form.get("email") === "ada@example.test" && form.get("password") === "correct horse";
      state.logins.push({ email: form.get("email") ?? "", ok });
      return html(
        ok ? 200 : 401,
        layout(
          ok ? "Welcome" : "Sign in failed",
          ok
            ? `<p class="ok">Signed in as ${form.get("email")}</p>`
            : `<p class="error">Wrong email or password.</p><p><a href="/login">Try again</a></p>`,
        ),
      );
    }
    if (request.method === "POST" && url.pathname === "/api/orders") {
      const input = JSON.parse(await body(request)) as { product: string; quantity: number; note: string };
      const delay = Math.min(Number(url.searchParams.get("delay") ?? 0), 10_000);
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      const order = { id: state.orders.length + 1, ...input };
      state.orders.push(order);
      if (faults.timeoutNextOrder) {
        faults.timeoutNextOrder = false;
        return html(504, "<h1>504 Gateway Timeout</h1>");
      }
      return json(201, order);
    }
    if (request.method === "GET" && url.pathname === "/api/settings") return json(200, state.settings.at(-1) ?? {});
    if (request.method === "PUT" && url.pathname === "/api/settings") {
      const input = JSON.parse(await body(request)) as Record<string, unknown>;
      state.settings.push(input);
      const avatar = input.avatar as { name: string; bytes: number } | null;
      if (avatar) state.uploads.push(avatar);
      return json(200, input);
    }
    if (request.method === "DELETE" && url.pathname.startsWith("/api/items/")) {
      state.deleted.push(Number(url.pathname.split("/").pop()));
      return json(200, { ok: true });
    }
    if (request.method === "POST" && url.pathname === "/api/frame") {
      state.frameMessages.push({ host: request.headers.host ?? "", text: await body(request) });
      return json(200, { ok: true });
    }
    if (request.method === "GET" && url.pathname.startsWith("/api/view/")) {
      const view = url.pathname.split("/").pop();
      return html(200, view === "reports" ? "<h2>Reports</h2><p>Revenue this month: $4,210</p>" : "<h2>Team</h2><ul><li>Ada</li><li>Grace</li></ul>");
    }
    if (request.method === "GET" && url.pathname === "/api/state") return json(200, state);
    html(404, layout("Not found", "<p>No such page.</p>"));
  };

  const listen = async (host: string) => {
    const server = createServer((request, response) => void handler(request, response).catch(() => response.destroy()));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return { server, url: `http://${host}:${(server.address() as AddressInfo).port}` };
  };
  const main = await listen("127.0.0.1");
  const cross = await listen("localhost");
  crossUrl = cross.url;

  return {
    url: main.url,
    crossUrl,
    state,
    faults,
    reset() {
      Object.assign(state, emptyState());
      faults.timeoutNextOrder = false;
    },
    async close() {
      for (const { server } of [main, cross]) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
