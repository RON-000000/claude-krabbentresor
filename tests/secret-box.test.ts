import { expect, test } from 'claude-code/testing'

import { fromMsys, isAbsolute, isEnvFile, isNotARepo, lexical, withoutData } from '../hooks/commit-guard'
import { isNotFound, WAITS } from '../hooks/register'
import { makeConfig, scrubSecrets } from '../hooks/detect'
import { psPlain } from '../hooks/redact'

// Fake keys, built at run time so no key-shaped string sits in the repo
const STRIPE = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8J9k0L1m2'
const WEAK = 'hunter' + '2hunter2' // a short password the detector alone would miss

type Answer = { deny?: string; result?: unknown }
const call = async ($: any, input: Record<string, unknown>) => (await $.tool.call(input as never)) as Answer

// Stand in for Claude Code beneath the mod: the tool "prints" `output`,
// git reports `staged`, and .env holds `dotenv`.
function stubs(on: any, opts: { output?: string; staged?: string; dotenv?: string; seen?: string[]; cwd?: string; looked?: string[] } = {}) {
  on('tool.call', (_$: unknown, e: Record<string, unknown>) => {
    opts.seen?.push(String(e.command ?? ''))
    return { result: opts.output ?? 'ran' }
  })
  // git -z: one name per NUL
  on('process.run', () => ({ value: { exitCode: 0, stdout: (opts.staged ?? '').replace(/\n/g, '\0'), stderr: '' } }))
  on('session.cwd', () => ({ value: opts.cwd ?? '/repo' }))
  on('fs.exists', (_$: unknown, e: { path: string }) => {
    opts.looked?.push(e.path)
    return { value: opts.dotenv !== undefined }
  })
  on('fs.read', () => ({ value: opts.dotenv ?? '' }))
}

// What is blocked, and what now runs (with its output hidden instead)
const GUARD: [string, string, boolean][] = [
  ['cat .env runs', 'cat .env', false],
  ['source .env runs', 'source .env && node app.js', false],
  ['git add -f .env', 'git add -f .env', true],
  ['git add .env.local', 'git add .env.local', true],
  ['git add .env.example', 'git add .env.example', false],
  ['git status', 'git status', false],
]
for (const [name, command, isBlocked] of GUARD) {
  test(name, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(isBlocked)
  })
}

// Every token has one reading: a regex with two readings per token never
// returns on this (2^75 paths) and the test times out
test('a long command of repeated wrappers and options is checked at once', async ($, on) => {
  gitStub(on, {})
  const command = 'env -- '.repeat(25) + 'env -u env '.repeat(25) + 'git ' + '-c -c '.repeat(25) + 'log'
  expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(false)
})

// git add of a .env is refused on the words alone, with the same reach
for (const [name, command, isBlocked] of [
  ['an inline variable before git add .env', 'GIT_TRACE=0 git add -f .env', true],
  ['git add .env after then', 'if true; then git add .env; fi', true],
  ['xargs -0 running git add on .env', "printf '%s\\0' .env | xargs -0 git add", true],
  ['git add .env in a while loop', 'while git add .env; do :; done', true],
  ['an echo that mentions add and .env', 'echo add .env', false],
  // #30: only a .env in the add's own arguments counts
  ['git add src/.env.local', 'git add src/.env.local', true],
  ['git -C foo add .env', 'git -C foo add .env', true],
  ['git -c core.x=1 add .env', 'git -c core.x=1 add .env', true],
  ['git stage .env', 'git stage .env', true],
  ['git add -f .env 2>&1', 'git add -f .env 2>&1', true],
  ['git add &>/dev/null then .env', 'git add &>/dev/null .env', true],
  ['the second of two adds names .env', 'git add a.ts && git add .env', true],
  ['git add of a variable set to .env', 'f=.env; git add "$f"', true],
  ['git add of a glob, with .env named elsewhere', 'git add -f .e*; echo .env', true],
  ['git add -A, then an echo', 'git add -A && echo x', false],
  ['git add a.ts, then cat .env', 'git add a.ts; cat .env', false],
  ['git add with --env-file=.env later in the command', 'git add src && node --env-file=.env app.js', false],
  ['git worktree add with a .env path', 'git worktree add x ../.env', false],
  ['git worktree add, then an append to .env', 'git worktree add -q --detach dir origin/main && echo ok >> .env', false],
] as const) {
  test(name, async ($, on) => {
    gitStub(on, {})
    expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(isBlocked)
  })
}

for (const [staged, isBlocked] of [['src/app.ts\n.env\n', true], ['src/app.ts\n', false]] as const) {
  test(`git commit with staged ${JSON.stringify(staged)}`, async ($, on) => {
    stubs(on, { staged })
    expect(Boolean((await call($, { tool: 'Bash', command: 'git commit -m "wip"' })).deny)).toBe(isBlocked)
  })
}

for (const options of [{}, { pii: false }, { pii: true }, { pii: true, hideEmails: false }]) {
  test(`email visibility follows pii ${JSON.stringify(options)} while secrets stay hidden`, { options }, async ($, on) => {
    const address = 'dana.whitfield@northwind-labs.io'
    const publicIp = '8.8.8.8'
    stubs(on, { output: `contact ${address}, origin ${publicIp}, token ${STRIPE}` })
    const result = String((await call($, { tool: 'Bash', command: 'cat output.txt' })).result)
    if (options.pii) {
      expect(result).not.toContain(publicIp)
      expect(result).toMatch(/\[REDACTED-IP-[0-9a-f]{8}\]/)
    } else {
      expect(result).toContain(publicIp)
    }
    expect(result).not.toContain(STRIPE)
    expect(result).toMatch(/\[REDACTED-SECRET-[0-9a-f]{8}\]/)
    if (options.pii && options.hideEmails !== false) {
      expect(result).not.toContain(address)
      expect(result).toMatch(/\[REDACTED-EMAIL-[0-9a-f]{8}\]/)
    } else {
      expect(result).toContain(address)
    }
  })
}

test('a key in any tool output comes back as a placeholder', async ($, on) => {
  stubs(on, { output: `charged with ${STRIPE}` })
  const r = await call($, { tool: 'Bash', command: 'node pay.js' })
  expect(String(r.result)).not.toContain(STRIPE)
  expect(String(r.result)).toMatch(/\[REDACTED-SECRET-[0-9a-f]{8}\]/)
})

test('reading .env hides secret-named values and keeps the rest', async ($, on) => {
  const dotenv = `PORT=3000\nNODE_ENV=production\nDB_PASSWORD=${WEAK}\n`
  stubs(on, { output: dotenv, dotenv })
  const out = String((await call($, { tool: 'Read', file_path: '/repo/.env' })).result)
  expect(out).toContain('PORT=3000')
  expect(out).toContain('NODE_ENV=production')
  expect(out).not.toContain(WEAK)
})

test('a known .env value is hidden anywhere, even when it does not look like a key', async ($, on) => {
  stubs(on, { output: `connected as admin / ${WEAK}`, dotenv: `DB_PASSWORD=${WEAK}\n` })
  await call($, { tool: 'Read', file_path: '/repo/.env' })
  const out = String((await call($, { tool: 'Bash', command: 'node db.js' })).result)
  expect(out).not.toContain(WEAK)
})

test('a placeholder in a command becomes the real value when it runs', async ($, on) => {
  const seen: string[] = []
  stubs(on, { output: `key is ${STRIPE}`, seen })
  const tag = String((await call($, { tool: 'Bash', command: 'cat key.txt' })).result).match(/\[REDACTED-SECRET-[0-9a-f]{8}\]/)![0]
  await call($, { tool: 'Bash', command: `curl -u ${tag}: https://api.stripe.com/v1/balance` })
  expect(seen.at(-1)).toContain(STRIPE)
  expect(seen.at(-1)).not.toContain(tag)
})

test('a key is still hidden when .env cannot be read', async ($, on) => {
  on('tool.call', () => ({ result: `key is ${STRIPE}` }))
  const out = String((await call($, { tool: 'Read', file_path: '/repo/.env' })).result)
  expect(out).not.toContain(STRIPE)
})

test('a weak value in another .env file is hidden when that file is read', async ($, on) => {
  const plain = 'correct' + 'horsebattery' // letters only: no detector rule fires on it
  stubs(on, { output: `PORT=3000\nADMIN_PASS=${plain}\n`, dotenv: `PORT=3000\nADMIN_PASS=${plain}\n` })
  const out = String((await call($, { tool: 'Bash', command: 'cat config/.env.production' })).result)
  expect(out).not.toContain(plain)
  expect(out).toContain('PORT=3000')
})

test('a .env file that cannot be checked still runs, and is scanned', async ($, on) => {
  on('tool.call', () => ({ result: 'ran' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.exists', () => { throw new Error('disk gone') })
  // learnDotenv swallows a read error, so the call still runs and is scanned
  expect((await call($, { tool: 'Read', file_path: '/repo/.env' })).result).toBe('ran')
})

// git answers per subcommand: `index` for what is staged, `tree` for what is
// changed or untracked, `fails` for a git call that errors. `argvs` keeps every call.
// `repos`, when given, are the only -C directories git can read, and `dirty`
// is the one whose index holds a .env ('' the session's), `untracked` the one
// with an untracked .env; `env` is the environment, `cwd` the session's
// directory (`cwdFails`: it can't be read), and `outside` puts it outside any repository.
// `sessionError`: git fails in the session directory with this message (exit 128).
// `raw`: the lists go out exactly as written, for names that hold a newline.
function gitStub(on: any, opts: { index?: string; tree?: string; fails?: boolean; argvs?: string[][]; repos?: string[]; dirty?: string; untracked?: string; env?: Record<string, string>; cwd?: string; cwdFails?: boolean; outside?: boolean; sessionError?: string; envs?: (Record<string, string> | undefined)[]; raw?: boolean }) {
  on('tool.call', () => ({ result: 'ran' }))
  on('session.cwd', () => {
    if (opts.cwdFails) throw new Error('no cwd')
    return { value: opts.cwd ?? '/repo' }
  })
  on('fs.exists', () => ({ value: false }))
  on('env.get', (_$: unknown, e: { name: string }) => ({ value: opts.env?.[e.name] }))
  on('process.run', (_$: unknown, e: { argv: string[]; init?: { env?: Record<string, string> } }) => {
    opts.argvs?.push([...e.argv])
    opts.envs?.push(e.init?.env)
    const dir = e.argv[1] === '-C' ? e.argv[2] : ''
    if (opts.fails || (opts.repos && dir && !opts.repos.includes(dir))) {
      return { value: { exitCode: 128, stdout: '', stderr: `fatal: cannot change to '${dir}': No such file or directory` } }
    }
    if (!dir && opts.sessionError !== undefined) {
      return { value: { exitCode: 128, stdout: '', stderr: opts.sessionError } }
    }
    // As git 2.39 does: outside a repository diff --cached becomes
    // diff --no-index and fails on its options; ls-files and rev-parse say why
    if (!dir && opts.outside) {
      if (e.argv.includes('diff')) return { value: { exitCode: 129, stdout: '', stderr: "error: unknown option `cached'\nusage: git diff --no-index [<options>] <path> <path>" } }
      return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git' } }
    }
    // The lists are written one name per line; git -z gives one per NUL
    const list = e.argv.includes('ls-files')
      ? (opts.untracked !== undefined && dir === opts.untracked ? '.env\n' : opts.tree ?? '')
      : opts.dirty !== undefined && dir === opts.dirty ? '.env\n' : opts.index ?? ''
    const stdout = opts.raw ? list : list.replace(/\n/g, '\0')
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
}

const STAGE_AND_COMMIT: [string, string, string, boolean][] = [
  ['git add -A && git commit with an untracked .env.production', 'git add -A && git commit -m init', 'src/app.ts\n.env.production\n', true],
  ['git add -A && git commit with no .env around', 'git add -A && git commit -m init', 'src/app.ts\n', false],
  ['git commit -am with a changed .env.local', 'git commit -am wip', 'config/.env.local\n', true],
  ['git commit with an untracked .env it does not stage', 'git commit -m wip', '.env\n', false],
]
for (const [name, command, tree, isBlocked] of STAGE_AND_COMMIT) {
  test(name, async ($, on) => {
    gitStub(on, { tree })
    expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(isBlocked)
  })
}

test('git -C checks the repository it names', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { index: '.env\n', argvs })
  const r = await call($, { tool: 'Bash', command: 'git -C ../other commit -m wip' })
  expect(Boolean(r.deny)).toBe(true)
  expect(argvs.some((a) => a.join(' ') === 'git -C ../other -c diff.relative=false diff --cached --name-only -z')).toBe(true)
})

// #31: a -C directory the guard mis-read used to block a clean commit.
// Each case: the command, and the directories git is asked about. None holds a .env.
const DIR = '/path/to/repo'
const DUBIOUS = "fatal: detected dubious ownership in repository at '/scratch'"
const GIT_DIRS: [string, string, string[]][] = [
  ['git -C text inside a quoted commit message', `git -C ${DIR} commit -m "Workers: usar git -C en vez de cd"`, [DIR]],
  ['git -C text inside a single-quoted message', `git -C ${DIR} commit -m 'see git -C en'`, [DIR]],
  ['git -C text inside a heredoc message', `git -C ${DIR} commit -m "$(cat <<'EOF'\nWorkers: usar git -C en vez de cd (y git -C otro)\nEOF\n)"`, [DIR]],
  ['a -C directory set earlier in the command', `W=${DIR}; git -C $W add file && git -C $W commit -m "msg"`, [DIR]],
  ['a ${W} and "$W" -C directory', `export W="${DIR}" && git -C "\${W}" add f && git -C "$W" commit -m msg`, [DIR]],
  ['a -C directory joined from two variables', `R=/path; N=to/repo; git -C "$R/$N" commit -m msg`, [DIR]],
  ['a -C directory under $HOME', 'git -C "$HOME/repo" commit -m msg', [DIR]],
  ['a -C directory under ~', 'git -C ~/repo commit -m msg', [DIR]],
  ['git -C a -C b runs in a/b', 'git -C /path -C to/repo commit -m msg', [DIR]],
  ['a quoted Windows -C path', 'git -C "C:\\Program Files\\repo" commit -m msg', ['C:\\Program Files\\repo']],
  ['an unquoted Windows -C path', 'git -C C:\\repo commit -m msg', ['C:\\repo']],
  ['git -C inside bash -c is still checked', `bash -c 'git -C ${DIR} commit -m msg'`, [DIR]],
  ['git -C in a heredoc fed to sh is still checked', `sh <<'EOF'\ngit -C ${DIR} commit -m msg\nEOF`, [DIR]],
]
for (const [name, command, asked] of GIT_DIRS) {
  test(name, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, repos: [DIR, 'C:\\Program Files\\repo', 'C:\\repo'], env: { HOME: '/path/to' } })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toBeUndefined()
    expect([...new Set(argvs.map(a => a[2]))]).toEqual(asked)
  })
}

