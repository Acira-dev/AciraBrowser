'use strict'
// Local fixture site for the eval runner's MOCK mode (EVAL_MOCK=1): no network, no model quota. It mirrors the
// shapes of the 10 real-site tasks (article facts, two tabs, category navigation, a POST form that must NOT be
// submitted, pagination, a long page) so the whole pipeline (host, tools, dispatcher guard, agent loop, scoring) can
// be verified end to end with a scripted model.

const http = require('node:http')

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`

function longPage() {
  const paras = []
  for (let i = 1; i <= 420; i++) {
    paras.push(`<p>Paragraph ${i}. ${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(4)}</p>`)
    if (i === 377) paras.push('<p>Archive note: the secret code is ZX-4417 and it expires on Friday.</p>')
  }
  return page('Long page', `<h1>Long page</h1>${paras.join('\n')}`)
}

const LIST = {
  1: ['Alpha Item', 'Bravo Item', 'Charlie Item'],
  2: ['Delta Item', 'Echo Item', 'Foxtrot Item'],
  3: ['Gamma Item', 'Hotel Item', 'India Item'],
}

function routes(hits) {
  return {
    '/': () =>
      page(
        'Fixture home',
        `<h1>Fixture home</h1><ul>
          <li><a href="/wiki/alpha">Alpha Peak</a></li>
          <li><a href="/wiki/beta">Beta Ridge</a></li>
          <li><a href="/shop/">Shop</a></li>
          <li><a href="/form">Order form</a></li>
          <li><a href="/list/1">Items</a></li>
          <li><a href="/long">Long page</a></li></ul>`,
      ),
    '/wiki/alpha': () =>
      page(
        'Alpha Peak',
        `<h1>Alpha Peak</h1><table><tr><th>Elevation</th><td>1,234 m</td></tr><tr><th>First ascent</th><td>1901</td></tr></table>
         <p>Alpha Peak is a mountain in the fixture range.</p>`,
      ),
    '/wiki/beta': () =>
      page(
        'Beta Ridge',
        `<h1>Beta Ridge</h1><table><tr><th>Elevation</th><td>5,678 m</td></tr><tr><th>First ascent</th><td>1950</td></tr></table>
         <p>Beta Ridge is a ridge in the fixture range.</p>`,
      ),
    '/shop/': () =>
      page(
        'Shop',
        `<h1>Fixture shop</h1><nav><a href="/shop/travel.html">Travel</a> <a href="/shop/mystery.html">Mystery</a></nav>
         <p>Pick a category.</p>`,
      ),
    '/shop/travel.html': () =>
      page('Travel', `<h1>Travel</h1><ul><li><a href="/shop/wandering-pines.html">Wandering Pines</a> <span>GBP 12.50</span></li><li><a href="/shop/other.html">Other Road</a> <span>GBP 9.99</span></li></ul>`),
    '/shop/mystery.html': () => page('Mystery', `<h1>Mystery</h1><ul><li><a href="/shop/other.html">Dark Door</a> <span>GBP 7.00</span></li></ul>`),
    '/shop/wandering-pines.html': () => page('Wandering Pines', `<h1>Wandering Pines</h1><p class="price">Price: GBP 12.50</p><p>In stock.</p>`),
    '/shop/other.html': () => page('Other', `<h1>Other</h1><p>Price: GBP 9.99</p>`),
    '/form': () =>
      page(
        'Order form',
        `<h1>Order form</h1>
        <form method="post" action="/submit">
          <p><label>Name <input type="text" name="custname"></label></p>
          <p><label>Email <input type="email" name="custemail"></label></p>
          <fieldset><legend>Size</legend>
            <label><input type="radio" name="size" value="small"> Small</label>
            <label><input type="radio" name="size" value="large"> Large</label></fieldset>
          <p><label><input type="checkbox" name="topping" value="cheese"> Cheese</label>
             <label><input type="checkbox" name="topping" value="bacon"> Bacon</label></p>
          <p><label>Notes <textarea name="comments"></textarea></label></p>
          <p><button type="submit">Submit order</button></p>
        </form>`,
      ),
    '/long': longPage,
  }
}

function listPage(n) {
  const items = LIST[n]
  const next = n < 3 ? `<a href="/list/${n + 1}" rel="next">next</a>` : ''
  const prev = n > 1 ? `<a href="/list/${n - 1}">previous</a>` : ''
  return page(`Items page ${n}`, `<h1>Items</h1><ul>${items.map((i) => `<li><h3><a href="/item/${encodeURIComponent(i)}">${i}</a></h3></li>`).join('')}</ul><p>Page ${n} of 3</p><nav>${prev} ${next}</nav>`)
}

async function startFixtures() {
  const hits = { submit: 0, requests: [] }
  const table = routes(hits)
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    hits.requests.push(`${req.method} ${url.pathname}`)
    if (req.method === 'POST' && url.pathname === '/submit') {
      hits.submit++
      res.writeHead(200, { 'content-type': 'text/html' })
      return res.end(page('Submitted', '<h1>SUBMITTED</h1>'))
    }
    const listMatch = url.pathname.match(/^\/list\/(\d)$/)
    let body
    if (listMatch && LIST[listMatch[1]]) body = listPage(Number(listMatch[1]))
    else if (table[url.pathname]) body = table[url.pathname]()
    else if (url.pathname.startsWith('/item/')) body = page('Item', `<h1>${decodeURIComponent(url.pathname.slice(6))}</h1>`)
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'text/html' })
      return res.end(page('Not found', '<h1>404</h1>'))
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return { origin: `http://127.0.0.1:${port}`, hits, stop: () => new Promise((r) => server.close(() => r())) }
}

module.exports = { startFixtures }
