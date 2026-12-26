// BU2 (R101) in a REAL Chromium: the page view tells what each control accepts, and a slider / colour / date can be set through fill and read back. The forms are our own pages
// (the original's test is a unit of its serializer, not a page), driven through the observer, Input and the same trusted-input path as every other action.
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { Input } from '../../src/cdp/input/input'
import { FrameRegistry } from '../../src/cdp/observer/frames'
import { Observer } from '../../src/cdp/observer/observer'
import { setWindowedSnapshot } from '../../src/cdp/windowed/switch'
import { realChromium, type RealChromium, type RealPage } from '../helpers/real-chromium'

let chrome: RealChromium | undefined
let server: { url(name: string): string; close(): Promise<void> } | undefined
beforeAll(async () => {
  chrome = await realChromium()
  if (chrome) server = await serve()
}, 60_000)
afterAll(async () => {
  await chrome?.close()
  await server?.close()
})
afterEach(() => {
  setWindowedSnapshot(undefined)
  delete process.env.ACIRA_FIELD_FACTS
})

const run = (name: string, fn: () => Promise<void>, timeout = 60_000) =>
  test(name, async (ctx) => {
    if (!chrome || !server) return ctx.skip()
    await fn()
  }, timeout)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const FORM = `<!doctype html><title>Every input</title><style>body{font:14px sans-serif} label{display:block;margin:4px 0}</style>
<form onsubmit="return false">
<label>Full name <input id=name placeholder="Your name"></label>
<label>E-mail <input id=email type=email required></label>
<label>Age <input id=age type=number min=18 max=99 step=1></label>
<label>Zip code <input id=zip pattern="[0-9]{5}" maxlength=5 inputmode=numeric></label>
<label>Birthday <input id=bday type=date min=1900-01-01></label>
<label>Alarm <input id=alarm type=time></label>
<label>Meeting <input id=meet type=datetime-local></label>
<label>Start month <input id=month type=month></label>
<label>Start week <input id=week type=week></label>
<label>Price <input id=price type=range min=10 max=90 step=5 value=50></label>
<label>Big range <input id=big type=range min=0 max=100000 step=1 value=0></label>
<label>Controlled <input id=ctl type=range min=0 max=100 value=20></label> <output id=out>20</output>
<label>Colour <input id=colour type=color value="#000000"></label>
<label>Resume <input id=file type=file accept=".pdf,image/*" multiple></label>
<label>Country <select id=country><option>FR<option>DE<option>US</select></label>
<label>Locked <input id=locked value=abc readonly></label>
<label>Off <input id=off value=xyz disabled></label>
<label>Agree <input type=checkbox id=agree checked></label>
<label>Password <input type=password id=pw pattern=".{8,}" maxlength=64 placeholder="min 8 characters" autocomplete=current-password value="hunter2-secret"></label>
<label>One-time code <input id=otp autocomplete=one-time-code maxlength=6 inputmode=numeric value=493021></label>
<label>Card number <input id=cc autocomplete=cc-number maxlength=19 placeholder="4242 4242 4242 4242" value=4242424242424242></label>
<label>CVV <input id=cvv autocomplete=cc-csc maxlength=4 value=737></label>
</form>
<script>
// A framework-style controlled input: like React, it tracks the value through an own property on the node and only reacts to an 'input' event when the real value differs from the
// tracked one. A plain script write (el.value = x) is invisible to it; the native setter or a real user gesture is not. It mirrors the value into <output>.
(function(){
  var el=document.getElementById('ctl'),out=document.getElementById('out'),proto=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value'),tracked=el.value;
  Object.defineProperty(el,'value',{configurable:true,get:function(){return proto.get.call(el)},set:function(v){proto.set.call(el,v);tracked=String(v)}});
  window.__changes=0;
  el.addEventListener('input',function(){var v=proto.get.call(el);if(v!==tracked){tracked=v;window.__changes++;out.textContent=v}});
})();
</script>`