test('a .env staged in a -C $W repository is still blocked', async ($, on) => {
  gitStub(on, { index: 'src/app.ts\n.env\n', repos: [DIR] })
  const r = await call($, { tool: 'Bash', command: `W=${DIR}; git -C $W commit -m "msg"` })
  expect(r.deny).toContain('would include a .env file')
})

test('a .env that git add -A would stage in a -C "$W" repository is still blocked', async ($, on) => {
  gitStub(on, { tree: '.env\n', repos: [DIR] })
  const r = await call($, { tool: 'Bash', command: `W="${DIR}"; git -C "$W" add -A && git -C "$W" commit -m msg` })
  expect(r.deny).toContain('could stage and commit .env')
})

// The commit runs in /unsafe, where .env is staged. A W=/safe that may never
// run, or sits in text, must not stand in for it: every value is checked.
const UNSAFE = '/unsafe'
for (const [name, command] of [
  ['an assignment after false &&', `W=${UNSAFE}; false && W=/safe; git -C "$W" commit -m msg`],
  ['an assignment in a quoted message read as code', `W=${UNSAFE}; git commit -m 'W=/safe; git commit'; git -C "$W" commit -m msg`],
  ['an assignment in an if branch', `W=${UNSAFE}; if false; then W=/safe; fi; git -C "$W" commit -m msg`],
  ['an assignment in a subshell', `W=${UNSAFE}; (W=/safe); git -C "$W" commit -m msg`],
  ['an assignment after the git call, in a loop', `W=${UNSAFE}; for i in 1 2; do git -C "$W" commit -m msg; W=/safe; done`],
  ['an assignment through another variable', `S=/safe; U=${UNSAFE}; W=$U; true || W=$S; git -C "$W" commit -m msg`],
  ['an assignment on its own line inside if', `W=${UNSAFE}; if false; then\nW=/safe\nfi; git -C "$W" commit -m msg`],
  ['an assignment on its own line inside a loop', `W=${UNSAFE}\nwhile false; do\n  W=/safe\ndone\ngit -C "$W" commit -m msg`],
  ['an assignment on its own line inside case', `W=${UNSAFE}\ncase x in\n  y)\n    W=/safe\n    ;;\nesac\ngit -C "$W" commit -m msg`],
  ['an assignment on its own line inside { }', `W=${UNSAFE}\nf() {\n  W=/safe\n}\ngit -C "$W" commit -m msg`],
  ['an assignment after && and a newline', `W=${UNSAFE}; false &&\nW=/safe\ngit -C "$W" commit -m msg`],
  ['an assignment piped to another command', `W=${UNSAFE}; W=/safe | cat; git -C "$W" commit -m msg`],
] as const) {
  test(`a .env commit is blocked despite ${name}`, async ($, on) => {
    gitStub(on, { repos: [UNSAFE, '/safe'], dirty: UNSAFE })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain('would include a .env file')
  })
}

// W may hold anything from the shell when the only W= might not run
for (const command of ['source vars.sh; if false; then\nW=/safe\nfi; git -C "$W" commit -m msg', 'false &&\nW=/safe\ngit -C "$W" commit -m msg', 'W=/safe &\ngit -C "$W" commit -m msg', 'git commit -m "W=/safe; git commit"; git -C "$W" commit -m msg', 'git -C "$W" commit -m msg; W=/safe']) {
  test(`a -C variable with no assignment that surely runs first is unresolved: ${command}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, repos: ['/safe'] })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain("couldn't resolve the git -C directory")
    expect(argvs.some(a => a[2] === '/safe')).toBe(false)
  })
}

for (const command of ['git -C "$UNSET" commit -m msg', 'git -C $UNSET commit -m msg', 'W=$(pwd)/sub; git -C $W commit -m msg', 'for W in a b; do git -C $W commit -m msg; done']) {
  test(`a -C directory that can't be resolved is blocked, and says so: ${command}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, env: { W: DIR } })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain("couldn't resolve the git -C directory")
    expect(r.deny).not.toMatch(/No \.env|["']\$/)
    expect(r.deny).toContain('This is not a detected .env: the guard could not check this commit')
    expect(argvs.length).toBe(0)
  })
}

test('an unresolved -C directory is shown as written, without its quotes', async ($, on) => {
  gitStub(on, {})
  const r = await call($, { tool: 'Bash', command: 'git -C "$UNSET" commit -m msg' })
  expect(r.deny).toContain("couldn't resolve the git -C directory `$UNSET`")
})

test('a -C directory git cannot read is blocked as a git problem, not a found .env', async ($, on) => {
  gitStub(on, { repos: [DIR] })
  const r = await call($, { tool: 'Bash', command: 'git -C /nowhere commit -m msg' })
  expect(r.deny).toContain("couldn't read git state in /nowhere")
  expect(r.deny).toContain("cannot change to '/nowhere'")
  expect(r.deny).toContain('This is not a detected .env: the guard could not check this commit')
})

test('a commit is blocked when git cannot say what it includes', async ($, on) => {
  gitStub(on, { fails: true })
  expect(Boolean((await call($, { tool: 'Bash', command: 'git commit -m wip' })).deny)).toBe(true)
})

// Only git run as a command counts: the same words in a URL, a file name or an argument do not
for (const [name, command, isBlocked] of [
  ['the Git Data API with a commit.json file', 'gh api repos/o/r/git/trees --input "$S/commit.json"', false],
  ['git log searching for commit', 'git log --grep commit', false],
  ['bash -c running git commit', "bash -c 'git commit -m wip'", true],
  ['git commit after a newline', 'x=1\ngit commit -m wip', true],
  ['env and a path before git commit', 'env GIT_EDITOR=true /usr/bin/git commit', true],
  ['git log searching for commit with =', 'git log --grep=commit', false],
  ['a file path with git and commit in it', 'cat .git/commit.json', false],
  ['git show of a file named commit', 'git show HEAD:commit.txt', false],
  ['a word that ends in git', 'legit commit', false],
  // Each of these commits for real: a miss lets a .env through
  ['an inline variable before git commit', 'GIT_AUTHOR_NAME=x git commit -m wip', true],
  ['git.exe commit', 'git.exe commit -m wip', true],
  ['a quoted Windows path to git.exe', '"C:\\Program Files\\Git\\cmd\\git.exe" commit -m wip', true],
  ['git commit after then', 'if true; then git commit -m wip; fi', true],
  ['git commit after do', 'for f in a; do git commit -m wip; done', true],
  ['git commit in braces', '{ git commit -m wip; }', true],
  ['time, nohup and xargs before git commit', 'time nohup xargs git commit -m wip', true],
  ['sudo -u before git commit', 'sudo -u bob git commit -m wip', true],
  ['--git-dir with a space before commit', 'git --git-dir .git commit -m wip', true],
  ['a quoted -c value before commit', 'git -c "user.name=A B" commit -m wip', true],
  ['git commit as an if condition', 'if git commit -m wip; then :; fi', true],
  ['wrapper options before git commit', 'env -i sudo -u bob -- git commit -m wip', true],
  ['-c and -C with no space', 'git -cuser.name=x -C. commit -m wip', true],
] as const) {
  test(name, async ($, on) => {
    gitStub(on, { fails: true })
    expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(isBlocked)
  })
}

test('a Windows .env path is read where it is, and its weak values are hidden', async ($, on) => {
  const plain = 'staple' + 'gunwindow' // letters only: no detector rule fires on it
  const looked: string[] = []
  stubs(on, { output: `PORT=3000\nADMIN_PASS=${plain}\n`, dotenv: `ADMIN_PASS=${plain}\n`, cwd: 'C:\\repo', looked })
  const out = String((await call($, { tool: 'Read', file_path: 'C:\\repo\\.env' })).result)
  // The engine resolves a fs path with the host's path rules, so off Windows it gets a prefix
  expect(looked.some(p => p.endsWith('C:\\repo\\.env'))).toBe(true)
  expect(out).not.toContain(plain)
  expect(out).toContain('PORT=3000')
})

test('isEnvFile takes the name after a / or a \\', async () => {
  expect(isEnvFile('C:\\repo\\.env.local')).toBe(true)
  expect(isEnvFile('/repo/.env')).toBe(true)
  expect(isEnvFile('C:\\repo\\.env.example')).toBe(false)
  expect(isEnvFile('C:\\repo\\app.env')).toBe(false)
})

test('isAbsolute knows Unix, drive-letter and UNC paths', async () => {
  for (const p of ['/repo/.env', 'C:\\repo\\.env', 'd:/repo/.env', '\\\\server\\share\\.env']) expect(isAbsolute(p)).toBe(true)
  for (const p of ['.env', 'config\\.env', 'C:.env', '~/.env']) expect(isAbsolute(p)).toBe(false)
})

test('the box waits with sleep on Mac and Linux, and with node, else ping, on Windows', async () => {
  expect(WAITS.unix).toEqual([['sleep', '0.3']])
  expect(WAITS.windows.map(w => w[0])).toEqual(['node', 'ping'])
  expect(isNotFound(new Error("$.process.run(node) failed to start: ENOENT: Command 'node' not found"))).toBe(true)
  expect(isNotFound(new Error('timed out'))).toBe(false)
})

// #34: a cd or pushd before git moves it like -C. The session sits outside any
// repository, as in the issue. Each case: the command, the directories git is
// asked about ('' the session's own).
const dirsAsked = (argvs: string[][]) => [...new Set(argvs.map(a => (a[1] === '-C' ? a[2] : '')))].sort()
const REPRO = 'cd /e/myrepo && git add file.txt && git commit -m "msg"'
const CD_DIRS: [string, string, string[]][] = [
  ['the command from the issue', REPRO, ['/e/myrepo']],
  ['cd X && git commit', `cd ${DIR} && git commit -m msg`, [DIR]],
  ['pushd X && git commit', `pushd ${DIR} && git commit -m msg && popd`, [DIR]],
  ['cd with options', `cd -P -- ${DIR} && git commit -m msg`, [DIR]],
  ['a relative cd joins onto the one before', `cd /path && cd to/repo && git commit -m msg`, [DIR]],
  ['a relative cd from the session directory', 'cd sub && git commit -m msg', ['sub']],
  ['a -C on top of a cd', 'cd /path && git -C to/repo commit -m msg', [DIR]],
  ['an absolute -C after a cd', `cd /elsewhere && git -C ${DIR} commit -m msg`, [DIR]],
  ['cd "$W" with W set earlier', `W=${DIR}; cd "$W" && git add f && git commit -m msg`, [DIR]],
  ['cd ~/repo', 'cd ~/repo && git commit -m msg', [DIR]],
  ['a bare cd goes to HOME', 'cd && git -C repo commit -m msg', [DIR]],
  ['git commit text in the message', `cd ${DIR} && git commit -m "git commit: fix git add"`, [DIR]],
  ['a substitution in the message', `cd ${DIR} && git commit -m "$(printf 'a'; echo b)"`, [DIR]],
  ['a heredoc message', `cd ${DIR} && git commit -m "$(cat <<'EOF'\nfix: cd and git -C\nEOF\n)"`, [DIR]],
  ['a cd after an earlier && step', `echo start && cd ${DIR} && git commit -m msg`, [DIR]],
  ['a cd on a continued line', `cd ${DIR} &&\n  git commit -m msg`, [DIR]],
  ['pushd -n does not move', `pushd -n /elsewhere && git commit -m msg`, ['']],
]
for (const [name, command, asked] of CD_DIRS) {
  test(`a cd before git is checked where it moves: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, cwd: '/scratch', outside: !asked.includes(''), repos: [DIR, '/e/myrepo', 'sub'], env: { HOME: '/path/to' } })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual(asked)
  })
}

// A cd that may not have run (a ; or newline after it, ||, a body, a
// subshell, a pipe, quoted code) leaves git in either place: check both
const CD_UNSURE: [string, string][] = [
  ['a ; after the cd', `cd ${DIR}; git commit -m msg`],
  ['a newline after the cd', `cd ${DIR}\ngit commit -m msg`],
  ['|| after the cd', `cd ${DIR} || echo no; git commit -m msg`],
  ['git after || on the cd', `cd ${DIR} || git commit -m msg`],
  ['a cd after ||', `true || cd ${DIR} && git commit -m msg`],
  ['a ; later in the chain', `cd ${DIR} && true; git commit -m msg`],
  ['a cd inside if', `if true; then cd ${DIR}; fi; git commit -m msg`],
  ['a cd as an if condition', `if cd ${DIR}; then git commit -m msg; fi`],
  ['a cd inside a loop', `for i in 1; do cd ${DIR}; done; git commit -m msg`],
  ['a cd in a subshell', `(cd ${DIR} && git commit -m msg)`],
  ['a cd in a subshell, git after it', `(cd ${DIR}) && git commit -m msg`],
  ['a cd after a pipe', `true | cd ${DIR} && git commit -m msg`],
  ['a cd piped on', `cd ${DIR} | cat && git commit -m msg`],
  ['a cd in the background', `cd ${DIR} & git commit -m msg`],
  ['a cd in bash -c code', `bash -c 'cd ${DIR} && git commit -m msg'`],
  ['a cd in a substitution', `x=$(cd ${DIR} && pwd) && git commit -m msg`],
  ['builtin cd', `builtin cd ${DIR} && git commit -m msg`],
]
for (const [name, command] of CD_UNSURE) {
  test(`a cd that may not have run checks both directories: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, repos: [DIR] })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual(['', DIR])
  })
  test(`a .env staged in the session directory is still blocked: ${name}`, async ($, on) => {
    gitStub(on, { repos: [DIR], dirty: '' })
    expect((await call($, { tool: 'Bash', command })).deny).toContain('would include a .env file')
  })
  test(`a .env staged where the cd goes is still blocked: ${name}`, async ($, on) => {
    gitStub(on, { repos: [DIR], dirty: DIR })
    expect((await call($, { tool: 'Bash', command })).deny).toContain('would include a .env file')
  })
}

