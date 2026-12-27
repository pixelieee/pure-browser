// A small website for the routine tests, served from loopback. What it was sent is the truth that runs are judged by.
import { createServer } from "node:http";

const page = (title, body) => `<!doctype html><html lang="en"><title>${title}</title><body><h1>${title}</h1>${body}</body></html>`;
const form = (action, label) => `<form method="post" action="${action}">
  <label>Name <input name="name"></label> <label>Mail <input name="mail" type="email"></label>
  <label>Colour <select name="colour"><option>Red</option><option>Blue</option></select></label>
  <label><input type="checkbox" name="news" value="yes"> News</label> <button>${label}</button></form>`;

/** Runs in the page: posts JSON and gives the answer. */
const POST = "const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) });";

const PAGES = {
  // A plain form that the server answers with a redirect.
  "/form": (site) => page("New person", form("/people", site.label)),
  "/people": (site) => page("People", `<ul>${site.sent.map((one) => `<li>${one.name}</li>`).join("")}</ul><a href="/form">New person</a>`),
  // One document that builds everything itself, with ids that are new every time.
  "/app": () =>
    page(
      "Contacts",
      `<div id="root"></div><script>${POST}
      const id = () => 'r' + Math.random().toString(36).slice(2), root = document.getElementById('root'), people = [];
      const show = (html) => { root.innerHTML = html; };
      const list = () => { history.pushState({}, '', '/app');
        show('<button id="' + id() + '">New contact</button><ul>' + people.map((name) => '<li>' + name + ' <button aria-label="Rename ' + name + '">…</button></li>').join('') + '</ul>');
        root.querySelector('button').onclick = edit;
        root.querySelectorAll('li button').forEach((button, i) => { button.onclick = () => { post('/api/renamed', { name: people[i] }); }; }); };
      const edit = () => { history.pushState({}, '', '/app/new');
        show('<label>Full name <input id="' + id() + '"></label><label>City <input id="' + id() + '"></label><button id="' + id() + '" disabled>Save</button>');
        const [name, city] = root.querySelectorAll('input'), save = root.querySelector('button');
        name.oninput = () => { save.disabled = !name.value; };
        save.onclick = async () => { await post('/api/contacts', { name: name.value, city: city.value }); people.push(name.value); list(); }; };
      list();</script>`,
    ),
  // A form in a frame of the same site.
  "/framed": (site) =>
    page("Feedback", `<button>Save</button><iframe title="Your opinion" src="/frame" width="500" height="200"></iframe><p>${site.sent.length}</p>`),
  "/frame": () =>
    page(
      "Opinion",
      `<label>Opinion <input></label><button onclick="save()">Save</button><p></p><script>${POST}
      const save = async () => { await post('/api/opinions', { opinion: document.querySelector('input').value }); document.querySelector('p').textContent = 'Thank you'; };</script>`,
    ),
  // What is needed comes late, and is not ready at once.
  "/late": () =>
    page(
      "Search",
      `<div role="status">Loading</div><script>${POST}
      setTimeout(() => { document.querySelector('div').outerHTML = '<label>Word <input></label><button disabled>Look up</button><p></p>';
        setTimeout(() => { document.querySelector('button').disabled = false; }, 400);
        document.querySelector('button').onclick = () => setTimeout(async () => { await post('/api/words', { word: document.querySelector('input').value });
          document.querySelector('p').innerHTML = '<a href="/people">See people</a>'; }, 300); }, 900);</script>`,
    ),
  // Buttons that are alike, in another order every time.
  "/shop": (site) => {
    const items = site.turns++ % 2 ? ["Blue pen", "Red pen", "Rubber"] : ["Rubber", "Red pen", "Blue pen"];
    return page(
      "Shop",
      `<ul>${items.map((item) => `<li><b>${item}</b> <label>Amount <input value="1"></label> <button onclick="put(this)">Add</button></li>`).join("")}</ul>
      <script>${POST} const put = (button) => post('/api/basket', { item: button.parentNode.querySelector('b').textContent, amount: button.parentNode.querySelector('input').value });</script>`,
    );
  },
  // Which one is wanted is not said by anything that stays the same.
  "/letters": (site) =>
    page(
      "Letters",
      `<div id="root"><ul>${site.letters.map((day) => `<li><b>Day ${day}</b> <button onclick="open_(${day})">Read</button></li>`).join("")}</ul></div><script>${POST}
      const open_ = async (day) => { await post('/api/read', { day }); document.querySelector('#root').innerHTML = '<label>Title <input></label><button>Keep</button><p></p>';
        document.querySelector('#root button').onclick = async () => { await post('/api/kept', { day, title: document.querySelector('input').value }); document.querySelector('p').textContent = 'Kept'; }; };</script>`,
    ),
  // The page asks in the middle of the work.
  "/notes": () =>
    page(
      "Notes",
      `<label>Title <input></label><button onclick="drop()">Delete</button><button onclick="add()">Add note</button><p></p><script>${POST}
      const title = () => document.querySelector('input').value, say = (text) => { document.querySelector('p').textContent = text; };
      const drop = async () => { if (confirm('Delete the note ' + title() + '?')) { await fetch('/api/notes?title=' + title(), { method: 'DELETE' }); say('Deleted'); } };
      const add = async () => { await post('/api/notes', { title: title() }); say('Added'); };</script>`,
    ),
  // Its form opens in another tab.
  "/out": () => page("Start", '<a href="/form" target="_blank">Open the form</a>'),
  // Two buttons that nothing tells apart, called like what was typed; and a page that asks for a text.
  "/twins": () =>
    page(
      "Twins",
      `<label>Who <input oninput="document.querySelectorAll('button.like').forEach((one) => { one.textContent = 'Greet ' + this.value; })"></label>
      <button class="like">Greet</button><button class="like">Greet</button><button onclick="ask()">Ask</button><script>${POST}
      const ask = () => post('/api/answers', { answer: prompt('How many?'), code: prompt('Your PIN code?') });</script>`,
    ),
  "/sign-in": () =>
    page(
      "Sign in",
      '<form method="post" action="/people"><label>User <input name="name"></label><label>Password <input name="password" type="password"></label><button>Go on</button></form>',
    ),
};

/** Starts the site. `sent` has what it accepted, oldest first; `fails` makes it refuse what it is sent, and
 * `asked` is waited for before it answers a write. */
export async function startSite() {
  const site = { sent: [], label: "Save", fails: false, turns: 0, gets: [], letters: [] };
  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://site");
    const answer = (status, text, headers = {}) => response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers }).end(text);
    if (request.method === "GET") {
      site.gets.push(request.url);
      const known = PAGES[pathname] ?? (pathname.startsWith("/app/") ? PAGES["/app"] : undefined);
      return known ? answer(200, known(site)) : answer(404, "");
    }
    await site.asked?.(pathname);
    let body = "";
    for await (const chunk of request) body += chunk;
    if (site.fails) return answer(500, "");
    if (request.method === "DELETE") site.sent.push({ path: `DELETE ${pathname}`, ...Object.fromEntries(searchParams) });
    else if (pathname === "/people") site.sent.push({ path: pathname, ...Object.fromEntries(new URLSearchParams(body)) });
    else site.sent.push({ path: pathname, ...JSON.parse(body) });
    return pathname === "/people" ? answer(303, "", { location: "/people" }) : answer(200, "");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(site, {
    origin: `http://127.0.0.1:${server.address().port}`,
    /** The same site under another name, which is another origin. */
    elsewhere: `http://localhost:${server.address().port}`,
    take: () => site.sent.splice(0),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  });
}
