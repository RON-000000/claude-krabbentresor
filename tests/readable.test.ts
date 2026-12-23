import { expect, test } from 'claude-code/testing'

import { isGuess, isReleased, keepSecret, learnOpenIds, makeConfig, openOwnId, release, scrubSecrets } from '../hooks/detect'

// Harmless ids stay readable, and beside each rule a real secret of the same
// shape stays hidden. Every value is made up here, at run time: the vault is
// shared by all tests of this file, so no two tests use the same one.
const HEX = '0123456789abcdef'
const B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
let seed = 77
const pick = (abc: string, n: number) => Array.from({ length: n }, () => abc[(seed = (seed * 1103515245 + 12345) % 2147483648) % 65521 % abc.length]).join('')
const uuid = () => [8, 4, 4, 4, 12].map(n => pick(HEX, n)).join('-')
const mixed = (n: number) => 'aB3' + pick(B62, n - 3)
const cfg = makeConfig({})
const scrub = (text: string) => scrubSecrets(text, cfg)
const TAG = /\[REDACTED-SECRET-[0-9a-f]{8}\]/

type Answer = { deny?: string; result?: any; isError?: boolean }
const call = async ($: any, input: Record<string, unknown>) => (await $.tool.call(input as never)) as Answer

function host(on: any, print: (e: any) => unknown, dotenv = '') {
  on('session.cwd', () => ({ value: '/repo' }))
  on('session.root', () => ({ value: '/repo' }))
  on('fs.exists', (_: any, e: any) => ({ value: e.path === '/repo/.env' && dotenv !== '' }))
  on('fs.read', () => ({ value: dotenv }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.notice', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('tool.call', (_: any, e: any) => print(e))
}

// 31: a hook's answer { isError } does not pass the tool's output shape, a deny does
test('a failed command that prints a secret keeps its exit code and its text', async ($, on) => {
  const key = mixed(32)
  host(on, () => ({ isError: true, result: `Error: Exit code 3\ntoken: ${key}\nplain`, text: `Exit code 3\ntoken: ${key}\nplain` }))
  const r = await call($, { tool: 'Bash', command: 'x' })
  expect(r.isError).toBeUndefined()
  expect(r.deny).toContain('Exit code 3')
  expect(r.deny).toContain('plain')
  expect(r.deny).toMatch(TAG)
  expect(r.deny).not.toContain(key)
})
test('the context beside a failed command is kept, and scanned too', async ($, on) => {
  const key = mixed(32)
  host(on, () => ({ isError: true, result: `token: ${key}`, text: `token: ${key}`, context: [`note ${key} end`] }))
  const r = await call($, { tool: 'Bash', command: 'x' })
  expect(r.deny).toMatch(/note \[REDACTED-SECRET-[0-9a-f]{8}\] end/)
  expect(r.deny).not.toContain(key)
})
test('a failed command with nothing to hide is passed on as it is', async ($, on) => {
  host(on, () => ({ isError: true, result: 'Exit code 3', text: 'Exit code 3' }))
  expect((await call($, { tool: 'Bash', command: 'x' })).isError).toBe(true)
})
test('a failed command too long to scan is withheld as a deny', async ($, on) => {
  host(on, () => ({ isError: true, result: 'x'.repeat(16_000_001), text: 'x' }))
  const r = await call($, { tool: 'Bash', command: 'x' })
  expect(r.deny).toContain('withheld')
  expect(r.isError).toBeUndefined()
})

// 32, 68: session ids
test('a session id named by a bare session stays readable in the paths of Claude', () => {
  for (const path of [(u: string) => `/tmp/c/x/${u}/scratchpad/a.txt`, (u: string) => `/h/.claude/projects/p/${u}.jsonl`, (u: string) => `/x/${u}/tasks/b.output`, (u: string) => `/x/${u}/tool-results/a.txt`]) {
    const u = uuid()
    scrub(`source_session: "${u}"`)
    expect(scrub(path(u))).toBe(path(u))
    // Known from the path, it is readable under its name as well
    expect(scrub(`{"session":"${u}"}`)).toBe(`{"session":"${u}"}`)
    expect(scrub(`claude --resume ${u}`)).toContain(u)
  }
})
test('a link of the app to a session stays readable', () => {
  const link = `claude://code/continue?session=${uuid()}`
  expect(scrub(link)).toBe(link)
})
test('a session value that is in no path of Claude stays hidden, wherever it turns up', () => {
  for (const say of [(u: string) => `session: ${u}`, (u: string) => `https://x.example/a?session=${u}`]) {
    const u = uuid()
    expect(scrub(say(u))).not.toContain(u)
    expect(scrub(`got ${u} back`)).not.toContain(u)
    expect(scrub(`/srv/app/${u}/page`)).not.toContain(u)
  }
})
test('an id known from a path is still hidden in a cookie and after the name of a key', () => {
  for (const say of [(u: string) => `Cookie: session=${u}`, (u: string) => `curl -b "session=${u}" x`, (u: string) => `{"cookies":{"session":"${u}"}}`, (u: string) => `API_KEY=${u}`, (u: string) => `session_token: ${u}`, (u: string) => `auth_session: ${u}`]) {
    const u = uuid()
    scrub(`/x/${u}/tasks/b.output`)
    expect(scrub(say(u))).not.toContain(u)
    // and from then on it is a key everywhere
    expect(scrub(`/x/${u}/tasks/b.output`)).not.toContain(u)
  }
})
test('a key that is a uuid is not let go by a path', () => {
  const named = uuid()
  scrub(`api_key: ${named}`)
  expect(scrub(`/x/${named}/tasks/a`)).not.toContain(named)
  const saved = uuid()
  keepSecret(saved)
  expect(scrub(`/h/.claude/projects/p/${saved}/a`)).not.toContain(saved)
})
test('a known value that turns up after the name of a key counts as a key from then on', () => {
  // A session id first, then a key: a path does not open it any more
  const id = uuid()
  scrub(`session: ${id}`)
  scrub(`API_KEY=${id}`)
  expect(scrub(`/x/${id}/tasks/a`)).not.toContain(id)
  // Only that: another word before it changes nothing
  const other = uuid()
  scrub(`session: ${other}`)
  scrub(`see ${other}`)
  expect(scrub(`/x/${other}/tasks/a`)).toContain(other)
  // A guess first: no connector gets it back, and as a URL password it is no longer released
  const token = mixed(32)
  const tag = scrub(`x ${token}`).match(TAG)![0]
  expect(isGuess(tag)).toBe(true)
  scrub(`API_KEY=${token}`)
  expect(isGuess(tag)).toBe(false)
  scrub(`https://user:${token}@db.example/x`)
  expect(release(tag)).toBe(false)
  expect(scrub(`x ${token}`)).not.toContain(token)
})
test('the own session id is taken out of the vault, a saved key is not', () => {
  const own = uuid()
  scrub(`token: ${own}`)
  expect(scrub(`x ${own}`)).not.toContain(own)
  openOwnId(`local_${own}`)
  expect(scrub(`x ${own}`)).toContain(own)
  scrub(`Cookie: session=${own}`)
  expect(scrub(`x ${own}`)).toContain(own)
  const saved = uuid()
  keepSecret(saved)
  openOwnId(saved)
  expect(scrub(`x ${saved}`)).not.toContain(saved)
  // Only an id of that shape is taken
  const other = mixed(32)
  openOwnId(other)
  expect(scrub(`x ${other}`)).not.toContain(other)
})
test('the ids of this session are learned at the start and again after /clear', async ($, on) => {
  const [first, hosted, second] = [uuid(), uuid(), uuid()]
  let id = first
  let out = ''
  host(on, () => ({ result: out }))
  on('session.id', () => ({ value: id }))
  on('env.get', (_: any, e: any) => ({ value: e.name === 'CLAUDE_CODE_HOST_SESSION_ID' ? `local_${hosted}` : undefined }))
  on('store.get', () => ({ value: undefined, version: 0 }))
  on('tool.register', () => ({ value: undefined }))
  on('command.register', () => ({ value: undefined }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', (_: any, e: any) => e)
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true } as never)
  out = `session: ${first}\nsession: ${hosted}\nsession: ${second}`
  const shown = (await call($, { tool: 'Bash', command: 'x' })).result
  expect(shown).toContain(first)
  expect(shown).toContain(hosted)
  expect(shown).not.toContain(second)
  id = second
  await $.turn.start({ turnId: 't2', text: 'x' } as never)
  expect((await call($, { tool: 'Bash', command: 'x' })).result).toContain(second)
})
test('a cache key, a nonce and an idempotency key do not hide the value elsewhere', () => {
  for (const name of ['cacheKey', 'Cache key', 'cache_key', 'nonce', 'idempotency_key', 'Idempotency-Key']) {
    for (const v of [uuid(), 'a1' + pick(HEX, 30)]) {
      scrub(`${name}: ${v}`)
      expect(scrub(`/repo/.cache/${v}/out.js`)).toBe(`/repo/.cache/${v}/out.js`)
      expect(scrub(`${name}: ${v}\n/repo/.cache/${v}/out.js`)).toContain(`/repo/.cache/${v}/out.js`)
    }
  }
})
test('a key of the same shape is hidden everywhere, also when its name only ends like a cache key', () => {
  for (const name of ['api_key', 'token', 'key', 'secret', 'secret_nonce', 'auth-cache-key']) {
    for (const v of [uuid(), 'a1' + pick(HEX, 30)]) {
      scrub(`${name}: ${v}`)
      expect(scrub(`/repo/.cache/${v}/out.js`)).not.toContain(v)
    }
  }
  // Mixed case is no hash: hidden everywhere, whatever stands before it
  const m = mixed(32)
  scrub(`cacheKey: ${m}`)
  expect(scrub(`x ${m}`)).not.toContain(m)
})

// 33: ids of files and of Claude
test('the id in a Google link is readable, and so is the same id beside it', () => {
  for (const link of ['https://docs.google.com/document/d/ID/edit', 'https://docs.google.com/spreadsheets/u/0/d/ID/edit#gid=0', 'https://docs.google.com/forms/d/e/ID/viewform', 'https://drive.google.com/file/d/ID/view', 'https://drive.google.com/drive/folders/ID', 'https://drive.google.com/open?id=ID', 'https:\\/\\/docs.google.com\\/document\\/d\\/ID\\/edit']) {
    const id = '1' + mixed(43)
    const text = `{"id":"${id}","url":"${link.replace('ID', id)}"}`
    expect(scrub(text)).toBe(text)
  }
})
test('a key in another link, in the query of a Google link or already known is hidden', () => {
  for (const link of ['https://evil.example/docs.google.com/document/d/ID/edit', 'https://docs.google.com.evil.example/document/d/ID', 'https://docs.google.com@evil.example/document/d/ID', 'https://drive.google.com/open?token=ID', 'https://docs.google.com/document/d/abc?key=ID']) {
    const id = mixed(44)
    expect(scrub(link.replace('ID', id))).not.toContain(id)
  }
  const known = mixed(44)
  scrub(`log ${known}`)
  expect(scrub(`https://docs.google.com/document/d/${known}/edit`)).not.toContain(known)
  const google = 'AI' + 'za' + mixed(35)
  expect(scrub(`https://docs.google.com/document/d/${google}/edit`)).not.toContain(google)
  const named = mixed(44)
  expect(scrub(`https://docs.google.com/document/d/${named}/edit\nAPI_KEY=${named}`).split('API_KEY=')[1]).not.toContain(named)
})
test('ids of agents, skills and cloud sessions are readable, longer or named ones are not', () => {
  for (const p of ['agent', 'skill', 'cse']) {
    const id = `${p}_01${mixed(22)}`
    expect(scrub(`made ${id} now`)).toContain(id)
    const long = `${p}_01${mixed(30)}`
    expect(scrub(`made ${long} now`)).not.toContain(long)
    const key = `${p}_01${mixed(22)}`
    expect(scrub(`API_KEY=${key}`)).not.toContain(key)
  }
})

function drive(on: any, found: unknown, got: any[], dotenv = '') {
  host(on, (e: any) => {
    if (e.tool === 'Bash') return { result: 'ok' }
    if (/search/.test(e.tool)) return { result: found }
    got.push(e)
    return { result: `read ${e.fileId}` }
  }, dotenv)
}
test('an id a connector handed out goes back to that connector', async ($, on) => {
  const id = '1' + mixed(32)
  const got: any[] = []
  drive(on, { files: [{ id, title: 'Offerte' }] }, got)
  const tag = (await call($, { tool: 'mcp__drive__search_files', query: 'x' })).result.files[0].id
  expect(tag).toMatch(TAG)
  const r = await call($, { tool: 'mcp__drive__read_file', fileId: tag, more: { ids: [tag] } })
  expect(got[0].fileId).toBe(id)
  expect(got[0].more.ids[0]).toBe(id)
  expect(r.result).not.toContain(id)
})
test('it goes to no other connector, into no text and under no other name', async ($, on) => {
  const id = '1' + mixed(32)
  const got: any[] = []
  drive(on, `id ${id}`, got)
  const tag = (await call($, { tool: 'mcp__drive__search_files', query: 'x' })).result.match(TAG)[0]
  await call($, { tool: 'mcp__mail__read', fileId: tag })
  await call($, { tool: 'mcp__drive__x__read', fileId: tag })
  await call($, { tool: 'mcp__drive__send', body: tag, paid: tag, fileId: `see ${tag}` })
  expect(JSON.stringify(got)).not.toContain(id)
})
test('a key with a name or of a known service never goes back to a connector', async ($, on) => {
  const [named, vendor, saved] = [mixed(33), 'gh' + 'p_' + mixed(36), mixed(33)]
  const got: any[] = []
  drive(on, `api_key: ${named}\n${vendor}\nx ${saved}`, got, `SERVICE_KEY=${saved}`)
  await call($, { tool: 'Bash', command: 'cat .env' })
  const tags = (await call($, { tool: 'mcp__drive__search_files', query: 'x' })).result.match(new RegExp(TAG, 'g'))
  expect(tags.length).toBe(3)
  for (const tag of tags) await call($, { tool: 'mcp__drive__read_file', fileId: tag })
  for (const v of [named, vendor, saved]) expect(JSON.stringify(got)).not.toContain(v)
})
test('with «restoreInToolInputs» off nothing goes back to a connector', { options: { restoreInToolInputs: false } }, async ($, on) => {
  const id = '1' + mixed(32)
  const got: any[] = []
  drive(on, `id ${id}`, got)
  const tag = (await call($, { tool: 'mcp__drive__search_files', query: 'x' })).result.match(TAG)[0]
  await call($, { tool: 'mcp__drive__read_file', fileId: tag })
  expect(got[0].fileId).toBe(tag)
})

// 34: development values in .env
test('a standard word and a plain address in .env do not hide the same text elsewhere', async ($, on) => {
  const env = 'DB_PASSWORD=postgres\nAUTH_X=localhost\nAUTH_URL=http://localhost:3000\nNEXT_PUBLIC_MAP_KEY=landkarte-hell\n'
  const other = 'node_modules/postgres/index.js\nimage: postgres:16\nready on http://localhost:3000/login\nstyle landkarte-hell'
  host(on, (e: any) => ({ result: e.command === 'cat .env' ? env : other }), env)
  const shown = (await call($, { tool: 'Bash', command: 'cat .env' })).result
  expect(shown).toMatch(/DB_PASSWORD=\[REDACTED/)
  expect(shown).toMatch(/AUTH_X=\[REDACTED/)
  expect(shown).toContain('AUTH_URL=http://localhost:3000')
  expect((await call($, { tool: 'Bash', command: 'ls' })).result).toBe(other)
  expect(scrub('postgres://app:postgres@db:5432/x')).not.toContain(':postgres@')
})
test('real values of similar shape in .env stay hidden everywhere', async ($, on) => {
  const values: Record<string, string> = {
    ADMIN_PASS: 'korrekt' + 'pferdbatterie',
    DB_PASSWORD: 'postgres' + 'geheim',
    USER_PASSWORD: 'Post' + 'gres',
    DATABASE_AUTH: 'postgres://app:sommer' + 'haus@db.example/x',
    HOOK_WEBHOOK: 'https://hooks.example/run/' + uuid(),
    CI_WEBHOOK: 'https://hooks.example/wal' + 'dweg',
    SIGNED_AUTH: 'http://localhost:3000/a?t=wiesen' + 'grund',
    PUBLIC_CLIENT_SECRET: 'berg' + 'seeufer',
    REPUBLIC_KEY: 'stein' + 'bruchkante',
  }
  const env = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n')
  host(on, (e: any) => ({ result: e.command === 'cat .env' ? env : Object.values(values).map(v => `x ${v} y`).join('\n') }), env)
  for (const command of ['cat .env', 'ls']) {
    const shown = (await call($, { tool: 'Bash', command })).result
    for (const v of Object.values(values)) expect(shown).not.toContain(v)
  }
})
test('a standard word entered in the box is hidden everywhere', () => {
  keepSecret('minio' + 'admin')
  expect(scrub('user ' + 'minio' + 'admin')).toMatch(TAG)
})

// 37: «Kein Geheimnis»
test('a released value is readable, a known key cannot be released', () => {
  const guess = mixed(32)
  const tag = scrub(`x ${guess}`).match(TAG)![0]
  expect(release(tag)).toBe(true)
  expect(isReleased(guess)).toBe(true)
  expect(scrub(`x ${guess}, API_KEY=${guess}`)).toBe(`x ${guess}, API_KEY=${guess}`)
  const vendor = 'gh' + 'p_' + mixed(36)
  const saved = mixed(32)
  for (const t of [scrub(vendor), keepSecret(saved), scrub(`password: ${mixed(12)}`).match(TAG)![0]]) expect(release(t)).toBe(false)
  expect(scrub(`${vendor} ${saved}`)).not.toContain(vendor)
  expect(scrub(`${vendor} ${saved}`)).not.toContain(saved)
  // Released, and then entered as a key: hidden again
  keepSecret(guess)
  expect(scrub(`x ${guess}`)).not.toContain(guess)
  expect(release(tag)).toBe(false)
})

const pane = async ($: any) => $.ui.mount({ plugin: 'krabbentresor', surface: 'terminal', component: 'Pane', requestId: 'krabbentresor-hidden', props: { title: 'x', isFocused: true, bodyColumns: 100, placement: 'dock' } } as never)
const textOf = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => String(t.text)).join('\n')
test('/secrets lists what is hidden and gives a button only where it was a guess', async ($, on) => {
  const [id, vendor] = [mixed(40), 'gh' + 'p_' + mixed(36)]
  host(on, () => ({ result: `build_ref: ${id}\n${vendor}` }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const shown = (await call($, { tool: 'Bash', command: 'x' })).result
  const tag = shown.match(TAG)[0]
  await $.command.run({ command: 'secrets', args: '' } as never)
  const ui = await pane($)
  const text = await textOf(ui)
  expect(text).toContain('build_ref')
  expect(text).toContain('40 Zeichen')
  expect(text).toContain(`${id.slice(0, 3)}…${id.slice(-3)}`)
  expect(text).not.toContain(id)
  expect(text).not.toContain(vendor.slice(-3))
  const mine = await ui.findAll({ type: 'Button', key: `frei-${tag}` })
  expect(mine.length).toBe(1)
  expect((await ui.findAll({ type: 'Button', key: `frei-${shown.match(new RegExp(TAG, 'g'))[1]}` })).length).toBe(0)
  await ui.press({ key: `frei-${tag}` })
  const again = (await call($, { tool: 'Bash', command: 'x' })).result
  expect(again).toContain(id)
  expect(again).not.toContain(vendor)
  await ui.unmount()
})