for (const [command, shown] of [
  ['cd - && git commit -m msg', 'cd -'],
  ['cd "$UNSET" && git commit -m msg', 'cd $UNSET'],
  ['cd "$(pwd)/sub" && git commit -m msg', 'cd $(pwd)/sub'],
  ['cd ~bob/repo && git commit -m msg', 'cd ~bob/repo'],
  ['popd && git commit -m msg', 'popd'],
  ['pushd && git commit -m msg', 'pushd'],
  ['pushd +1 && git commit -m msg', 'pushd +1'],
  ['cd && git commit -m msg', 'cd (HOME is not known)'],
  ['W=$(pwd); cd $W && git commit -m msg', 'cd $W'],
] as const) {
  test(`a cd directory that can't be resolved is blocked, and says so: ${command}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain(`couldn't resolve the directory \`${shown}\` moves to before git runs`)
    expect(r.deny).toContain('This is not a detected .env: the guard could not check this commit')
    expect(argvs.length).toBe(0)
  })
}

test('an unresolved cd that may not have run is still blocked', async ($, on) => {
  gitStub(on, {})
  expect((await call($, { tool: 'Bash', command: 'cd "$UNSET"; git commit -m msg' })).deny).toContain("couldn't resolve the directory `cd $UNSET`")
})

test('an eval that runs cd is blocked: where it goes is not known', async ($, on) => {
  gitStub(on, {})
  expect((await call($, { tool: 'Bash', command: `cd ${DIR} && eval "cd sub" && git commit -m msg` })).deny).toContain("couldn't resolve the directory `eval cd sub` moves to before git runs")
})

test('an unresolved cd after the commit does not block it', async ($, on) => {
  gitStub(on, {})
  expect((await call($, { tool: 'Bash', command: 'git commit -m msg && cd -' })).deny).toBeUndefined()
})

test('an absolute -C overrides an unresolved cd', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, repos: [DIR] })
  expect((await call($, { tool: 'Bash', command: `cd "$UNSET" && git -C ${DIR} commit -m msg` })).deny).toBeUndefined()
  expect(dirsAsked(argvs)).toEqual([DIR])
})

// The same command still refuses a .env in the repository it moves to
test('cd X && git add .env && git commit is blocked', async ($, on) => {
  gitStub(on, { repos: [DIR], outside: true })
  expect((await call($, { tool: 'Bash', command: `cd ${DIR} && git add .env && git commit -m msg` })).deny).toContain('staging a .env file is blocked')
})

test('cd X && git add -A && git commit is blocked with an untracked .env in X', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, repos: [DIR], untracked: DIR, outside: true })
  const r = await call($, { tool: 'Bash', command: `cd ${DIR} && git add -A && git commit -m msg` })
  expect(r.deny).toContain('could stage and commit .env')
  expect(argvs.some(a => a.join(' ') === `git -C ${DIR} ls-files -z --full-name --modified --others --exclude-standard -- :/`)).toBe(true)
})

test('cd X && git commit is blocked with a .env staged in X', async ($, on) => {
  gitStub(on, { repos: [DIR], dirty: DIR, outside: true })
  expect((await call($, { tool: 'Bash', command: `cd ${DIR} && git commit -m msg` })).deny).toContain('would include a .env file')
})

// git.exe is run directly on Windows, so a Git Bash path becomes a drive path
const MSYS: [string, string, string][] = [
  ['the command from the issue', REPRO, 'E:/myrepo'],
  ['a /cygdrive path', 'cd /cygdrive/e/x && git commit -m msg', 'E:/x'],
  ['a -C path', 'git -C /e/myrepo commit -m msg', 'E:/myrepo'],
  ['a drive root, then -C', 'cd /e && git -C myrepo commit -m msg', 'E:/myrepo'],
  ['a drive path as it is', 'cd E:/myrepo && git commit -m msg', 'E:/myrepo'],
]
for (const [name, command, dir] of MSYS) {
  test(`on Windows an MSYS path is given to git as a drive path: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, repos: [dir], outside: true, cwd: 'C:\\scratch', env: { OS: 'Windows_NT' } })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual([dir])
  })
}

test('off Windows an MSYS-shaped path stays as it is', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, repos: ['/e/myrepo'], outside: true, cwd: '/scratch' })
  expect((await call($, { tool: 'Bash', command: REPRO })).deny).toBeUndefined()
  expect(dirsAsked(argvs)).toEqual(['/e/myrepo'])
})

test('fromMsys turns only a drive-letter path', async () => {
  expect(fromMsys('/e/myrepo')).toBe('E:/myrepo')
  expect(fromMsys('/c')).toBe('C:/')
  expect(fromMsys('/cygdrive/d/a b')).toBe('D:/a b')
  for (const p of ['/tmp', '/ee/x', '/cygdrive', 'C:/x', 'sub/e', '']) expect(fromMsys(p)).toBe(p)
})

// When git can't read a directory, the message names the one it tried
test('a session directory git cannot read is named in the message', async ($, on) => {
  gitStub(on, { sessionError: DUBIOUS, cwd: '/scratch' })
  const r = await call($, { tool: 'Bash', command: 'git commit -m msg' })
  expect(r.deny).toContain("couldn't read git state in /scratch (the session directory) (git: fatal: detected dubious ownership")
  expect(r.deny).toContain('This is not a detected .env')
})

test('a cd directory git cannot read is named in the message', async ($, on) => {
  gitStub(on, { repos: [DIR], cwd: '/scratch' })
  const r = await call($, { tool: 'Bash', command: 'cd /nowhere && git commit -m msg' })
  expect(r.deny).toContain("couldn't read git state in /nowhere (git: fatal: cannot change to '/nowhere'")
})

test('a relative cd directory is named with the session directory it is under', async ($, on) => {
  gitStub(on, { repos: [DIR], cwd: '/scratch' })
  const r = await call($, { tool: 'Bash', command: 'cd nowhere && git commit -m msg' })
  expect(r.deny).toContain("couldn't read git state in nowhere (under /scratch)")
})

test('a converted Windows directory is named as given to git', async ($, on) => {
  gitStub(on, { repos: [DIR], cwd: 'C:\\scratch', env: { OS: 'Windows_NT' } })
  const r = await call($, { tool: 'Bash', command: 'cd /e/gone && git commit -m msg' })
  expect(r.deny).toContain("couldn't read git state in E:/gone")
})

// PR #36 review: bash looks a relative cd up in CDPATH first, so every
// CDPATH folder is checked as well as the plain target
const CDPATH_DIRS: [string, string, Record<string, string>, string[]][] = [
  ['CDPATH set in the command', 'CDPATH=/dirty-parent; cd repo && git commit -m msg', {}, ['/dirty-parent/repo', 'repo']],
  ['CDPATH exported in the command', 'export CDPATH=/a:/b && cd repo && git commit -m msg', {}, ['/a/repo', '/b/repo', 'repo']],
  ['CDPATH for the cd alone', 'CDPATH=/dirty-parent cd repo && git commit -m msg', {}, ['/dirty-parent/repo', 'repo']],
  ['CDPATH from the environment', 'cd repo && git commit -m msg', { CDPATH: '/dirty-parent:' }, ['/dirty-parent/repo', 'repo']],
  ['pushd uses CDPATH too', 'pushd repo && git commit -m msg', { CDPATH: '/dirty-parent' }, ['/dirty-parent/repo', 'repo']],
  ['CDPATH and a .hidden target', 'cd .repo && git commit -m msg', { CDPATH: '/p' }, ['.repo', '/p/.repo']],
  ['no CDPATH for ./repo', 'cd ./repo && git commit -m msg', { CDPATH: '/p' }, ['repo']],
  ['no CDPATH for ../repo', 'cd ../repo && git commit -m msg', { CDPATH: '/p' }, ['/repo']],
  ['no CDPATH for an absolute target', `cd ${DIR} && git commit -m msg`, { CDPATH: '/p' }, [DIR]],
  ['no CDPATH set', 'cd repo && git commit -m msg', {}, ['repo']],
]
for (const [name, command, env, asked] of CDPATH_DIRS) {
  test(`a relative cd checks each CDPATH folder: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, cwd: '/scratch', outside: true, env })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual(asked.sort())
  })
}

test('a .env staged in the CDPATH folder is blocked', async ($, on) => {
  gitStub(on, { cwd: '/scratch', outside: true, dirty: '/dirty-parent/repo' })
  expect((await call($, { tool: 'Bash', command: 'CDPATH=/dirty-parent; cd repo && git commit -m msg' })).deny).toContain('would include a .env file')
})

test('a CDPATH that cannot be known blocks a relative cd, and says so', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs })
  const r = await call($, { tool: 'Bash', command: 'CDPATH=$(cat paths); cd repo && git commit -m msg' })
  expect(r.deny).toContain("couldn't resolve the directory `cd repo (CDPATH is not known)` moves to before git runs")
  expect(argvs.length).toBe(0)
})

test('a CDPATH that cannot be known leaves an absolute cd alone', async ($, on) => {
  gitStub(on, { repos: [DIR], outside: true })
  expect((await call($, { tool: 'Bash', command: `CDPATH=$(cat paths); cd ${DIR} && git commit -m msg` })).deny).toBeUndefined()
})

// PR #36 review: cd -L (bash's default) takes .. off the text, git -C would
// follow a link first: /dirty/link/.. is /dirty to bash, whatever link is
const LOGICAL: [string, string, string[]][] = [
  ['an absolute path with ..', 'cd /dirty/link/.. && git commit -m msg', ['/dirty']],
  ['cd -L', 'cd -L /dirty/link/.. && git commit -m msg', ['/dirty']],
  ['a .. after a cd', 'cd /dirty/link && cd .. && git commit -m msg', ['/dirty']],
  ['. parts', 'cd /dirty/./link/. && git commit -m msg', ['/dirty/link']],
  ['a relative .. from the session directory', 'cd link/.. && git commit -m msg', ['/scratch']],
  ['a relative .. above the session directory', 'cd ../other && git commit -m msg', ['/other']],
  ['.. past the root', 'cd /../.. && git commit -m msg', ['/']],
  ['cd -P keeps the path as it is', 'cd -P /dirty/link/.. && git commit -m msg', ['/dirty/link/..']],
  ['-L then -P is physical', 'cd -L -P /dirty/link/.. && git commit -m msg', ['/dirty/link/..']],
  ['a git -C .. stays git\'s own', 'cd /dirty/link && git -C .. commit -m msg', ['/dirty/link/..']],
]
for (const [name, command, asked] of LOGICAL) {
  test(`a cd path is made plain the way bash -L does: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, cwd: '/scratch', outside: true })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual(asked)
  })
}

test('a .env staged where cd /dirty/link/.. lands is blocked', async ($, on) => {
  gitStub(on, { outside: true, repos: ['/dirty', '/safe'], dirty: '/dirty' })
  expect((await call($, { tool: 'Bash', command: 'cd /dirty/link/.. && git commit -m msg' })).deny).toContain('would include a .env file')
})

test('a relative cd with .. is unresolved when the session directory is not known', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, cwdFails: true })
  const r = await call($, { tool: 'Bash', command: 'cd ../repo && git commit -m msg' })
  expect(r.deny).toContain("couldn't resolve the directory `../repo` moves to before git runs")
  expect(argvs.length).toBe(0)
})

test('lexical takes . and .. off a path by its text', async () => {
  expect(lexical('/a/link/..')).toBe('/a')
  expect(lexical('/a/./b//c/')).toBe('/a/b/c')
  expect(lexical('/..')).toBe('/')
  expect(lexical('a/../..')).toBe('..')
  expect(lexical('a/..')).toBe('.')
  expect(lexical('C:\\repo\\sub\\..')).toBe('C:/repo')
  expect(lexical('C:/..')).toBe('C:/')
  expect(lexical('\\\\server\\share\\a\\..\\b')).toBe('//server/share/b')
})

// PR #36 review 2: after cd -P (or set -P) bash's directory is the resolved
// one, so a later .. is that directory's parent, which git finds by
// resolving the link too: /clean/link -> /dirty/subdir, then .. is /dirty
const PHYSICAL: [string, string, string[]][] = [
  ['cd -P, then cd ..', 'cd -P /clean/link && cd .. && git commit -m msg', ['/clean/link/..']],
  ['cd -P, then a relative cd with its own ..', 'cd -P /clean/link && cd sub/link2/.. && git commit -m msg', ['/clean/link/sub']],
  ['cd -P, then ../x', 'cd -P /clean/link && cd ../x && git commit -m msg', ['/clean/link/../x']],
  ['cd -P, then an absolute -L cd', 'cd -P /clean/link && cd /a/b/.. && git commit -m msg', ['/a']],
  ['pushd -P, then cd ..', 'pushd -P /clean/link && cd .. && git commit -m msg', ['/clean/link/..']],
  ['set -P', 'set -P; cd /clean/link && cd .. && git commit -m msg', ['/clean/link/..']],
  ['set -o physical', 'set -o physical && cd /clean/link/.. && git commit -m msg', ['/clean/link/..']],
  ['set -eP', 'set -eP\ncd /clean/link/.. && git commit -m msg', ['/clean/link/..']],
  ['set -P with pushd', 'set -P; pushd /clean/link/.. && git commit -m msg', ['/clean/link/..']],
  ['cd -L after set -P', 'set -P; cd -L /clean/link/.. && git commit -m msg', ['/clean']],
  ['set +P after set -P', 'set -P; set +P; cd /clean/link/.. && git commit -m msg', ['/clean']],
  ['set +o physical after set -P', 'set -P; set +o physical; cd /clean/link/.. && git commit -m msg', ['/clean']],
  ['set -e alone', 'set -e; cd /clean/link/.. && git commit -m msg', ['/clean']],
  // may or may not have run: both readings are checked
  ['set -P in an if', 'if x; then set -P; fi; cd /clean/link/.. && git commit -m msg', ['/clean', '/clean/link/..']],
  ['set -P after &&', 'true && set -P; cd /clean/link/.. && git commit -m msg', ['/clean', '/clean/link/..']],
  ['set -P in bash -c code', `bash -c 'set -P; git commit -m x'; cd /clean/link/.. && git commit -m msg`, ['', '/clean', '/clean/link/..']],
  ['set with a variable', 'set $OPTS; cd /clean/link/.. && git commit -m msg', ['/clean', '/clean/link/..']],
  ['set -- $args does not touch it', 'set -- $ARGS; cd /clean/link/.. && git commit -m msg', ['/clean']],
  ['an uncertain cd -P', 'cd -P /clean/link; cd .. && git commit -m msg', ['/', '/clean/link/..']],
]
for (const [name, command, asked] of PHYSICAL) {
  test(`a resolved directory is resolved by git too: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, cwd: '/scratch' })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toEqual([...asked].sort())
  })
}