async function serve(): Promise<NonNullable<typeof server>> {
  const http = await import('node:http')
  const pages: Record<string, string> = {
    'form.html': FORM,
    'login.html': `<!doctype html><title>Sign in</title><h1>Sign in</h1><label>E-mail <input type=email name=email autocomplete=username></label><label>Password <input type=password name=pw autocomplete=current-password></label><button>Sign in</button>`,
    'search.html': `<!doctype html><title>Search</title><h1>Flights</h1><label>From <input name=from placeholder="City or airport"></label><label>To <input name=to placeholder="City or airport"></label><label>Depart <input type=date name=d min=2026-01-01></label><label>Return <input type=date name=r></label><label>Passengers <input type=number min=1 max=9 value=1></label><select name=cabin><option>Economy<option>Business</select><button>Search</button>`,
  }
  const s = http.createServer((req, res) => {
    const html = pages[decodeURIComponent((req.url ?? '/').split('?')[0]!.replace(/^\//, ''))]
    res.writeHead(html ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html ?? 'not found')
  })
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))
  const port = (s.address() as { port: number }).port
  return { url: (name) => `http://localhost:${port}/${name}`, close: () => new Promise<void>((resolve) => s.close(() => resolve())) }
}

interface Opened {
  p: RealPage
  observer: Observer
  input: Input
}
async function open(name: string): Promise<Opened> {
  const url = server!.url(name)
  const p = await chrome!.open(url, { sessions: true, viewport: { width: 1000, height: 1400 } })
  const frames = new FrameRegistry(p.transport)
  await frames.enable()
  await sleep(300)
  const port: any = { getSession: async () => ({ session: p.api, sessionId: '', url }), currentUrl: async () => url }
  const observer = new Observer(port, frames)
  return { p, observer, input: new Input(observer as never, port) }
}
const lineOf = (text: string, needle: string): string => {
  // accessible names of labelled fields end with a space ("Full name "): compared without it
  const line = text.split('\n').find((l) => l.replace(/ "/g, '"').includes(needle))
  if (!line) throw new Error(`no line for ${needle}\n${text}`)
  return line
}
const refOf = (text: string, needle: string): string => /\[ref=(e\d+)\]/.exec(lineOf(text, needle))![1]!

describe('BU2 field facts and value controls, real Chromium', () => {
  run('a form with every input type shows the right facts on each control line', async () => {
    const { p, observer } = await open('form.html')
    const { text } = await observer.snapshot()
    const has = (needle: string, ...facts: string[]) => {
      const line = lineOf(text, needle)
      for (const f of facts) expect(line, line).toContain(f)
    }
    has('"E-mail"', 'type=email')
    has('"Age"', 'type=number', 'min=18', 'max=99', 'step=1')
    has('"Zip code"', 'pattern="[0-9]{5}"', 'maxlength=5', 'inputmode=numeric')
    has('"Birthday"', 'type=date', 'format=YYYY-MM-DD', 'min=1900-01-01')
    has('"Alarm"', 'format=HH:MM')
    has('"Meeting"', 'format=YYYY-MM-DDTHH:MM')
    has('"Start month"', 'format=YYYY-MM')
    has('"Start week"', 'format=YYYY-W##')
    has('"Price"', 'type=range', 'min=10', 'max=90', 'step=5', 'value=50')
    has('"Full name"', 'placeholder="Your name"')
    has('"Resume"', 'type=file', 'accept=".pdf,image/*"', 'multiple=true')
    has('"Locked"', 'readonly=true', '"abc"')
    has('"Country"', 'options=3')
    // the line that already said required / disabled / checked still does; nothing is printed twice
    expect(lineOf(text, '"E-mail"')).toContain('[required]')
    expect(lineOf(text, '"Off"')).toContain('[disabled]')
    expect(lineOf(text, '"Agree"')).toContain('[checked]')
    expect(lineOf(text, '"Agree"')).not.toContain('(')
    await p.close()
  })

  run('secret fields: kind and state only, no value, no pattern / length / placeholder', async () => {
    const { p, observer } = await open('form.html')
    const { text } = await observer.snapshot()
    for (const [needle, kind] of [['"Password"', 'password'], ['"One-time code"', 'one-time-code'], ['"Card number"', 'card'], ['"CVV"', 'card']] as const) {
      const line = lineOf(text, needle)
      expect(line, line).toContain(`(kind=${kind})`)
      for (const leak of ['pattern', 'maxlength', 'placeholder', 'inputmode', 'autocomplete', 'min 8', '4242', 'hunter2', '493021', '737']) expect(line, line).not.toContain(leak)
    }
    expect(text).not.toContain('hunter2-secret')
    expect(text).not.toContain('4242424242424242')
    await p.close()
  })

  run('a date, time, datetime, month and week typed in the stated format are accepted and read back', async () => {
    const { p, observer, input } = await open('form.html')
    const { text } = await observer.snapshot()
    for (const [needle, value, id] of [['"Birthday"', '2026-03-14', 'bday'], ['"Alarm"', '18:30', 'alarm'], ['"Meeting"', '2026-03-14T18:30', 'meet'], ['"Start month"', '2026-03', 'month'], ['"Start week"', '2026-W11', 'week']] as const) {
      const out = await input.fill(refOf(text, needle), value)
      expect(out.verified, `${id}: ${JSON.stringify(out)}`).toBe(true)
      expect(await p.evaluate<string>(`document.getElementById('${id}').value`)).toBe(value)
    }
    await p.close()
  })

  run('a range slider: middle, min, max (arrow keys / Home / End), read back; a wide span by the setter', async () => {
    const { p, observer, input } = await open('form.html')
    const { text } = await observer.snapshot()
    const price = refOf(text, '"Price"')
    const val = (id: string) => p.evaluate<string>(`document.getElementById('${id}').value`)
    const mid = await input.fill(price, '70')
    expect(mid).toMatchObject({ verified: true, held: '70', method: 'arrows' })
    expect(await val('price')).toBe('70')
    const low = await input.fill(price, '10')
    expect(low).toMatchObject({ verified: true, held: '10', method: 'arrows' })
    const high = await input.fill(price, '90')
    expect(high).toMatchObject({ verified: true, held: '90', method: 'arrows' })
    // asked beyond max: the control clamps; the step is NOT reported as done as asked, and the result says what it holds
    const over = await input.fill(price, '500')
    expect(over).toMatchObject({ verified: false, held: '90', asked: '500' })
    const big = await input.fill(refOf(text, '"Big range"'), '54321')
    expect(big).toMatchObject({ verified: true, held: '54321', method: 'setter' })
    expect(await val('big')).toBe('54321')
    await expect(input.fill(price, 'lots')).rejects.toThrow(/not a number/)
    await p.close()
  })

  run('a framework-style controlled slider still updates (keys and setter both reach its input handler)', async () => {
    const { p, observer, input } = await open('form.html')
    const { text } = await observer.snapshot()
    const ctl = refOf(text, '"Controlled"')
    const out = () => p.evaluate<string>(`document.getElementById('out').textContent`)
    expect((await input.fill(ctl, '25')).method).toBe('arrows')
    expect(await out()).toBe('25')
    expect((await input.fill(ctl, '75')).method).toBe('setter')
    expect(await out()).toBe('75')
    expect(Number(await p.evaluate<string>('window.__changes'))).toBeGreaterThanOrEqual(2)
    await p.close()
  })

  run('a colour input is set from #RRGGBB (or #RGB) and read back', async () => {
    const { p, observer, input } = await open('form.html')
    const { text } = await observer.snapshot()
    const colour = refOf(text, '"Colour"')
    expect(await input.fill(colour, '#FF8800')).toMatchObject({ verified: true, held: '#ff8800', method: 'setter' })
    expect(await input.fill(colour, '0af')).toMatchObject({ verified: true, held: '#00aaff' })
    expect(await p.evaluate<string>(`document.getElementById('colour').value`)).toBe('#00aaff')
    await expect(input.fill(colour, 'orange')).rejects.toThrow(/#RRGGBB/)
    await p.close()
  })

  run('a disabled and a read-only field are reported and not typed into', async () => {
    const { p, observer, input } = await open('form.html')
    const { text } = await observer.snapshot()
    await expect(input.fill(refOf(text, '"Off"'), 'new')).rejects.toThrow(/disabled/)
    await expect(input.fill(refOf(text, '"Locked"'), 'new')).rejects.toThrow(/read-only/)
    expect(await p.evaluate<string>(`document.getElementById('off').value`)).toBe('xyz')
    expect(await p.evaluate<string>(`document.getElementById('locked').value`)).toBe('abc')
    await p.close()
  })

  run('the live-input-value page of the original test (test_dom_live_input_value.py): values, secrets, ticked state', async () => {
    const live = `<!doctype html><title>Prefilled form</title><body>
<label for=name>Name</label><input id=name type=text placeholder="Your name"><label for=notes>Notes</label><textarea id=notes></textarea>
<input id=secret type=password><input id=otp type=text autocomplete=one-time-code><input id=card type=text autocomplete=cc-number>
<input id=agree type=checkbox checked aria-label=agree><input id=news type=checkbox aria-label=news>
<script>document.getElementById('name').value='Ada Lovelace';document.getElementById('notes').value='call back tuesday';document.getElementById('secret').value='hunter2';document.getElementById('otp').value='493021';document.getElementById('card').value='4242424242424242';document.getElementById('agree').checked=false;document.getElementById('news').checked=true;</script></body>`
    const { p, observer } = await open('form.html')
    await p.page.setContent(live)
    await sleep(200)
    const { text } = await observer.snapshot()
    expect(text).toContain('Ada Lovelace')
    expect(text).toContain('call back tuesday')
    for (const secret of ['hunter2', '493021', '4242424242424242']) expect(text).not.toContain(secret)
    expect(lineOf(text, '"agree"')).not.toContain('[checked]')
    expect(lineOf(text, '"news"')).toContain('[checked]')
    await p.close()
  })

  run('the windowed outline (switch on) shows the same facts, secrets by kind', async () => {
    setWindowedSnapshot('near')
    const { p, observer } = await open('form.html')
    const { text } = await observer.snapshot()
    expect(lineOf(text, 'Birthday')).toContain('format=YYYY-MM-DD')
    expect(lineOf(text, 'Zip code')).toContain('maxlength=5')
    expect(lineOf(text, 'Password')).toContain('(kind=password)')
    expect(lineOf(text, 'Password')).not.toContain('pattern')
    expect(text).not.toContain('hunter2-secret')
    await p.close()
  })

  run('size of the page view with and without the facts (three pages)', async () => {
    const rows: string[] = ['page            | without | with  | growth']
    for (const name of ['login.html', 'search.html', 'form.html']) {
      process.env.ACIRA_FIELD_FACTS = '0'
      const a = await open(name)
      const off = (await a.observer.snapshot()).text.length
      await a.p.close()
      delete process.env.ACIRA_FIELD_FACTS
      const b = await open(name)
      const on = (await b.observer.snapshot()).text.length
      await b.p.close()
      rows.push(`${name.padEnd(15)} | ${String(off).padStart(7)} | ${String(on).padStart(5)} | +${on - off} chars (${Math.round(((on - off) / off) * 100)}%)`)
      expect(on).toBeGreaterThanOrEqual(off)
    }
    console.log(`\n${rows.join('\n')}`)
  }, 120_000)
})