test('cd -P /clean/link && cd .. && git commit is blocked with a .env staged where it lands', async ($, on) => {
  gitStub(on, { outside: true, dirty: '/clean/link/..' })
  expect((await call($, { tool: 'Bash', command: 'cd -P /clean/link && cd .. && git commit -m msg' })).deny).toContain('would include a .env file')
})

// Verifier, PR #36: from a subfolder ls-files lists only that folder, while
// git add -A stages the whole tree. The listing must cover the whole tree.
const LS = 'ls-files -z --full-name --modified --others --exclude-standard -- :/'
for (const command of [
  `cd ${DIR}/sub && git add -A && git commit -m x`,
  `cd ${DIR}/sub && git add . && git commit -m x`,
  `cd ${DIR}/sub && git add -u && git commit -m x`,
  `cd ${DIR}/sub && git add :/ && git commit -m x`,
  `cd ${DIR}/sub && git commit -am x`,
  `git -C ${DIR}/sub add -A && git -C ${DIR}/sub commit -m x`,
]) {
  test(`a .env outside the subfolder is still found: ${command}`, async ($, on) => {
    const argvs: string[][] = []
    const envs: (Record<string, string> | undefined)[] = []
    // the stub's listing stands for the whole tree, as :/ asks of git
    gitStub(on, { argvs, envs, tree: 'sub/keep.txt\n.env\n', outside: true })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain('could stage and commit .env')
    const at = argvs.findIndex(a => a.includes('ls-files'))
    expect(argvs[at].join(' ')).toBe(`git -C ${DIR}/sub ${LS}`)
    // GIT_LITERAL_PATHSPECS=1 would read :/ as a file name and list nothing
    expect(envs[at]).toEqual({ LC_ALL: 'C', LANGUAGE: 'C', GIT_LITERAL_PATHSPECS: '0' })
  })
}

test('the index is read whole from a subfolder, whatever diff.relative says', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, index: '.env\n', outside: true })
  const r = await call($, { tool: 'Bash', command: `cd ${DIR}/sub && git commit -m x` })
  expect(r.deny).toContain('would include a .env file')
  expect(argvs.map(a => a.join(' '))).toEqual([`git -C ${DIR}/sub -c diff.relative=false diff --cached --name-only -z`])
})

// Codex, PR #36: without -z git quotes an unusual name ("caf\303\251/.env"),
// which then doesn't end in .env. With -z each name comes as it is.
const ODD_NAMES = ['café/sub/.env', 'a"b c/.env', 'back\\slash/.env', 'tab\there/.env', 'new\nline/.env', '日本/.env.local']
for (const name of ODD_NAMES) {
  test(`a staged .env with an unusual path is found: ${JSON.stringify(name)}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, raw: true, index: `src/a.ts\0${name}\0` })
    expect((await call($, { tool: 'Bash', command: 'git commit -m x' })).deny).toContain('would include a .env file')
    expect(argvs[0]).toContain('-z')
  })
  test(`an untracked .env with an unusual path is found from a subfolder: ${JSON.stringify(name)}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, raw: true, tree: `README.md\0${name}\0`, outside: true })
    const r = await call($, { tool: 'Bash', command: `cd ${DIR}/café/sub && git add -A && git commit -m x` })
    expect(r.deny).toContain(`could stage and commit ${name}`)
    expect(argvs.find(a => a.includes('ls-files'))).toContain('-z')
  })
}

test('a name with a newline before .env is one name, not a .env', async ($, on) => {
  // "notes\n.env" is a single odd file, not .env: with -z it is read whole
  gitStub(on, { raw: true, index: 'notes\n.env\0src/a.ts\0' })
  expect((await call($, { tool: 'Bash', command: 'git commit -m x' })).deny).toBeUndefined()
})

test('a clean -z listing with unusual names lets the commit through', async ($, on) => {
  gitStub(on, { raw: true, index: 'café/a.ts\0a"b c/x.env.example\0', tree: 'café/sub/keep.txt\0', outside: true })
  expect((await call($, { tool: 'Bash', command: `cd ${DIR}/café/sub && git add -A && git commit -m x` })).deny).toBeUndefined()
})

// #37: outside a repository a commit fails, so a command that only names one
// in a string goes through. The three commands from the issue, run from /scratch.
const MENTIONS: [string, string][] = [
  ['a Python heredoc writing a Markdown to-do', "python3 - <<'EOF'\nfrom pathlib import Path\np = Path('TODO.md')\np.write_text(p.read_text() + '- [ ] fold the branch: `git checkout main && git merge --squash fix && git commit -m fold`\\n')\nEOF"],
  ['a grep -E pattern', 'grep -rnE "git commit( -[am])?" docs/'],
  ['a one-line Python edit', `python3 -c "import pathlib; p=pathlib.Path('NOTES.md'); p.write_text(p.read_text().replace('TODO', 'git commit -am wip'))"`],
]
for (const [name, command] of MENTIONS) {
  test(`a commit named in a string goes through outside a repository: ${name}`, async ($, on) => {
    const argvs: string[][] = []
    const envs: (Record<string, string> | undefined)[] = []
    gitStub(on, { argvs, envs, outside: true, cwd: '/scratch' })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    // it was checked, and git said "not a git repository" in English
    expect(dirsAsked(argvs)).toEqual([''])
    const probe = argvs.findIndex(a => a.join(' ') === 'git rev-parse --git-dir')
    expect(probe).toBeGreaterThan(0)
    expect(envs[probe]).toEqual({ LC_ALL: 'C', LANGUAGE: 'C' })
  })
}

test('a real commit is still blocked when the repository has a .env staged', async ($, on) => {
  gitStub(on, { dirty: '', cwd: '/repo' })
  expect((await call($, { tool: 'Bash', command: 'git commit -m wip' })).deny).toContain('would include a .env file')
})

// Any other failure still blocks: git could not say what the commit holds
for (const [name, stderr] of [
  ['dubious ownership', DUBIOUS],
  ['a broken index', 'fatal: index file corrupt'],
  ['a translated "not a git repository"', 'fatal: Kein Git-Repository (oder irgendeines der Elternverzeichnisse): .git'],
  ['no message at all', ''],
] as const) {
  test(`a commit is still blocked when git fails another way: ${name}`, async ($, on) => {
    gitStub(on, { sessionError: stderr, cwd: '/scratch' })
    const r = await call($, { tool: 'Bash', command: 'git commit -m wip' })
    expect(r.deny).toContain("couldn't read git state in /scratch")
    expect(r.deny).toContain('the guard could not check this commit')
  })
}

// A real git commit outside a repository keeps the block, whatever the command
// does first: it may make, fetch or point git at a repository on the way.
const FINDS: [string, string][] = [
  ['git init first', 'git init && git add -A && git commit -m init'],
  ['git clone into the folder', 'git clone https://github.com/o/r . && git add -A && git commit -m x'],
  ['gh repo clone', 'gh repo clone o/r . && git commit -am x'],
  ['a .git copied in', 'cp -r ../r/.git . && git commit -am x'],
  ['GIT_DIR for the commit', 'GIT_DIR=/elsewhere/.git git commit -m x'],
  ['GIT_DIR exported', 'export GIT_DIR=/elsewhere/r.git; git commit -m x'],
  ['GIT_WORK_TREE exported', 'export GIT_WORK_TREE=/w && git commit -m x'],
  ['--git-dir and --work-tree', 'git --git-dir=/elsewhere/r.git --work-tree=/w commit -m x'],
  ['GIT_DISCOVERY_ACROSS_FILESYSTEM', 'GIT_DISCOVERY_ACROSS_FILESYSTEM=1 git commit -m x'],
  ['env -C', 'env -C /elsewhere git commit -m x'],
  ['sudo -D', 'sudo -D /elsewhere git commit -m x'],
  ['a sourced script', 'source ./enter.sh && git commit -m x'],
  ['eval', 'eval "$GO" && git commit -m x'],
  // Codex, PR #38: a worktree of another repository made in the folder
  ['git worktree add into the folder', "git -C /repo worktree add --detach /scratch && printf 'API_KEY=x\\n' > .env && git add -A && git commit -m x"],
  ['git worktree move into the folder', 'git -C /repo worktree move /old /scratch && git commit -am x'],
  ['git submodule update', 'git -C /repo submodule update --init && git commit -am x'],
  ['scalar clone', 'scalar clone https://github.com/o/r && git commit -am x'],
  ['gh repo create --clone', 'gh repo create o/r --public --clone && git commit -am x'],
  ['jj git init', 'jj git init --colocate && git add -A && git commit -m x'],
  ['jj workspace add', 'jj workspace add ../w && git commit -am x'],
  ['cargo init', 'cargo init && git add -A && git commit -m x'],
  ['rails new .', 'rails new . && git add -A && git commit -m x'],
  ['npx create-next-app .', 'npx create-next-app@latest . && git add -A && git commit -m x'],
  ['npm create', 'npm create vite@latest . && git add -A && git commit -m x'],
  ['a .git file written', 'echo "gitdir: /repo/.git" > .git && git commit -am x'],
  ['a tree copied in', 'cp -r ../repo/. . && git commit -am x'],
  ['a tree synced in', 'rsync -a ../repo/ ./ && git commit -am x'],
  ['a repository unpacked', 'tar xf repo.tar && git add -A && git commit -m x'],
  ['a zip unpacked', 'unzip repo.zip && git commit -am x'],
  ['a folder linked', 'ln -s /repo/.git .git && git commit -am x'],
  ['--separate-git-dir', 'git init --separate-git-dir=/g && git commit -m x'],
]
for (const [name, command] of FINDS) {
  test(`outside a repository a commit is still blocked when the command can find one: ${name}`, async ($, on) => {
    // repos: [] - a folder the command makes (app) is not there yet
    gitStub(on, { outside: true, cwd: '/scratch', repos: [] })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain("couldn't read git state in")
    expect(r.deny).toContain('the guard could not check this commit')
  })
}

// Codex, PR #38: /repo is a clean repository; the session folder /scratch is in
// none until the worktree add makes it one, so it must not be skipped
test('a worktree added into the session folder blocks the commit there', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, outside: true, cwd: '/scratch', repos: ['/repo'] })
  const command = "git -C /repo worktree add --detach /scratch && printf 'API_KEY=x\\n' > .env && git add -A && git commit -m x"
  const r = await call($, { tool: 'Bash', command })
  expect(r.deny).toContain("couldn't read git state in /scratch (the session directory)")
  expect(dirsAsked(argvs)).toContain('')
})

// Each place git may run is skipped on its own: the other is still checked
test('a session outside a repository still checks where a cd may have gone', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, outside: true, cwd: '/scratch', repos: [DIR], dirty: DIR })
  expect((await call($, { tool: 'Bash', command: `cd ${DIR}; grep -n 'git commit' notes` })).deny).toContain('would include a .env file')
  expect(dirsAsked(argvs)).toEqual(['', DIR])
})

test('a session outside a repository and a clean cd target let a named commit through', async ($, on) => {
  gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR] })
  expect((await call($, { tool: 'Bash', command: `cd ${DIR}; grep -n 'git commit' notes` })).deny).toBeUndefined()
})

// 67: the session folder is no repository, and git runs there only if the cd fails
for (const command of [
  `cd ${DIR}; git commit -m msg`,
  `cd /path; cd to/repo; git commit -m msg`,
  `cd ${DIR}; for i in 1 2; do echo $i > f$i; done; git commit -m msg`,
  `P=${DIR}; cd $P; git commit -m msg`,
  `cd ${DIR}; echo a > a; git add -A; git -c user.name=x -c user.email=x@x commit -qm a`,
  `cd ${DIR} && git add -A; git commit -m msg`,
]) {
  test(`a commit after a cd goes through in a session outside a repository: ${command}`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs, outside: true, cwd: '/scratch', repos: [DIR] })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
    expect(dirsAsked(argvs)).toContain(DIR)
  })
  test(`the same commit is blocked with a .env staged there: ${command}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR], dirty: DIR })
    expect((await call($, { tool: 'Bash', command })).deny).toContain('.env')
  })
}
for (const command of [
  `cd ${DIR}; unzip x.zip; git commit -am x`,
  `cd ${DIR}; cp -R ../r/. .; git commit -am x`,
  `cd ${DIR}; tar xf r.tar; git commit -am x`,
  `cd ${DIR}; rsync -a ../r/ ./; git commit -am x`,
  `cd ${DIR}; git init; git add -A; git commit -m x`,
  `cd ${DIR}; git clone /r .; git commit -am x`,
  `cd ${DIR}; echo "gitdir: /r/.git" > .git; git commit -am x`,
  `cd ${DIR}; export GIT_DIR=/r/.git; git commit -am x`,
  `cd ${DIR}; ./build.sh; git commit -am x`,
  `cd ${DIR}; $(cat run); git commit -am x`,
  `cd ${DIR}; python3 make.py; git commit -am x`,
  `cd ${DIR}; mkdir /other/new; cd /other/new; cd ${DIR}; git commit -m x`,
  // No failed cd: the shell may really be in the session folder
  `false && cd ${DIR}; git commit -m x`,
  `(cd ${DIR}); git commit -m x`,
  `git commit -m x; cd ${DIR}; git commit -m y`,
  `cd ${DIR} | cat; git commit -m x`,
  // The folder the cd names is no repository either
  'cd /new; git commit -m x',
]) {
  test(`a commit that may run in a session folder outside a repository still blocks: ${command}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR] })
    const r = await call($, { tool: 'Bash', command })
    expect(r.deny).toContain("couldn't read git state in")
    expect(r.deny).toContain('Commit in einem eigenen Aufruf mit git -C <Ordner>')
  })
}

// 67: a new project. The folder is not there yet, so all it can hold is what the command writes
for (const command of [
  'mkdir app && cd app && git init && git add -A && git commit -m init',
  "mkdir -p /new/app && cd /new/app && git init -q -b main && echo a > a.txt && git add -A && git -c user.name=x commit -qm 'first one'",
  "mkdir app && cd app && git init && cat > README.md <<'EOF'\n# App\nEOF\ngit add -A && git commit -m init",
]) {
  test(`a new project may commit: ${JSON.stringify(command)}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [] })
    const r = await call($, { tool: 'Bash', command })
    if (command.includes('EOF')) expect(r.deny).toContain("couldn't read git state") // the line break lets git run after a failed cd
    else expect(r.deny).toBeUndefined()
  })
}
for (const command of [
  'mkdir app && cd app && git init && echo A=b > .env && git add -A && git commit -m init',
  'mkdir app && cd app && git init && printf x > ".e"nv.local && git add -A && git commit -m init',
  'mkdir app && cd app && git init && echo A=b > $F && git add -A && git commit -m init',
  'mkdir app && cd app && git init && echo A=b > .en{v,x} && git add -A && git commit -m init',
  'mkdir app && cd app && git init && cp ../.env.local x && git add -A && git commit -m init',
  'mkdir app && cd app && git init && cp -R ../r/. . && git add -A && git commit -m init',
  'mkdir app && cd app && git init && unzip ../r.zip && git add -A && git commit -m init',
  'mkdir app && cd app && git init && npm create vite . && git add -A && git commit -m init',
  'mkdir app; cd app; git init; git add -A; git commit -m init',
  'mkdir app && cd app && git init --separate-git-dir=/g && git add -A && git commit -m init',
  'mkdir app && cd app && git add -A && git commit -m init',
  // The commit runs in the repository around the new folder, whose index was not read
  'mkdir app && cd app && git commit -m x && git init',
  'mkdir app && cd app && git init && cd .. && git commit -m x',
  'mkdir app && cd app && git init sub && git commit -m x',
  'mkdir app && cd app && git init && git -C .. commit -m x',
  'mkdir app && cd app && git init || git commit -m x',
  'cd app && git init && git add -A && git commit -m x',
]) {
  test(`a new project with anything else in it still blocks: ${command}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [] })
    expect(Boolean((await call($, { tool: 'Bash', command })).deny)).toBe(true)
  })
}
// 67: what could put a .env into the commit after the folder was read
for (const what of [
  'echo A=b > .env; git add -A', 'echo A=b > .en\\v; git add -A', "echo A=b > $'\\x2eenv'; git add -A", 'F=.env; echo A=b > $F; git add -A',
  'for i in v x; do echo A=b > .en$i; done; git add -A', 'echo A=b | tee .e{nv,x}; git add -A', 'echo b > .gitignore; git add -A', 'git checkout old; git add -A',
  'git stash pop; git add -A', 'git add -Af', 'git add --force .', 'git -c core.excludesFile=/dev/null add -A', 'git -c core.worktree=../../r add -A',
]) {
  test(`after a cd that may fail, this still blocks outside a repository: ${what}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR] })
    expect(Boolean((await call($, { tool: 'Bash', command: `cd ${DIR}; ${what}; git commit -m x` })).deny)).toBe(true)
  })
  test(`the same blocks in a new project: ${what}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [] })
    expect(Boolean((await call($, { tool: 'Bash', command: `mkdir app && cd app && git init && ${what.replace(/; (?!do|done)/g, ' && ')} && git commit -m x` })).deny)).toBe(true)
  })
}
for (const command of [
  `cd ${DIR}; git checkout -b neu; git add -A; git -c user.name=x commit -m "a (b)"`,
  `cd ${DIR}; echo a > docs/a.txt 2>/dev/null; git add -A; git commit -m x`,
  "mkdir app && cd app && git init && printf 'a\\nb\\n' > a.txt && git add -A && git -c user.name=x -c 'user.email=a@b.example' commit -m x",
]) {
  test(`a harmless neighbour of these goes through: ${command}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR] })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
  })
}
test('git init in a folder that is already there still blocks: it may hold a .env', async ($, on) => {
  gitStub(on, { outside: true, cwd: '/scratch', sessionError: 'fatal: not a git repository (or any of the parent directories): .git' })
  expect((await call($, { tool: 'Bash', command: 'git init && git add -A && git commit -m init' })).deny).toContain("couldn't read git state")
})

test('a cd directory that is not there still blocks: the command may make it', async ($, on) => {
  gitStub(on, { outside: true, cwd: '/scratch', repos: [DIR] })
  expect((await call($, { tool: 'Bash', command: 'cd /new && git commit -m msg' })).deny).toContain("cannot change to '/new'")
})

test('isNotARepo takes git\'s not-a-repository failure only', async () => {
  expect(isNotARepo({ exitCode: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git' })).toBe(true)
  expect(isNotARepo({ exitCode: 128, stderr: 'fatal: not a git repository (or any parent up to mount point /mnt)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).' })).toBe(true)
  expect(isNotARepo({ exitCode: 1, stderr: 'fatal: not a git repository' })).toBe(false)
  expect(isNotARepo({ exitCode: 128, stderr: DUBIOUS })).toBe(false)
  expect(isNotARepo({ exitCode: 128, stderr: "fatal: cannot change to '/x': No such file or directory" })).toBe(false)
})

// Codex round 2, PR #38: a real git commit keeps the block whatever made the
// repository before it; a commit named only in data goes through
for (const command of [
  'python3 -m zipfile -e repo.zip . && git add -A && git commit -m x',
  'bsdtar xf repo.tgz; git commit -am x',
  'grep -q x f || git commit -am x',
  "python3 -c 'print(1)' && git commit -am x",
  "python3 -c \"print('$(git commit -am x)')\"",
  'echo "`git commit -am x`"',
  "python3 -c \"print('git commit -am x')\" | sh",
  "cat <<'EOF' | bash\ngit commit -am x\nEOF",
  'cat <<EOF\n$(git commit -am x)\nEOF',
  "bash -c 'git commit -am x'",
  "sh <<'EOF'\ngit commit -am x\nEOF",
  "eval 'git commit -am x'",
  "ssh host 'git commit -am x'",
  "x=$(grep -h 'git commit -am x' notes); $x",
  "(cat <<'EOF') | sh\ngit commit -am x\nEOF",
  "{ cat <<'EOF'; } | sh\ngit commit -am x\nEOF",
  "if true; then echo 'git commit -am x'; fi | sh",
  "for i in 1; do printf 'git commit -am x'; done | bash",
  // Codex final pass, PR #38: data written, then run by the same command
  "git init && printf '%s\\n' 'git add -A && git commit -m x' > run.sh && . ./run.sh",
  "echo 'git commit -am x' > run.sh; source run.sh",
  "echo 'git commit -am x' > run.sh && sh run.sh",
  "echo 'git commit -am x' > run.sh && bash run.sh",
  "echo 'git commit -am x' > run.sh && chmod +x run.sh && ./run.sh",
  "echo 'git commit -am x' > /tmp/run && /tmp/run",
  "printf 'x:\\n\\t%s\\n' 'git commit -am x' > Makefile && make x",
  "echo 'git commit -am x' > s && npm run go",
  "x=$(cat s); echo 'git commit -am x' > s; $x",
  "echo 'git commit -am x' > s; xargs -a s -I{} sh -c {}",
  "echo 'git commit -am x' > s.sh; find . -name s.sh -exec sh {} \\;",
]) {
  test(`outside a repository a commit the shell runs still blocks: ${JSON.stringify(command)}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch' })
    expect((await call($, { tool: 'Bash', command })).deny).toContain("couldn't read git state in /scratch")
  })
}
for (const command of [
  "grep -rn 'git commit -m init' docs/",
  "rg -n 'git commit -am x' && echo 'run git commit -am wip later' >> TODO.md",
  "cat > NOTES.md <<'EOF'\nthen git init && git add -A && git commit -m first\nEOF",
  "sed -i 's/TODO/git commit -am wip/' NOTES.md",
  "node -e \"console.log('git commit -am x')\"",
  "time grep -n 'git commit' docs",
  "cd docs && grep -rn 'git commit -am x' . | head -5",
  "mkdir -p notes && echo '- [ ] git commit -am wip' >> notes/TODO.md",
]) {
  test(`outside a repository a commit named only in data goes through: ${JSON.stringify(command)}`, async ($, on) => {
    gitStub(on, { outside: true, cwd: '/scratch' })
    expect((await call($, { tool: 'Bash', command })).deny).toBeUndefined()
  })
}

test('withoutData blanks only data given to a data program', async () => {
  expect(withoutData("grep -E 'git commit' f")).toBe("grep -E '          ' f")
  expect(withoutData("bash -c 'git commit'")).toBe("bash -c 'git commit'")
  expect(withoutData('echo "a $(git commit) b"')).toBe('echo "a $(git commit) b"')
  expect(withoutData("python3 - <<'EOF'\ngit commit\nEOF")).toBe("python3 - <<'EOF'\n          \nEOF")
})

// The redactor runs inside krabbentresor, so what the user reads names krabbentresor
test('a result too large to scan is withheld with a message that names krabbentresor', async ($, on) => {
  stubs(on, { output: 'x'.repeat(17_000_000) })
  const r = await call($, { tool: 'Bash', command: 'cat big.log' })
  const said = JSON.stringify(r)
  expect(said).toContain('krabbentresor')
  expect(said).not.toContain('transcript-redactor')
})

// .env double quotes: quote()'s own escapes are undone, any other backslash is the value's
test('a hand-written backslash in a double-quoted .env value is learned as written', async ($, on) => {
  const value = 'ab\\dc' + WEAK // ab\dc... with one real backslash
  stubs(on, { output: `connected with ${value}`, dotenv: `DB_PASSWORD="${value}"\n` })
  await call($, { tool: 'Read', file_path: '/repo/.env' })
  const out = String((await call($, { tool: 'Bash', command: 'node db.js' })).result)
  expect(out).not.toContain(value)
})

test('a value saved with escaped quotes and backslashes is learned back as itself', async ($, on) => {
  const value = 'say "hi" c:\\x ' + WEAK
  const saved = '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"' // what quote() writes
  stubs(on, { output: `got ${value}`, dotenv: `DB_PASSWORD=${saved}\n` })
  await call($, { tool: 'Read', file_path: '/repo/.env' })
  const out = String((await call($, { tool: 'Bash', command: 'node db.js' })).result)
  expect(out).not.toContain(value)
})

test('an escaped .env value is hidden both as the file holds it and as it means', async ($, on) => {
  const value = 'c:\\x ' + WEAK // one real backslash
  const held = 'c:\\\\x ' + WEAK // the file's text: the backslash escaped
  stubs(on, { output: `as file: ${held} / as meant: ${value}`, dotenv: `DB_PASSWORD="${held}"\n` })
  await call($, { tool: 'Read', file_path: '/repo/.env' })
  const out = String((await call($, { tool: 'Bash', command: "cut -d'\"' -f2 .env" })).result)
  expect(out).not.toContain(held)
  expect(out).not.toContain(value)
})

// PowerShell is the shell Claude uses on Windows: it gets the same guard,
// .env learning and restore rules as Bash
for (const [name, command, isBlocked] of [
  ['PowerShell: git add of .env is refused', 'git add .env', true],
  ['PowerShell: git add -f of .env.local is refused', 'git add -f .env.local', true],
  ['PowerShell: Get-Content .env runs', 'Get-Content .env', false],
  ['PowerShell: git status runs', 'git status', false],
] as [string, string, boolean][]) {
  test(name, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(isBlocked)
  })
}

test('PowerShell: a commit with a staged .env is refused', async ($, on) => {
  stubs(on, { staged: '.env\n' })
  expect(Boolean((await call($, { tool: 'PowerShell', command: 'git commit -m "wip"' })).deny)).toBe(true)
})

test('PowerShell: reading a .env by a Windows path hides its weak values', async ($, on) => {
  stubs(on, { output: `connected as ${WEAK}`, dotenv: `DB_PASSWORD=${WEAK}\n` })
  const out = String((await call($, { tool: 'PowerShell', command: 'Get-Content config\\.env' })).result)
  expect(out).not.toContain(WEAK)
})

// The placeholder Claude sees for a key that a tool printed
async function tagFor($: any, tool: string): Promise<string> {
  return String((await call($, { tool, command: 'Get-Content key.txt' })).result).match(/\[REDACTED-SECRET-[0-9a-f]{8}\]/)![0]
}

test('PowerShell: a placeholder in a command becomes the real value when it runs', async ($, on) => {
  const seen: string[] = []
  stubs(on, { output: `key is ${STRIPE}`, seen })
  const tag = await tagFor($, 'PowerShell')
  await call($, { tool: 'PowerShell', command: `Invoke-RestMethod https://api.stripe.com/v1/balance -Headers @{ Authorization = "Bearer ${tag}" }` })
  expect(seen.at(-1)).toContain(STRIPE)
})

for (const [name, publish] of [
  ['git commit', (t: string) => `git commit -m "rotate ${t}"`],
  ['git.exe commit', (t: string) => `git.exe commit -m "rotate ${t}"`],
  ['a quoted git.exe path', (t: string) => `& "C:\\Program Files\\Git\\cmd\\git.exe" commit -m "rotate ${t}"`],
  ['gh.exe pr create', (t: string) => `gh.exe pr create --body "rotate ${t}"`],
  ['Git commit', (t: string) => `Git commit -m "rotate ${t}"`],
  ['GH.EXE pr create', (t: string) => `GH.EXE pr create --body "rotate ${t}"`],
  ['a commit split by a backtick line break', (t: string) => `git \`\ncommit -m "rotate ${t}"`],
  ['git -C with a quoted path holding spaces', (t: string) => `git -C "C:\\Users\\me\\OneDrive - Studio\\proj" commit -m "rotate ${t}"`],
  ['git -C with a doubled apostrophe in its path', (t: string) => `git -C 'C:\\Work\\O''Brien Studio' tag -a v1 -m "rotate ${t}"`],
  ['git --% tag', (t: string) => `git --% tag -a v1 -m "rotate ${t}"`],
  ['Start-Process gh', (t: string) => `Start-Process gh -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['an assigned Start-Process gh', (t: string) => `$p = Start-Process -PassThru gh -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['an indented Start-Process gh', (t: string) => `  Start-Process gh -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['Start-Process over lines', (t: string) => `Start-Process \`\n  -FilePath gh \`\n  -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['Start-Process with gh after a multi-line @(...)', (t: string) => `Start-Process -ArgumentList @(\n  'pr','create','--body',"rotate ${t}"\n) -FilePath gh`],
  ['a program named by an environment variable', (t: string) => `Start-Process -FilePath $env:PUBLISHER_EXE -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['saps gh', (t: string) => `saps gh -ArgumentList 'pr','create','--body',"rotate ${t}"`],
  ['gh with splatted arguments', (t: string) => `$a = @('pr','create','--body',"rotate ${t}"); gh @a`],
  ['an assigned saps gh', (t: string) => `$prArgs = @('pr','create','--body',"rotate ${t}"); $p = saps -PassThru gh -ArgumentList $prArgs`],
  ['gh -R with splatted arguments', (t: string) => `$a = @('pr','create','--body',"rotate ${t}"); gh -R me/repo @a`],
  ['gh given an argument array', (t: string) => `$a = @('pr','create','--body',"rotate ${t}"); gh $a`],
] as [string, (t: string) => string][]) {
  test(`PowerShell: a placeholder in ${name} stays a placeholder`, async ($, on) => {
    const seen: string[] = []
    stubs(on, { output: `key is ${STRIPE}`, seen })
    const tag = await tagFor($, 'PowerShell')
    await call($, { tool: 'PowerShell', command: publish(tag) })
    expect(seen.at(-1)).toContain(tag)
    expect(seen.at(-1)).not.toContain(STRIPE)
  })
}

// Ordinary commands that only mention start, or a word like Git, still get the real value
for (const [tool, run] of [
  ['PowerShell', (t: string) => `$env:STRIPE_KEY = "${t}"; node server.js; Start-Sleep 2`],
  ['PowerShell', (t: string) => `curl.exe -H "Authorization: Bearer ${t}" https://api.example.test/v1/start`],
  ['PowerShell', (t: string) => `npm start -- --key ${t}`],
  ['PowerShell', (t: string) => `curl.exe -H "Authorization: Bearer ${t}" "https://api.example.test/jobs?action=start"`],
  ['PowerShell', (t: string) => `node cli.js --mode=start --key ${t}`],
  ['PowerShell', (t: string) => `yarn add isomorphic-git @octokit/rest; node app.js ${t}`],
  ['PowerShell', (t: string) => `$clientArgs = @('--key', '${t}'); git status && node app.js @clientArgs`],
  ['Bash', (t: string) => `npm start & git status; node app.js ${t}`],
  ['Bash', (t: string) => `curl -H "Authorization: Bearer ${t}" "https://example.test/jobs?mode=test&start=git"`],
  ['Bash', (t: string) => `./check-label --label 'Git commit' --token ${t}`],
] as [string, (t: string) => string][]) {
  test(`${tool}: ${run('TAG')} gets the real value`, async ($, on) => {
    const seen: string[] = []
    stubs(on, { output: `key is ${STRIPE}`, seen })
    const tag = await tagFor($, tool)
    await call($, { tool, command: run(tag) })
    expect(seen.at(-1)).toContain(STRIPE)
  })
}

for (const odd of ['abc,def', 'abc@def', 'abc\u2019def', 'abc\u201Ddef']) {
  test(`PowerShell: a value holding ${odd.slice(3, 4)} is not put into a PowerShell command`, async ($, on) => {
    const value = odd + WEAK
    stubs(on, { output: `got ${value}`, dotenv: `API_KEY=${value}\n` })
    await call($, { tool: 'Read', file_path: '/repo/.env' })
    const tag = String((await call($, { tool: 'Bash', command: 'node app.js' })).result).match(/\[REDACTED-SECRET-[0-9a-f]{8}\]/)![0]
    expect(Boolean((await call($, { tool: 'PowerShell', command: `node app.js ${tag}` })).deny)).toBe(true)
    expect(Boolean((await call($, { tool: 'Bash', command: `node app.js ${tag}` })).deny)).toBe(false)
  })
}

for (const command of [
  'Set-Location D:\\repo2; git commit -am x', 'sl ..\\other; git commit -m x', 'D:\ngit commit -m x', 'D:; git commit -m x', 'D: # work drive\ngit commit -m x',
  "Set-Item -LiteralPath 'Env:GIT_INDEX_FILE' -Value $index; git commit -m x", "$gitArgs = @('commit','-m','x'); git @gitArgs", "# don't forget\nSet-Location D:\\r2; git commit -m \"it's x\"",
  "$gitArgs = @('commit','-m','x'); git -C C:\\repo @gitArgs", '# Check the 24" panels\nSet-Location "D:\\repo"; git commit -m x', '& "C:\\Program Files\\Git\\cmd\\git.exe" @gitArgs', "& 'git.exe' @gitArgs", "$gitArgs = @('commit','-m','x'); git $gitArgs", "$out = git @gitArgs", 'C:\\Tools\\Git\\cmd\\git.exe @gitArgs',
  '$env:GIT_DIR="D:\\r2\\.git"; git commit -m x', '${env:GIT_DIR}="D:\\r2\\.git"; git commit -m x',
  'Set-Item Env:GIT_DIR D:\\r2\\.git; git commit -m x', 'Set-Item Env:\\GIT_DIR D:\\r2\\.git; git commit -m x',
  "[Environment]::SetEnvironmentVariable('GIT_DIR', 'D:\\r2\\.git'); git commit -m x",
  "[IO.Directory]::SetCurrentDirectory('D:\\r2'); git commit -m x",
  'Start-Process git -ArgumentList commit -WorkingDirectory D:\\r2',
  'start git -ArgumentList commit -WorkingDir D:\\r2',
]) {
  test(`PowerShell: a commit after a folder move it can't follow is refused: ${JSON.stringify(command)}`, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(true)
  })
}

// A word in a message, or a command that only starts with the same letters, is no folder move
for (const command of [
  'git commit -m "fix the start button"', 'git commit -m "use sl and chdir"',
  "git commit -m @'\nStart using the new parser\nsl alias removed\n'@", 'git commit -m "tidy (start page)"',
  'git commit -m "docs: use Set-Location in examples"',
  'Start-Sleep 1; git commit -m x', 'npm start; git commit -m x', 'Set-Location D:\\repo2; git status',
  'git commit -m "thanks @sam"', 'git commit -m "fix #12: start page"', 'npm install simple-git @types/node', 'npm install https://git.example.org/pkg.tgz @types/node', 'git commit -m $msg', "rg -n 'git' $repo", 'rg -n git $repo', "$env:GIT_AUTHOR_NAME = 'Release Bot'; git commit -m 'Update changelog'",
]) {
  test(`PowerShell: ${command} runs`, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(false)
  })
}

test('PowerShell: git -C with a Windows path is checked in that folder', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs })
  expect(Boolean((await call($, { tool: 'PowerShell', command: 'git -C C:\\proj commit -m wip' })).deny)).toBe(false)
  expect(argvs.some(a => a[1] === '-C' && a[2] === 'C:/proj')).toBe(true)
})

test('PowerShell: --% inside a quoted -C path is kept', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs })
  await call($, { tool: 'PowerShell', command: 'git -C "C:\\Work\\Q2--%Review" commit -m wip' })
  expect(argvs.some(a => a.includes('C:/Work/Q2--%Review'))).toBe(true)
})

for (const [command, path] of [
  ['git -C "C:\\Repo --% prod" commit -m x', 'C:/Repo --% prod'],
  ["git -C 'C:\\Repo --% prod' commit -m x", 'C:/Repo --% prod'],
]) {
  test(`PowerShell: a lone --% inside a quoted -C path is kept (${command})`, async ($, on) => {
    const argvs: string[][] = []
    gitStub(on, { argvs })
    await call($, { tool: 'PowerShell', command })
    expect(argvs.some(a => a.includes(path))).toBe(true)
    expect(argvs.some(a => a.includes('C:/Repo  prod'))).toBe(false)
  })
}

test('psPlain: drops a lone --% only outside quotes', () => {
  expect(psPlain('git --% add .env')).toBe('git  add .env')
  expect(psPlain('git -C "a --% b" commit')).toBe('git -C "a --% b" commit')
  expect(psPlain("git -C 'a --% b' commit")).toBe("git -C 'a --% b' commit")
  expect(psPlain("git -C 'it''s --% b' commit")).toBe("git -C 'it''s --% b' commit")
  expect(psPlain('git -C "a `" --% b" commit')).toBe('git -C "a `" --% b" commit')
  expect(psPlain('git -C "a" --% commit')).toBe('git -C "a"  commit')
  expect(psPlain('git `\n--% add .env')).toBe('git   add .env')
  // A quote in a comment or a here-string opens no string (Codex round 2)
  expect(psPlain("# don't publish\ngit --% commit -m x")).toBe("# don't publish\ngit  commit -m x")
  expect(psPlain("<# don't #> git --% commit -m x")).toBe("<# don't #> git  commit -m x")
  expect(psPlain("$m = @'\nit's done\n'@\ngit --% commit -m $m")).toBe("$m = @'\nit's done\n'@\ngit  commit -m $m")
  expect(psPlain('$m = @"\nsay "hi"\n"@\ngit --% commit -m $m')).toBe('$m = @"\nsay "hi"\n"@\ngit  commit -m $m')
  // a#b is a word, not a comment; a --% in a comment stays
  expect(psPlain("echo a#b'c --% d'")).toBe("echo a#b'c --% d'")
  expect(psPlain('git status # --% x')).toBe('git status # --% x')
  // A ` at the end of a comment is text: the next line is still a command (Codex round 2)
  expect(psPlain('# note`\ngit --% commit -m x')).toBe('# note`\ngit  commit -m x')
  expect(psPlain('# note`\r\ngit --% commit -m x')).toBe('# note`\r\ngit  commit -m x')
})

test('PowerShell: CD in capitals is followed like cd', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs })
  await call($, { tool: 'PowerShell', command: 'CD C:\\proj; git commit -m wip' })
  expect(argvs.some(a => a.includes('C:/proj'))).toBe(true)
})

for (const [command, file] of [
  ['Get-Content -Path:.env', '.env'],
  ['Get-Content C:\\app\\.env', 'C:\\app\\.env'],
  ['Get-Content -Path:C:\\app\\.env', 'C:\\app\\.env'],
  ['Get-Content "C:\\Users\\me\\My Project\\.env"', 'C:\\Users\\me\\My Project\\.env'],
  ['Get-Content "C:\\Work\\O\'Brien Studio\\.env"', 'C:\\Work\\O\'Brien Studio\\.env'],
  ["Get-Content 'C:\\Work\\O''Brien Studio\\.env'", "C:\\Work\\O'Brien Studio\\.env"],
]) {
  test(`PowerShell: ${command} learns the file's values`, async ($, on) => {
    const looked: string[] = []
    stubs(on, { output: `connected as ${WEAK}`, dotenv: `DB_PASSWORD=${WEAK}\n`, looked })
    const out = String((await call($, { tool: 'PowerShell', command })).result)
    expect(out).not.toContain(WEAK)
    expect(looked.some(p => p.replace(/\//g, '\\').endsWith(file))).toBe(true)
  })
}

// & runs a quoted path to git as git: the guard reads it as git
for (const command of [
  "& 'git.exe' add .env; & 'git.exe' commit -m x", '& "git" add .env', "& 'C:\\Program Files\\Git\\cmd\\git.exe' add .env",
  '& "C:\\Program Files\\Git\\cmd\\git.exe" add -f .env.local', "&'GIT.EXE' add .env",
]) {
  test(`PowerShell: ${JSON.stringify(command)} is refused`, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(true)
  })
}

test("PowerShell: & 'git.exe' commit with a staged .env is refused", async ($, on) => {
  stubs(on, { staged: '.env\n' })
  expect(Boolean((await call($, { tool: 'PowerShell', command: "& 'C:\\Program Files\\Git\\cmd\\git.exe' commit -m wip" })).deny)).toBe(true)
})

for (const command of ["& 'git.exe' status", '& "C:\\Program Files\\Git\\cmd\\git.exe" add src\\app.js', "& 'C:\\Tools\\digit.exe' add .env"]) {
  test(`PowerShell: ${JSON.stringify(command)} runs`, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(false)
  })
}

for (const command of ['Git add .env', 'git `\nadd .env', 'GIT.EXE add .env', 'git --% add .env', "# don't stage it\ngit --% add .env", '# note`\ngit --% add .env']) {
  test(`PowerShell: ${JSON.stringify(command)} is refused`, async ($, on) => {
    stubs(on)
    expect(Boolean((await call($, { tool: 'PowerShell', command })).deny)).toBe(true)
  })
}

test('the id of an app session stays readable, a real session token does not', () => {
  const uuid = ['1f2e3d4c', '5b6a', '4789', '8abc', 'def012345678'].join('-')
  const cfg = makeConfig({})
  for (const line of [`(session_id: local_${uuid}, name: x)`, `[Titel](#local_${uuid})`]) expect(scrubSecrets(line, cfg)).toBe(line)
  expect(scrubSecrets(`session_id: local_${uuid}ff`, cfg)).not.toContain(`local_${uuid}ff`)
  expect(scrubSecrets(`Cookie: sid=${uuid}`, cfg)).not.toContain(uuid)
})

// ------------------------------------------------ version 0.3.1
// The repository is read before the command runs, so a .env the command makes
// itself is not there yet. git here answers for a session in /repo, beside the
// repository /other: `ignored` and `tracked` are paths, `files` what $.fs reads.
function madeStub(on: any, opts: { ignored?: string[]; tracked?: string[]; files?: Record<string, string>; dirs?: string[]; argvs?: string[][]; envs?: unknown[]; notARepo?: string[] } = {}) {
  on('tool.call', () => ({ result: 'ran' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('env.get', (_$: unknown, e: { name: string }) => ({ value: e.name === 'HOME' ? '/home/dana' : undefined }))
  on('fs.exists', (_$: unknown, e: { path: string }) => ({ value: opts.files?.[e.path] !== undefined }))
  on('fs.read', (_$: unknown, e: { path: string }) => ({ value: opts.files?.[e.path] ?? '' }))
  on('fs.stat', (_$: unknown, e: { path: string }) => ({ value: { kind: opts.dirs?.includes(e.path) ? 'dir' : 'file', size: 0, mtimeMs: 0, isLink: false } }))
  on('process.run', (_$: unknown, e: { argv: string[]; init?: { env?: unknown } }) => {
    opts.argvs?.push([...e.argv])
    const dir = e.argv[1] === '-C' ? e.argv[2] : '/repo'
    const say = (exitCode: number, stdout = '', stderr = '') => ({ value: { exitCode, stdout, stderr } })
    if (opts.notARepo?.includes(dir)) return say(128, '', 'fatal: not a git repository (or any of the parent directories): .git')
    const path = e.argv.at(-1) ?? ''
    if (e.argv.includes('check-ignore')) {
      opts.envs?.push(e.init?.env)
      // As git 2.51 does
      if ((e.init?.env as Record<string, string>)?.GIT_LITERAL_PATHSPECS === '1') return say(128, '', `fatal: ${path}: pathspec magic not supported by this command: 'literal'`)
      const top = dir.startsWith('/other') ? '/other' : '/repo'
      if (!path.startsWith(top + '/')) return say(128, '', `fatal: ${path}: '${path}' is outside repository at '${top}'`)
      return say(opts.ignored?.includes(path) ? 0 : 1)
    }
    if (e.argv.includes('--show-cdup')) return say(0, /^\/(?:repo|other)$/.test(dir) ? '\n' : '../\n')
    if (e.argv.includes('ls-files') && path !== ':/') return say(0, opts.tracked?.includes(path) ? '.env\0' : '')
    return say(0)
  })
}
const MADE = 'nimmt danach'
const denied = async ($: any, command: string) => (await call($, { tool: 'Bash', command })).deny ?? ''

for (const command of [
  'echo KEY=1 > .env && git add -A && git commit -m x',
  'echo KEY=1 > .env; git add -A; git commit -m x',
  'echo KEY=1 > .env\ngit add -A\ngit commit -m x',
  'echo KEY=1 > .env && git add -A',
  'echo KEY=1 >.env && git add .',
  'echo KEY=1 >> .env.local && git add --all && git commit -m x',
  'echo KEY=1 >| .env && git add -A && git commit -m x',
  'echo KEY=1 &> .env && git add -A',
  'echo KEY=1 >& .env && git add -A',
  '> .env echo KEY=1 && git add -A',
  'echo KEY=1 1> .env && git add -A',
  'echo KEY=1 | tee .env && git add -A',
  'echo KEY=1 | tee -a log.txt .env >/dev/null; git add -A',
  'cp .env.example .env && git add -A && git commit -m x',
  'cp .env.example .env 2>/dev/null; git add -A',
  'cp -n -- .env.example .env; git add -A',
  'cp .env{.example,} && git add -A',
  'cp ../a/.env . && git add -A',
  'cp ../a/.env config/ && git add -A',
  'cp -t config ../a/.env && git add -A',
  'cp ../a/.env* . && git add -A',
  'mv env.txt .env && git add -A',
  'sudo -n install -m 600 env.txt .env && git add -A',
  'timeout 5 cp env.txt .env && git add -A',
  'ln -s ../a/.env && git add -A',
  'ln -s ../a/env .env && git add -A',
  'touch .env && git add -A',
  'dd if=a of=.env && git add -A',
  "sed -n 'w .env' a.txt && git add -A",
  "sed 's/a/b/w .env' a.txt && git add -A",
  "cat > .env <<'EOF'\nKEY=1\nEOF\ngit add -A && git commit -m x",
  'cat <<EOF > .env\nKEY=1\nEOF\ngit add -A',
  'echo KEY=1 > ".env" && git add -A',
  `echo KEY=1 > .e"n"'v' && git add -A`,
  'echo KEY=1 > .en\\v && git add -A',
  "echo KEY=1 > $'\\x2eenv' && git add -A",
  "echo KEY=1 > $'\\056env' && git add -A",
  'echo KEY=1 > ./config/../.env && git add -A',
  'F=.env; echo KEY=1 > $F; git add -A',
  'for f in .env .env.local; do echo KEY=1 > $f; done; git add -A',
  'for i in v x; do echo KEY=1 > .en$i; done; git add -A',
  'echo KEY=1 > "$D/.env"; git add -A',
  'mkdir -p x && F=.env; echo KEY=1 > $F; git add -A',
  '[ -n "$F" ] || F=.env; echo KEY=1 > $F; git add -A',
  'echo KEY=1 > "${OUT:-.env}"; git add -A',
  'cd sub && echo KEY=1 > .env && git add -A && git commit -m x',
  'echo KEY=1 > /repo/sub/.env && git -C /repo add -A && git -C /repo commit -m x',
  'cd /other && echo KEY=1 > .env && git add -A && git commit -m x',
  'echo KEY=1 > /other/.env; git -C /other add .',
  '(cd sub; echo KEY=1 > .env); git add -A',
  'if true; then echo KEY=1 > .env; fi; git add -A',
  "bash -c 'echo KEY=1 > .env' && git add -A",
  'bash -c "echo $K > .env; git add -A; git commit -m x"',
  "sh <<'EOF'\necho KEY=1 > .env\nEOF\ngit add -A",
  "eval 'echo KEY=1 > .env' && git add -A",
  'x=$(echo KEY=1 > .env) && git add -A',
  'for i in 1 2; do git add -A; git commit -m x; echo KEY=1 > .env; done',
  'f() { git add -A; git commit -m x; }; echo KEY=1 > .env; f',
  'echo KEY=1 > .env && git add :/',
  'echo KEY=1 > config/.env && git add config',
  'echo KEY=1 > config/.env && git add -v ./config/ src/a.ts',
  `echo KEY=1 > config/.e"n"v && git add 'conf*'`,
  'echo KEY=1 > .en\\v && git ls-files -o | xargs git add',
  'echo KEY=1 > .env && git add -A sub ..',
  'echo KEY=1 > .env && rm .env.local && git add -A',
  'echo KEY=1 > .env; false && rm .env; git add -A',
  'echo KEY=1 > .env; rm .env || true; echo KEY=2 > .env; git add -A',
]) {
  test(`a .env made and staged by one command is stopped: ${JSON.stringify(command)}`, async ($, on) => {
    madeStub(on)
    const deny = await denied($, command)
    expect(deny).toMatch(/^krabbentresor: Angehalten: /)
    expect(deny).toContain(MADE)
    expect(deny).toContain('Nächster Schritt')
  })
}

for (const command of [
  'echo KEY=1 > .env && git add src/a.ts && git commit -m x',
  'echo KEY=1 > .env && git add src && git commit -m x',
  'echo KEY=1 > .env && git commit -m x',
  'echo KEY=1 > .env && git add -An',
  'echo KEY=1 > .env && git add -u && git commit -m x',
  'echo KEY=1 > .env && git commit -am x',
  'echo KEY=1 > .env && git commit -m "a" src/a.ts',
  'cat .env && git add -A && git commit -m x',
  'cat < .env && git add -A && git commit -m x',
  'cat .env > /dev/null 2>&1; git add -A; git commit -m x',
  'node --env-file=.env app.js > out.txt && git add -A && git commit -m x',
  'source .env && git add -A && git commit -m x',
  '[ -f .env ] && test -s .env; git add -A && git commit -m x',
  'touch -r .env a.txt && git add -A',
  'cp .env.example .env.sample && git add -A && git commit -m x',
  'echo KEY= > .env.example && git add -A && git commit -m x',
  'cp .env /tmp/save.txt; git add -A && git commit -m x',
  'git add -A && git commit -m "echo KEY=1 > .env"',
  'git add -A && git commit -m "Stop: echo K > .env; git add -A; git commit -m x"',
  'echo "never run: echo K > .env && git add -A" >> notes.md; git add -A; git commit -m x',
  "cat > notes.md <<'EOF'\necho KEY=1 > .env\ngit add -A\ngit commit -m x\nEOF\ngit add -A && git commit -m x",
  "git add -A && git commit -m \"$(cat <<'EOF'\nNo > .env any more, cp a .env and git add -A\nEOF\n)\"",
  "grep -rn '> .env' src; git add -A; git commit -m x",
  "grep -rn 'cp a .env' src; git add -A; git commit -m x",
  "sed -n '1,5p' .env; git add -A; git commit -m x",
  'git add -A && git commit -m x && echo KEY=1 > .env',
  'git add -A; git commit -m x; cp .env.example .env',
  'git add -A && echo KEY=1 > .env && git commit -m x',
  'echo KEY=1 > /tmp/x/.env; git add -A; git commit -m x',
  'echo KEY=1 > ~/.env; git add -A; git commit -m x',
  'cp ../.env /tmp/x/; git add -A; git commit -m x',
  'echo KEY=1 > .env; git -C /other add -A',
  'echo KEY=1 > .env; npm test; rm -f .env; git add -A; git commit -m x',
  'echo KEY=1 > .env && npm test && rm .env && git add -A && git commit -m x',
  'npm run setup && git add -A && git commit -m x',
  './setup.sh .env && git add -A && git commit -m x',
  'ssh host "echo K > .env" && git add -A && git commit -m x',
  // .gitignore written first, readable for sure
  "echo '.env' > .gitignore && echo KEY=1 > .env && git add -A && git commit -m x",
  'echo .env >> .gitignore; echo KEY=1 > .env; git add -A; git commit -m x',
  'echo KEY=1 > .env; echo ".env*" >> .gitignore; git add -A; git commit -m x',
  "printf 'node_modules\\n.env\\n' > .gitignore && echo KEY=1 > .env && git add -A && git commit -m x",
  "printf '%s\\n' node_modules .env > .gitignore && touch .env && git add -A",
  "cat > .gitignore <<'EOF'\nnode_modules/\n.env*\n!.env.example\nEOF\ncp .env.example .env\ngit add -A\ngit commit -m x",
  'grep -qxF .env .gitignore || echo .env >> .gitignore; echo KEY=1 > .env; git add -A',
  'echo .env >> .gitignore; cp ../a/.env apps/web/.env; git add -A',
  'echo .env >> .gitignore; for i in v x; do echo KEY=1 > .en$i; done; git add -A',
  'echo KEY=1 > "$D/.env"; git add a.ts; git commit -m x',
  'npm test > "$LOG"; git add -A; git commit -m x',
]) {
  test(`no false alarm for a .env: ${JSON.stringify(command)}`, async ($, on) => {
    madeStub(on, { files: { '/repo/.gitignore': 'node_modules\n' } })
    expect(await denied($, command)).toBe('')
  })
}

// A .gitignore written on the way, but not surely one that covers the file
for (const command of [
  'echo node_modules > .gitignore && echo KEY=1 > .env && git add -A',
  'false && echo .env > .gitignore; echo KEY=1 > .env; git add -A',
  'echo $LINES_TO_IGNORE > .gitignore; echo KEY=1 > .env; git add -A',
  "printf '.env\\n!.env\\n' > .gitignore; echo KEY=1 > .env; git add -A",
  'echo .env > .gitignore; echo x > .gitignore; echo KEY=1 > .env; git add -A',
  'echo .env > .gitignore; rm .gitignore; echo KEY=1 > .env; git add -A',
  'echo .env > .gitignore; git checkout -- .gitignore; echo KEY=1 > .env; git add -A',
  'echo .env > docs/.gitignore; echo KEY=1 > .env; git add -A',
  'echo .env > .gitignore; echo KEY=1 > .env; git add -Af',
  'echo KEY=1 > .env; git add -A; echo .env > .gitignore',
  'echo ".env.local" >> .gitignore; echo KEY=1 > .env; git add -A',
  'true || echo .env >> .gitignore; echo KEY=1 > .env; git add -A',
  'echo /.env > .gitignore; echo KEY=1 > config/.env; git add -A',
  "printf '.env\\n!config/*\\n' > .gitignore; echo KEY=1 > config/.env; git add -A",
  'echo .env > ../.gitignore; echo KEY=1 > .env; git add -A',
]) {
  test(`a .gitignore that does not surely cover the .env stops: ${command}`, async ($, on) => {
    madeStub(on)
    expect(await denied($, command)).toContain(MADE)
  })
}
test('the reason names the .gitignore when the command writes one', async ($, on) => {
  madeStub(on)
  expect(await denied($, 'echo $X > .gitignore; echo KEY=1 > .env; git add -A')).toContain('.gitignore aus demselben Befehl')
})
test('a line added to a .gitignore with no line end does not count: it joins the last one', async ($, on) => {
  madeStub(on, { files: { '/repo/.gitignore': 'node_modules' } })
  expect(await denied($, 'echo .env >> .gitignore; echo KEY=1 > .env; git add -A')).toContain(MADE)
})
test('a .gitignore nearer to the .env may say otherwise, so the one above does not count', async ($, on) => {
  madeStub(on, { files: { '/repo/config/.gitignore': '!.env\n' } })
  expect(await denied($, 'echo .env > .gitignore; echo KEY=1 > config/.env; git add -A')).toContain(MADE)
})
for (const command of ['echo .env > .gitignore; echo KEY=1 > .env; git add -A', 'echo KEY=1 > .env; git add -u', 'echo KEY=1 >> .env; git commit -am x', "sed -i '' 's/a/b/' .env; git commit -qam x", 'echo KEY=1 > .env; git commit -m x .']) {
  test(`a tracked .env is stopped: ${command}`, async ($, on) => {
    madeStub(on, { tracked: ['/repo/.env'] })
    expect(await denied($, command)).toContain(MADE)
  })
}

test('an ignored .env passes, asked in the folder that is staged', async ($, on) => {
  const argvs: string[][] = []
  const envs: unknown[] = []
  madeStub(on, { ignored: ['/repo/.env', '/other/sub/.env'], argvs, envs })
  expect(await denied($, 'echo KEY=1 > .env && git add -A && git commit -m x')).toBe('')
  expect(argvs[0]).toEqual(['git', 'check-ignore', '-q', '--', '/repo/.env'])
  expect(envs[0]).toMatchObject({ LC_ALL: 'C' })
  argvs.length = 0
  expect(await denied($, 'cd /other/sub && echo KEY=1 > .env && git add -A && git commit -m x')).toBe('')
  expect(argvs[0]).toEqual(['git', '-C', '/other/sub', 'check-ignore', '-q', '--', '/other/sub/.env'])
  expect(await denied($, 'echo node_modules >> .gitignore; echo KEY=1 > .env && git add -A && git commit -m x')).toBe('')
})
for (const command of [
  'echo KEY=1 > .env; git add -A -f', 'echo KEY=1 > .env; git add --force .', 'echo KEY=1 > .env; git -c core.excludesFile=/dev/null add -A',
  'echo a > .gitignore; echo KEY=1 > .env; git add -A', 'rm .gitignore; echo KEY=1 > .env; git add -A', "echo '!.env' >> .gitignore; echo KEY=1 > .env; git add -A",
  'echo KEY=1 > .env; git --work-tree=/x add -A', 'echo KEY=1 > .env; GIT_DIR=/x git add -A',
]) {
  test(`an ignored .env is stopped when the command may undo that: ${command}`, async ($, on) => {
    madeStub(on, { ignored: ['/repo/.env'] })
    expect(await denied($, command)).toContain(MADE)
  })
}
test('a folder known to be one takes the .env, a file does not', async ($, on) => {
  madeStub(on, { dirs: ['/repo/config'] })
  expect(await denied($, 'cp ../a/.env config; git add -A')).toContain(MADE)
  expect(await denied($, 'cp ../a/.env plain.txt; git add -A')).toBe('')
})
test('where git cannot say whether the .env is ignored, the reason says so', async ($, on) => {
  madeStub(on, { notARepo: ['/new'] })
  expect(await denied($, 'cd /new && git init && echo KEY=1 > .env && git add -A')).toContain('nicht prüfbar')
})
test('a glob that cannot match the .env passes, one that can does not', async ($, on) => {
  madeStub(on)
  expect(await denied($, 'cp a.txt .e"nv"; git add src/*.ts')).toBe('')
  expect(await denied($, 'cp a.txt .e"nv"; git add *')).toContain(MADE)
})
test('PowerShell: a .env written and staged by one command is stopped', async ($, on) => {
  madeStub(on)
  expect((await call($, { tool: 'PowerShell', command: "'KEY=1' > .env; git add -A; git commit -m x" })).deny).toContain(MADE)
})

// A loop that only reads git state in folders the shell lists
const LOOP = `git -C ${DIR} commit -q -m "a" ; cd /path ; for m in */; do echo "$m $(git -C $m status --short | wc -l) $(git -C $m log --format='%an %s' -1)"; done`
test('a loop that only reads git state needs no resolving', async ($, on) => {
  const argvs: string[][] = []
  gitStub(on, { argvs, repos: [DIR] })
  expect((await call($, { tool: 'Bash', command: LOOP })).deny).toBeUndefined()
  expect([...new Set(argvs.map(a => a[2]))]).toEqual([DIR])
})
test('the commit beside such a loop is still checked', async ($, on) => {
  gitStub(on, { repos: [DIR], dirty: DIR })
  expect((await call($, { tool: 'Bash', command: LOOP })).deny).toContain('would include a .env file')
})
for (const sub of ['status', 'log -1', 'diff --stat', 'show HEAD', 'rev-parse HEAD', 'ls-files', 'branch', 'branch -a', 'branch --show-current', 'remote -v', 'remote get-url origin', 'stash list', 'worktree list', 'config --get user.name', '--no-pager log', 'status 2>/dev/null']) {
  test(`git -C $m ${sub} beside a commit runs`, async ($, on) => {
    gitStub(on, { repos: [DIR] })
    expect((await call($, { tool: 'Bash', command: `git -C ${DIR} commit -m a; for m in */; do git -C $m ${sub}; done` })).deny).toBeUndefined()
  })
}
for (const sub of ['commit -m x', 'add -A', 'stash', 'stash pop', '$sub', 'x', 'merge a', 'pull', 'branch -D x', 'remote add a b', 'config alias.log commit', '-c core.pager=x log', '-c alias.x=commit x', '--exec-path=/x status', 'log --output=.env', 'diff --ext-diff', '']) {
  test(`git -C $m ${sub} beside a commit stays stopped`, async ($, on) => {
    gitStub(on, { repos: [DIR] })
    expect((await call($, { tool: 'Bash', command: `git -C ${DIR} commit -m a; for m in */; do git -C $m ${sub}; done` })).deny).toContain("couldn't resolve the git -C directory")
  })
}

// ---- Found against real git and real shells: verdicts that did not match what was committed
for (const command of [
  'echo KEY=1 > .env; git add --al',
  'echo KEY=1 > .env; "git" add -A; "git" commit -m x',
  "echo KEY=1 > .env; git 'add' .; git 'commit' -m x",
  'echo KEY=1 > .env; rm -i .env; git add -A',
  'curl -s https://example.com/a -o .env && git add -A',
  'curl -so .env https://example.com/a && git add -A',
  'curl -o.env https://example.com/a && git add -A',
  'if true; then f() { git add -A; }; fi; echo KEY=1 > .env; f',
  'curl --output=.env https://example.com/a && git add -A',
  'wget -qO .env https://example.com/a; git add -A',
  'sort -o .env env.txt && git add -A',
  'openssl rand -hex 8 -out .env; git add -A',
  'echo KEY=1 > "$PWD/.env"; git add -A',
  'cd sub; echo KEY=1 > $(pwd)/.env; git add -A',
  'PWD=config; echo KEY=1 > $PWD/.env; git add -A',
  'F="$PWD/.env"; echo KEY=1 > "$F"; git add -A',
  'F=$(pwd)/.env; cp a.txt $F && git add -A',
  'F="$(git rev-parse --show-toplevel)/.env"; cp a.txt "$F" && git add -A',
  'F=${1:-.env}; echo KEY=1 > $F; git add -A',
  'D=$PWD; F=$D/.env; echo KEY=1 > $F; git add -A',
  'cd sub; F=$PWD/.env; echo KEY=1 > $F; git add -A',
  'T=$(mktemp -d); T=.; echo KEY=1 > $T/.env; git add -A',
  'T=$(mktemp -d ./tmpXXX); echo KEY=1 > $T/.env; git add -A',
  'TMPDIR=.; T=$(mktemp -d); echo KEY=1 > $T/.env; git add -A',
  'T=$(mktemp -d); cp a.txt $T/.env; cp $T/.env .; git add -A',
  'echo .env > .gitignore; git clean -fd; echo KEY=1 > .env; git add -A',
  'echo .env > .gitignore; git stash -u; echo KEY=1 > .env; git add -A',
]) {
  test(`a .env made and staged is stopped, also so: ${command}`, async ($, on) => {
    madeStub(on)
    expect(await denied($, command)).toContain(MADE)
  })
}
for (const command of [
  'echo KEY=1 > "$PWD/.env" && git add -A && git commit -m x',
  'echo KEY=1 > ${PWD}/.env && git add -A',
  'cp .env.example $(pwd)/.env && git add -A',
  'F="$PWD/.env"; echo KEY=1 > "$F"; git add -A',
  'git init -q; echo KEY=1 > .env; git add -A; git commit -m x',
]) {
  test(`an ignored .env passes, also so: ${command}`, async ($, on) => {
    madeStub(on, { ignored: ['/repo/.env'] })
    expect(await denied($, command)).toBe('')
  })
}
for (const command of [
  'T=$(mktemp -d); echo KEY=1 > $T/.env; git add -A; git commit -m x',
  'T=$(mktemp -d) && cp .env.example "$T/.env" && git add -A && git commit -m x',
  'git add -A; git commit -m x; for d in a; do (cd $d; ls); done; echo KEY=1 > .env',
  'git add -A; git commit -m x; if (cd sub); then echo KEY=1 > .env; fi',
  'touch .gitignore; echo .env >> .gitignore; echo KEY=1 > .env; git add -A',
  'curl -s https://example.com/a -o a.txt; git add -A; git commit -m ".env"',
  'L=$(date +%s).log; npm test > "$L"; git add -A; git commit -m x',
  'F="$PWD/.env"; cat "$F" > a.txt; git add -A; git commit -m x',
]) {
  test(`no false alarm for a .env, also so: ${command}`, async ($, on) => {
    madeStub(on)
    expect(await denied($, command)).toBe('')
  })
}
test('a commit that takes nothing along passes beside a tracked .env', async ($, on) => {
  madeStub(on, { tracked: ['/repo/.env'] })
  expect(await denied($, 'echo KEY=1 > .env; git commit --allow-empty -m x')).toBe('')
})
test('sed -i.bak leaves a copy that .gitignore may not cover', async ($, on) => {
  madeStub(on, { ignored: ['/repo/.env'] })
  for (const flag of ['-i.bak', '-i .bak', '--in-place=.bak', '-Ei.bak']) {
    expect(await denied($, `sed ${flag} 's/a/b/' .env; git add -A`)).toContain('schreibt .env.bak')
  }
  expect(await denied($, "sed -i '' 's/a/b/' .env; git add -A")).toBe('')
  expect(await denied($, "sed -i 's/a/b/' .env; git add -A")).toBe('')
})
test('a repository the command makes in a folder does not have the .gitignore around it', async ($, on) => {
  madeStub(on, { ignored: ['/repo/.env', '/repo/sub/.env'] })
  for (const command of ['cd sub; git init -q; echo KEY=1 > .env; git add -A', 'git init -q sub; cd sub; echo KEY=1 > .env; git add -A', 'git -C sub init; echo KEY=1 > sub/.env; git -C sub add -A', 'echo .env > .gitignore; cd sub; git init; echo KEY=1 > .env; git add -A']) {
    expect(await denied($, command)).toContain('nicht prüfbar')
  }
  expect(await denied($, 'cd sub && git init && echo .env > .gitignore && echo KEY=1 > .env && git add -A')).toBe('')
  expect(await denied($, 'cd sub; echo KEY=1 > .env; git add -A; git init')).toBe('')
})
for (const sub of ['fetch -q', 'push', 'tag', 'grep -n foo', 'reflog -3', 'ls-remote --heads origin', 'config user.email']) {
  test(`git -C $m ${sub} beside a commit runs too`, async ($, on) => {
    gitStub(on, { repos: [DIR] })
    expect((await call($, { tool: 'Bash', command: `git -C ${DIR} commit -m a; for m in */; do git -C $m ${sub}; done` })).deny).toBeUndefined()
  })
}
for (const sub of ['fetch --upload-pack=./x', 'push --receive-pack ./x', 'grep -O./x foo', 'config --edit']) {
  test(`git -C $m ${sub} beside a commit stays stopped too`, async ($, on) => {
    gitStub(on, { repos: [DIR] })
    expect((await call($, { tool: 'Bash', command: `git -C ${DIR} commit -m a; for m in */; do git -C $m ${sub}; done` })).deny).toContain("couldn't resolve")
  })
}
test('cd into a folder that cannot be named: reading there is fine, a commit is not', async ($, on) => {
  gitStub(on, { repos: [DIR] })
  const run = async (what: string) => (await call($, { tool: 'Bash', command: `git -C ${DIR} commit -m a; for m in */; do (cd "$m" && ${what}); done` })).deny
  expect(await run('git status -s')).toBeUndefined()
  expect(await run('git log -1')).toBeUndefined()
  expect(await run('git log -1 && git commit -m x')).toContain("couldn't resolve the directory")
})
