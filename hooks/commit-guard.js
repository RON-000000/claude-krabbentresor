// The commit guard for secret-box: whether a Bash command stages or commits a
// .env file. It reads the command the way bash does (quotes, $VAR, $( ),
// heredocs, cd and -C) and asks git which files a run would touch.

// .env, .env.local, .env.production ... but not .env.example and friends
const TEMPLATES = 'example|sample|template|dist'
const TEMPLATE = new RegExp(`\\.(${TEMPLATES})$`)
export function isEnvFile(path) {
  const base = String(path || '').split(/[\\/]/).pop()
  return /^\.env(\.[\w.-]+)?$/.test(base) && !TEMPLATE.test(base)
}

// git's global long options that take a value (--git-dir dir, --work-tree=dir ...)
const GIT_VALUE_LONG_OPTS = 'git-dir|work-tree|namespace|exec-path|super-prefix|config-env'
const GIT_VALUE_LONG_OPT = new RegExp(`^--(${GIT_VALUE_LONG_OPTS})$`)

// /x on Mac and Linux; C:\x, C:/x or \\server\share on Windows
export function isAbsolute(path) {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

// Split a shell command into its simple commands, in order, the way bash
// reads it: quotes, escapes, $VAR / ${VAR}, $( ) and backticks, heredocs.
// A word is a list of parts: { lit, q } text (q: it was quoted), { name } a
// variable, { sub } anything else that expands ($(..), $1, ${x:-y} ...).
// The commands inside $( ) and backticks come out as commands too, and so do
// a quoted string or a heredoc body that itself runs git (bash -c '...',
// ssh host "...", bash <<EOF): a miss there would skip a repository.
// `spans`, when given, collects where the text is only data (see withoutData).
// `isStrict`: quoted strings and heredocs stay text, whatever they hold.
// A redirection's target is a word like any other, marked `redir` with its
// operator when it writes; the 2 of 2> is marked `fd`.
function shellCommands(src, spans = null, isStrict = false) {
  const out = []
  let i = 0
  const parse = (inSub) => {
    let words = []
    let word = null
    let depth = 0
    // Whether the next command surely runs once its turn comes: it starts the
    // command or follows ; or a newline, outside ( ), $( ) and every if, loop,
    // case or { } body (ctl counts those open, across newlines), and is not a
    // member of a pipe or a & background job (a subshell)
    let sureNext = true
    let ctl = 0
    // After && || or |, a newline continues the list rather than ending it
    let cont = false
    // The command before follows a single |: it runs in a subshell
    let afterPipe = false
    // The operator that ended the last command at this level
    let lastOp
    const heredocs = []
    // Quoted text and heredoc bodies of the command being read, which are only
    // data if it turns out to be a data program whose output is not piped on
    let pending = []
    let owner = { data: false }
    let redir = null
    const begin = () => {
      cont = false
      word ??= { parts: [], start: i, ...(redir && { redir }) }
      redir = null
    }
    const part = (p) => {
      begin()
      const last = word.parts.at(-1)
      if (p.lit !== undefined && last?.lit !== undefined && last.q === p.q) last.lit += p.lit
      else word.parts.push(p)
    }
    const endWord = () => {
      if (word) words.push({ ...word, raw: src.slice(word.start, i) })
      word = null
    }
    // op: what ends the command (&& || ; | & a newline or ), none at the end)
    const endCmd = (alone = true, op) => {
      endWord()
      redir = null
      if (words.length) {
        words.sure = alone && sureNext && ctl === 0 && depth === 0 && !inSub
        // For a cd: it runs in this shell, at the top of the command, not
        // inside a body, a subshell or a pipe. `atLevel`: at the command's own
        // level, where an operator ends a list. `prev`/`op`: around it.
        words.atLevel = depth === 0 && !inSub
        words.top = alone && !afterPipe && ctl === 0 && words.atLevel
        words.prev = lastOp
        words.op = op
        words.sub = inSub
        owner.words = words
        lastOp = op
        // Only at the top: in ( ), { }, an if or a loop the output may still be
        // piped on as a whole: { cat <<'EOF'; } | sh. (A ) has already
        // taken depth down when it ends the command inside it.)
        const isTop = ctl === 0 && depth === 0 && op !== ')' && !inSub && !BODY.test(literal(words[0]) ?? '')
        owner.data = spans !== null && isTop && op !== '|' && DATA_PROGRAM.test(commandName(words) ?? '')
        if (owner.data) spans.push(...pending)
        afterPipe = false
        // if, while ... and { open a body, fi, done, esac and } close one:
        // as the leading words, and { after `function name`
        for (const w of words) {
          const t = literal(w) ?? ''
          if (/^(if|while|until|for|select|case|\{)$/.test(t)) ctl++
          else if (/^(fi|done|esac|\})$/.test(t)) ctl = Math.max(0, ctl - 1)
          else if (t === 'function') {
            if (words.some(x => literal(x) === '{')) ctl++
            break
          } else if (!/^(then|do|else|elif|!|time)$/.test(t)) break
        }
        out.push(words)
      }
      words = []
      pending = []
      owner = { data: false }
    }
    // A quoted string or heredoc body that runs git is shell code: read it too
    const nested = (text) => {
      if (!isStrict && gitRuns(text, 'commit|add|stage')) out.push(...unsure(shellCommands(text)))
    }
    const subst = () => {
      // at "$(": read the commands up to the matching ")"
      i += 2
      parse(true)
      i++
    }
    const dollar = () => {
      begin()
      const start = i
      if (src.startsWith('$((', i)) {
        const end = src.indexOf('))', i)
        i = end < 0 ? src.length : end + 2
        return part({ sub: src.slice(start, i) })
      }
      if (src[i + 1] === '(') {
        subst()
        return part({ sub: src.slice(start, i) })
      }
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i)
        i = end < 0 ? src.length : end + 1
        const inner = src.slice(start + 2, i - 1)
        return part(/^[A-Za-z_]\w*$/.test(inner) ? { name: inner, raw: src.slice(start, i) } : { sub: src.slice(start, i) })
      }
      const name = src.slice(i + 1).match(/^[A-Za-z_]\w*/)
      if (name) {
        i += 1 + name[0].length
        return part({ name: name[0], raw: src.slice(start, i) })
      }
      if (/[0-9@*#?$!-]/.test(src[i + 1] || '')) {
        i += 2
        return part({ sub: src.slice(start, i) })
      }
      i++
      part({ lit: '$', q: false })
    }
    const backtick = () => {
      begin()
      const start = i
      let body = ''
      for (i++; i < src.length && src[i] !== '`'; i++) body += src[i] === '\\' && i + 1 < src.length ? src[++i] : src[i]
      i++
      out.push(...unsure(shellCommands(body, null, isStrict)))
      part({ sub: src.slice(start, i) })
    }
    const readHeredocs = () => {
      for (const h of heredocs.splice(0)) {
        let body = ''
        const from = i
        let to = i
        while (i < src.length) {
          let end = src.indexOf('\n', i)
          if (end < 0) end = src.length
          const line = src.slice(i, end)
          to = i
          i = Math.min(end + 1, src.length)
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break
          body += line + '\n'
          to = i
        }
        // An unquoted delimiter's body still runs $( ) and backticks
        if (h.owner.data && (h.quoted || !/[`]|\$\(/.test(body))) spans.push([from, to])
        if (h.owner.words) Object.assign(h.owner.words, { body: h.strip ? body.replace(/^\t+/gm, '') : body, bodyQuoted: h.quoted })
        nested(body)
      }
    }
    while (i < src.length) {
      const ch = src[i]
      if (ch === '\n') {
        endCmd(true, '\n')
        if (!cont) sureNext = true
        i++
        readHeredocs()
      } else if (ch === ' ' || ch === '\t' || ch === '\r') {
        endWord()
        i++
      } else if (ch === '#' && !word) {
        while (i < src.length && src[i] !== '\n') i++
      } else if (ch === ')' && inSub && depth === 0) {
        endCmd(true, ')')
        return
      } else if (ch === '&' && src[i + 1] === '>') {
        // &> file: a redirection, not a background job
        endWord()
        redir = src[i + 2] === '>' ? '>>' : '>'
        i += redir.length + 1
      } else if (';&|()'.includes(ch)) {
        if (ch === '(') depth++
        if (ch === ')') depth--
        // a single | or & puts the command before it in a subshell
        const isSub = (ch === '|' || ch === '&') && src[i + 1] !== ch && src[i - 1] !== ch
        endCmd(!isSub, src[i + 1] === ch && (ch === '&' || ch === '|') ? ch + ch : ch)
        if (isSub && ch === '|') afterPipe = true
        sureNext = ch === ';'
        cont = ch === '&' || ch === '|'
        i++
      } else if (src.startsWith('<<', i) && src[i + 2] !== '<') {
        // a heredoc: its body starts on the next line, and is not shell code
        endWord()
        i += 2
        const strip = src[i] === '-'
        if (strip) i++
        while (src[i] === ' ' || src[i] === '\t') i++
        const m = src.slice(i).match(/^(?:'([^']*)'|"([^"]*)"|\\?([^\s;&|<>()]+))/)
        if (m) {
          heredocs.push({ delim: m[1] ?? m[2] ?? m[3], strip, quoted: !m[3] || m[0].startsWith('\\'), owner })
          i += m[0].length
        }
      } else if (ch === '<' || ch === '>') {
        // a redirection: 2>&1, >&2, <<< ... (its target is the next word)
        if (word?.parts.every(p => !p.q && /^\d+$/.test(p.lit ?? ''))) word.fd = true
        endWord()
        const from = i
        while (src[i] === '<' || src[i] === '>') i++
        const op = src.slice(from, i)
        redir = op.includes('>') ? op : null
        if (op === '>' && src[i] === '|') i++
        if (src[i] === '&') for (i++; /[0-9-]/.test(src[i] || ''); i++) redir = null
      } else if (ch === "'") {
        let end = src.indexOf("'", i + 1)
        if (end < 0) end = src.length
        const text = src.slice(i + 1, end)
        part({ lit: text, q: true })
        pending.push([i + 1, end])
        i = end + 1
        nested(text)
      } else if (ch === '$' && src[i + 1] === "'") {
        begin()
        let text = ''
        const from = i + 2
        for (i += 2; i < src.length && src[i] !== "'"; i++) text += src[i] === '\\' && i + 1 < src.length ? src[i] + src[++i] : src[i]
        pending.push([from, i])
        i++
        part({ lit: ansiText(text), q: true })
      } else if (ch === '"') {
        let text = ''
        part({ lit: '', q: true })
        const from = i + 1
        for (i++; i < src.length && src[i] !== '"';) {
          if (src[i] === '\\' && '$`"\\\n'.includes(src[i + 1] || 'x')) {
            if (src[i + 1] !== '\n') part({ lit: src[i + 1], q: true })
            text += src.slice(i, i + 2)
            i += 2
          } else if (src[i] === '$') {
            const at = i
            dollar()
            text += src.slice(at, i)
          } else if (src[i] === '`') {
            const at = i
            backtick()
            text += src.slice(at, i)
          } else {
            part({ lit: src[i], q: true })
            text += src[i++]
          }
        }
        // $( ) and backticks in double quotes run: such a string is not only data
        if (!/[`]|\$\(/.test(text)) pending.push([from, i])
        i++
        nested(text)
      } else if (ch === '\\') {
        // An escaped space, quote or operator is that character. Any other
        // backslash stays: C:\repo is a Windows path, not C:repo.
        const next = src[i + 1]
        if (next === '\n') i += 2
        else if (next !== undefined && /[\s'"$`;&|<>(){}*?#!~\[\]]/.test(next)) {
          part({ lit: next, q: true })
          i += 2
        } else {
          part({ lit: '\\', q: false })
          i++
        }
      } else if (ch === '$') {
        dollar()
      } else if (ch === '`') {
        backtick()
      } else {
        part({ lit: ch, q: false })
        i++
      }
    }
    endCmd()
  }
  parse(false)
  return out
}

// $'..' as bash reads it: \x2e, \056 and \u002e are a dot, \n is a line end
function ansiText(text) {
  const named = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v' }
  return text.replace(/\\(?:x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|([0-7]{1,3})|([^]))/g, (_, x, u, o, ch) =>
    ch !== undefined ? named[ch] ?? ch : String.fromCharCode(parseInt(x ?? u ?? o, o === undefined ? 16 : 8)))
}

// A word as written, for a message: "$W" shows as $W
function unquoted(raw) {
  return String(raw || '').replace(/["']/g, '') || '?'
}

// Commands read out of a quoted string, a heredoc or backticks may never run
function unsure(cmds) {
  for (const c of cmds) {
    c.sure = c.top = false
    c.inner = true
  }
  return cmds
}

// Programs that take their quoted arguments and heredoc as data, not as shell
// code: a search pattern, text to print or write, a script in another
// language. (python and node could run a shell themselves; the guard can't
// read a commit made that way anyway, e.g. subprocess.run(['git', 'commit']).)
// Not a shell, ssh, eval, xargs, su, watch ...: what they get is run.
const DATA_PROGRAM = /^(grep|egrep|fgrep|rg|ag|ack|sed|awk|gawk|jq|echo|printf|cat|python[\d.]*|py|node|deno|ruby|perl|php)$/
const WRAPPERS = /^(env|sudo|nohup|nice|time|command|builtin|exec|stdbuf)$/
// Words that open or continue a body (time and ! do not)
const BODY = /^(if|then|elif|else|do|while|until|\{)$/
// What else may run beside the data for it to stay data: programs that run no
// code of their own. Not a shell, ., source, ./x, make, npm run, xargs, find,
// eval, $x ...: any of them could run a file the command just wrote.
const INERT = /^(cd|pushd|popd|pwd|ls|mkdir|touch|true|false|test|\[|:|wc|head|tail|sort|uniq|cut|tr|diff|tee|fi|done|esac|\})$/

// The program a simple command runs: past VAR=x, if/then/do ..., and env,
// sudo, nohup ... with their options. null when that can't be told.
function commandName(words) {
  let wrapped = false
  for (const w of words) {
    const t = literal(w)
    if (t === null) return null
    if (LEADS.test(t) || isAssignment(w) || (wrapped && /^-/.test(t))) continue
    if (WRAPPERS.test(t)) {
      wrapped = true
      continue
    }
    return t.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')
  }
  return null
}

// The command with the text that is only data blanked out: each quoted
// string and heredoc body given to a DATA_PROGRAM at the command's own level,
// whose output is not piped on (into sh, say). Not blanked: anything in
// $( ) or backticks (its output becomes code or arguments), a double-quoted
// string or unquoted heredoc holding $( ) or a backtick (they run), and
// anything the reading here gets wrong, which is then still checked. Nothing
// is blanked when anything else in the command could run code.
export function withoutData(cmd) {
  const spans = []
  shellCommands(cmd, spans)
  let out = ''
  let at = 0
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (from < at) continue
    out += cmd.slice(at, from) + cmd.slice(from, to).replace(/[^\n]/g, ' ')
    at = to
  }
  out += cmd.slice(at)
  // Codex, PR #38: data the same command then runs (> run.sh && . ./run.sh)
  // is code. Every command left must be a data program or an inert one.
  const runsOnly = shellCommands(out).every(c => {
    const name = commandName(c)
    return name === null ? c.every(isAssignment) : DATA_PROGRAM.test(name) || INERT.test(name)
  })
  return runsOnly ? out : cmd
}

// A word that is only literal text, as the command will see it
function literal(word) {
  return word.parts.every(p => p.lit !== undefined) ? word.parts.map(p => p.lit).join('') : null
}

// Every text a word could expand to, from what the command assigns (and
// HOME); null when one of them can't be known: $(..), a variable set elsewhere.
async function expand($, word, vars, at, seen = new Set()) {
  let texts = ['']
  for (const [n, p] of word.parts.entries()) {
    let options
    if (p.lit !== undefined) {
      // ~ at the start of an unquoted word is the home folder
      if (n === 0 && !p.q && /^~(\/|\\|$)/.test(p.lit)) {
        const home = await values($, vars, 'HOME', at, seen)
        if (!home) return null
        options = home.map(h => h + p.lit.slice(1))
      } else options = [p.lit]
    } else if (p.name !== undefined) {
      options = await values($, vars, p.name, at, seen)
      if (!options) return null
    } else return null
    texts = texts.flatMap(t => options.map(o => t + o))
    if (texts.length > MAX_DIRS) return null
  }
  return [...new Set(texts)]
}
const MAX_DIRS = 16

// Every value a variable could hold at command `at`: each value the command
// assigns it anywhere, plus the value it had before when no assignment has
// surely run by then. A hook reads only the environment variables it names,
// so HOME is the one known from outside the command.
async function values($, vars, name, at, seen) {
  const own = vars.get(name)
  const out = []
  if (own) {
    if (seen.has(name)) return null // W=$W/x
    for (const w of own.words) {
      const v = w && (await expand($, w, vars, at, new Set([...seen, name])))
      if (!v) return null
      out.push(...v)
    }
    if (own.sureAt < at) return [...new Set(out)]
  }
  if (name !== 'HOME' && name !== 'CDPATH') return null
  try {
    // Each name literal: the engine lists the variables a module reads
    const value = name === 'HOME' ? await $.env.get('HOME') : await $.env.get('CDPATH')
    // An unset CDPATH is no CDPATH; an unset HOME is not known
    if (value == null) return name === 'CDPATH' ? [...new Set([...out, ''])] : null
    return [...new Set([...out, value])]
  } catch { return null }
}

// What a command assigns: name -> every value word given to it anywhere
// (null for a value that can't be known). Not in order and never replaced:
// `false && W=/x`, a loop, or `W=` in a message read as code may or may not
// run, so the guard checks every directory a -C could be.
// `isLoose`: a for loop's variable holds the words the loop spells out.
function assignments(cmds, isLoose = false) {
  const vars = new Map()
  // sureAt: the first command index where an assignment has surely run
  const add = (name, word, at) => {
    if (!name) return
    if (!vars.has(name)) vars.set(name, { words: [], sureAt: Infinity })
    const v = vars.get(name)
    v.words.push(word)
    if (at !== undefined) v.sureAt = Math.min(v.sureAt, at)
  }
  for (const [at, all] of cmds.entries()) {
    // then W=/x, do W=/x ...: inside a branch or a loop
    const lead = all.findIndex(w => !/^(if|then|elif|else|do|while|until|!|\{|time)$/.test(literal(w) ?? ''))
    if (lead < 0) continue
    const words = all.slice(lead)
    const first = literal(words[0]) ?? ''
    // W=/x, W=/x git ..., export / declare / local / readonly W=/x. Only an
    // assignment alone, run for sure, sets W for what follows; W=/x git ...
    // sets it for that git only, which still expands $W to the old value.
    const isDeclare = /^(export|declare|typeset|local|readonly)$/.test(first)
    const sure = all.sure && lead === 0 && (isDeclare || words.every(isAssignment)) ? at : undefined
    for (const w of isDeclare ? words.slice(1) : words) {
      const m = assignmentOf(w)
      if (!m) {
        if (isDeclare) continue
        break
      }
      add(m[1], { parts: [{ ...w.parts[0], lit: w.parts[0].lit.slice(m[0].length) }, ...w.parts.slice(1)] }, sure)
    }
    // A loop, unset or read sets a variable to something the command can't tell
    if (/^(for|select)$/.test(first) && words[1]) {
      const list = isLoose && literal(words[2] ?? { parts: [] }) === 'in' ? words.slice(3).flatMap(braces) : []
      for (const w of list.length ? list : [null]) add(literal(words[1]), w, at)
    }
    if (/^(unset|read|mapfile|readarray|getopts)$/.test(first)) {
      for (const w of words.slice(1)) if (!/^-/.test(literal(w) ?? '-')) add(literal(w), null, at)
    }
  }
  return vars
}

// The repositories a command's git calls run in: each `git -C <dir>`, on top
// of the directory a `cd` or `pushd` before it moved to, and the session's own
// directory ('') for a plain `git`. A directory that can't be worked out comes
// back as { unresolved: the text as written, kind: '-C' or 'cd' }.
// `cdsWork`: the same if every cd that surely runs also works. What is missing
// then is a place git runs in only after a cd has failed.
// `trace`, when given, brings its own `cmds` and gets, for each of them, the
// directories it may run in (`at`) and those its git call names (`git`).
async function gitDirs($, cmd, cdsWork = false, trace = null) {
  const dirs = new Map()
  const cmds = trace?.cmds ?? shellCommands(cmd)
  const vars = assignments(cmds)
  // Where the next command runs if every cd so far in this && chain worked,
  // and where it runs if one of them failed: bash skips the rest of the
  // chain, and the command after the next ; newline or || runs there
  let cur = ['']
  let failed = []
  // bash keeps the directory as text (cd -L, its default) or as the disk
  // resolved it (cd -P, or every cd after set -P). `physical` holds the
  // directories whose text bash resolved; `plain` those it kept as text.
  // `mode` is what a cd with no -L or -P does: 'L', 'P', or 'both' when a
  // set -P may or may not have run.
  const physical = new Set()
  const plain = new Set([''])
  let mode = 'L'
  for (const [index, words] of cmds.entries()) {
    if (trace) trace.at[index] = cur
    const lead = words.findIndex(w => !LEADS.test(literal(w) ?? '') && !isAssignment(w))
    const moved = lead >= 0 && CD.test(literal(words[lead]) ?? '') ? await cdTargets($, words.slice(lead), vars, index) : undefined
    // eval cd ... moves this shell to a place its text alone can't show
    if (lead >= 0 && literal(words[lead]) === 'eval' && words.slice(lead + 1).some(w => /(^|[\s;&|("'])(cd|pushd|popd)\b/.test(w.raw))) {
      cur = uniq([...cur, { unresolved: unquoted(words.slice(lead).map(w => w.raw).join(' ')), kind: 'cd' }])
    }
    // set -P, set -o physical (and +P, +o physical) change what a cd does after
    if (lead >= 0 && literal(words[lead]) === 'set') {
      const on = physicalOption(words.slice(lead + 1))
      if (on !== undefined) {
        const now = on === null ? 'both' : on ? 'P' : 'L'
        mode = words.sure && lead === 0 && now !== 'both' ? now : mode === now ? now : 'both'
      }
    }
    if (moved) {
      const there = []
      const how = moved.mode ?? mode
      for (const dir of cur) {
        for (const to of moved.to) {
          if (typeof dir !== 'string' || typeof to !== 'string') {
            there.push(join(dir, to))
            continue
          }
          for (const isResolved of [physical.has(dir), ...(plain.has(dir) && physical.has(dir) ? [false] : [])]) {
            // cd -P: the disk resolves the whole path, as git -C does
            if (how !== 'L') {
              const p = join(dir, to)
              physical.add(p)
              there.push(p)
            }
            if (how === 'P') continue
            // cd -L on a resolved directory: the target's own . and .. go by
            // its text, and a .. past it is the resolved directory's parent,
            // which git finds by resolving dir/.. too
            if (isResolved && !isAbsolute(to)) {
              const p = join(dir, lexical(to))
              physical.add(p)
              there.push(p)
            } else {
              const p = await logical($, join(dir, to))
              if (typeof p === 'string') plain.add(p)
              there.push(p)
            }
          }
        }
      }
      there.splice(0, there.length, ...capped(uniq(there), words[lead + 1]?.raw))
      // Only `cd X && ...`, run in this shell with nothing before it that
      // could skip it, surely moves what follows in the chain. Any other cd
      // may or may not have run: check both directories.
      // VAR=x before the cd sets VAR for it alone, and can't keep it from running
      const isPlain = words.top && words.slice(0, lead).every(isAssignment)
      if (cdsWork && isPlain && words.sure) {
        cur = there
      } else if (isPlain && words.op === '&&' && words.prev !== '||') {
        failed = uniq([...failed, ...cur])
        cur = there
      } else cur = capped(uniq([...cur, ...there]), words[lead + 1]?.raw)
    }
    // git, git.exe or a path to it; then its global options, up to the subcommand
    const at = moved !== undefined ? -1 : words.findIndex(w => /(^|[\\/])git(\.exe)?$/i.test(literal(w) ?? ''))
    if (at >= 0) {
      let found = cur
      let unresolved = null
      for (let k = at + 1; k < words.length; k++) {
        const opt = literal(words[k])
        let value = null
        if (opt === '-C') value = words[++k]
        else if (opt === null && words[k].parts[0].lit?.startsWith('-C') && !words[k].parts[0].q) {
          value = { parts: [{ ...words[k].parts[0], lit: words[k].parts[0].lit.slice(2) }, ...words[k].parts.slice(1)], raw: words[k].raw.slice(2) }
        } else if (opt?.startsWith('-C')) value = { parts: [{ lit: opt.slice(2), q: false }], raw: opt.slice(2) }
        else if (opt === '-c' || GIT_VALUE_LONG_OPT.test(opt ?? '')) k++
        else if (!/^-/.test(opt ?? words[k].parts[0].lit ?? '')) break
        if (!value) continue
        const texts = await expand($, value, vars, index)
        if (!texts) {
          unresolved ??= unquoted(value.raw)
          continue
        }
        // git -C a -C b runs in a/b; an absolute -C starts over
        found = found.flatMap(dir => texts.map(text => join(dir, text)))
        if (found.length > MAX_DIRS) unresolved ??= unquoted(value.raw)
      }
      if (trace) trace.git[index] = unresolved === null ? found : [{ unresolved, kind: '-C' }]
      // Where a git that only reads runs does not matter: nothing is staged there
      if (onlyReads(words.slice(at + 1))) {
        if (unresolved !== null) continue
        found = found.filter(dir => typeof dir === 'string')
      }
      if (unresolved !== null) dirs.set('?' + unresolved, { unresolved, kind: '-C' })
      else for (const dir of found) dirs.set(key(dir), dir)
    }
    // The end of a list at the command's own level: a failed cd's skip stops here
    if (!words.inner && words.atLevel && words.op !== '&&') {
      cur = uniq([...cur, ...failed])
      failed = []
    }
  }
  // gitRuns saw a commit, but no git call came out here: check the session's repository
  if (dirs.size === 0) dirs.set('', '')
  // git.exe is run directly, not through Git Bash, so it can't read /e/repo
  const windows = await isWindows($)
  return uniq([...dirs.values()].map(dir => (windows && typeof dir === 'string' ? fromMsys(dir) : dir)))
}

// Whether git's arguments (after `git`) are a call that can't stage or commit: a
// subcommand known not to, no setting that could run something, no --output file
const READS = /^(?:fetch|push|tag|grep|reflog|ls-remote|name-rev|count-objects|status|log|diff|show|rev-parse|rev-list|ls-files|ls-tree|cat-file|describe|shortlog|blame|merge-base|show-ref|for-each-ref|check-ignore)$/
const LISTS = {
  branch: /^(?:-[arv]+|--(?:all|remotes|list|show-current|verbose|merged|no-merged|format=.*|sort=.*))$/,
  remote: /^(?:-v|--verbose|show|get-url|origin|upstream)$/,
  config: /^(?:--(?:get|get-all|list|local|global|show-origin)|-l|(?:user|remote|branch|core|init)\.[\w./-]+)$/,
}
function onlyReads(args) {
  args = argsOf(args)
  const texts = args.map(literal)
  let k = 0
  for (; k < texts.length && (texts[k] === null || texts[k].startsWith('-')); k++) {
    if (texts[k] === '-C') k++
    else if (!/^(?:-C.*|-P|--no-pager|--no-optional-locks|--literal-pathspecs)$/s.test(texts[k] ?? (args[k].parts[0].lit?.startsWith('-C') ? '-C' : ''))) return false
  }
  const [sub, ...rest] = texts.slice(k)
  if (rest.some(t => /^(?:-O|--(?:output|ext-diff|textconv|open-files|upload-pack|receive-pack|exec))/.test(t ?? ''))) return false
  if (READS.test(sub ?? '')) return true
  if (sub === 'stash' || sub === 'worktree') return rest[0] === 'list'
  // config user.name alone reads it, a second word sets it
  if (sub === 'config' && !(rest.length === 1 && /^\w/.test(rest[0] ?? '')) && !rest.some(t => /^(?:--get|--get-all|--list|-l)$/.test(t ?? ''))) return false
  return Object.hasOwn(LISTS, sub ?? '') && rest.every(t => t !== null && LISTS[sub].test(t))
}

// Words before a command that leave it the command: if, then, do ..., and
// builtin or command before cd
const LEADS = /^(if|then|elif|else|do|while|until|!|\{|time|builtin|command)$/
const CD = /^(cd|pushd|popd)$/
// A word that starts NAME=, unquoted: the match holds NAME and the NAME= prefix
const assignmentOf = w => (!w.parts[0]?.q && w.parts[0]?.lit?.match(/^([A-Za-z_]\w*)=/)) || null
const isAssignment = w => assignmentOf(w) !== null

// Where a cd, pushd or popd (words[0]) moves: { to, mode }, `to` each
// directory it may go to, relative or absolute ({ unresolved } when that can't
// be known), `mode` 'P' for -P, 'L' for -L, else undefined; null when it doesn't move
async function cdTargets($, words, vars, at) {
  const name = literal(words[0])
  let k = 1
  let stays = false
  let mode
  for (; k < words.length; k++) {
    const t = literal(words[k])
    if (t === '--') {
      k++
      break
    }
    if (!t || !/^-[LPe@n]+$/.test(t)) break
    // pushd -n and popd -n change only the stack
    if (name !== 'cd' && t.includes('n')) stays = true
    // the last of -L and -P wins
    if (/[LP]/.test(t)) mode = t.replace(/[^LP]/g, '').endsWith('P') ? 'P' : 'L'
  }
  if (stays) return null
  const to = await cdPlaces($, name, words[k], vars, at)
  return { to, mode }
}

async function cdPlaces($, name, target, vars, at) {
  const cannot = raw => [{ unresolved: raw, kind: 'cd' }]
  const written = `${name}${target ? ' ' + unquoted(target.raw) : ''}`
  // popd and a bare pushd go back to a directory from the stack, which may
  // have been set by an earlier call; cd - goes to $OLDPWD, the same
  if (name === 'popd' || !target && name === 'pushd') return cannot(written)
  if (!target) {
    // A bare cd goes home
    const home = await values($, vars, 'HOME', at, new Set())
    return home ?? cannot('cd (HOME is not known)')
  }
  const t = literal(target)
  if (t === '-' || name === 'pushd' && /^[+-]\d+$/.test(t ?? '')) return cannot(written)
  // ~user is another person's home
  if (!target.parts[0].q && /^~[^\/\\]/.test(target.parts[0].lit ?? '')) return cannot(written)
  const texts = await expand($, target, vars, at)
  if (!texts) return cannot(written)
  // A relative target is looked up in each CDPATH folder first. Check them
  // all, and the plain target: which one bash took depends on the disk.
  if (!texts.some(usesCdpath)) return texts
  const cdpath = await values($, vars, 'CDPATH', at, new Set())
  if (!cdpath) return cannot(`${written} (CDPATH is not known)`)
  const roots = [...new Set(cdpath.flatMap(v => v.split(':')).filter(Boolean))]
  const out = texts.flatMap(t => (usesCdpath(t) ? [t, ...roots.map(r => join(r, t))] : [t]))
  return out.length > MAX_DIRS ? cannot(written) : [...new Set(out)]
}

// bash skips CDPATH for /x, ., .., ./x and ../x
function usesCdpath(text) {
  return text !== '' && !isAbsolute(text) && !/^\.\.?([\\/]|$)/.test(text)
}

// Where a cd ends, as the next git sees it. bash's cd -L takes . and .. off
// the text (/a/link/.. is /a), while git -C would resolve the link first, so
// a cd's path is made plain by its text. A relative one with a .. starts
// from the session directory. (cd -P keeps the path for the disk to resolve.)
async function logical($, path) {
  if (typeof path !== 'string' || path === '') return path
  if (!isAbsolute(path) && path.split(/[\\/]/).includes('..')) {
    let cwd = ''
    try { cwd = await $.session.cwd() } catch {}
    if (!cwd) return { unresolved: path, kind: 'cd' }
    path = join(cwd, path)
  }
  return lexical(path)
}

// Whether set's words turn physical on (true), off (false), may do either
// (null: a word the command can't tell) or don't touch it (undefined)
function physicalOption(args) {
  let on
  for (const [n, w] of args.entries()) {
    const t = literal(w)
    if (t === '--') break
    if (t === null) return null
    if (/^-[A-Za-z]*P/.test(t)) on = true
    else if (/^\+[A-Za-z]*P/.test(t)) on = false
    else if (/^[-+][A-Za-z]*o$/.test(t) && literal(args[n + 1] ?? { parts: [] }) === 'physical') on = t[0] === '-'
  }
  return on
}

// A path with its . and .. taken off by its text: /a/b/../c is /a/c
export function lexical(path) {
  const root = path.match(/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+[\\/]?|[\\/])/)?.[0] ?? ''
  const parts = []
  for (const part of path.slice(root.length).split(/[\\/]+/)) {
    if (part === '' || part === '.') continue
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop()
    else if (part !== '..' || !root) parts.push(part)
  }
  const top = root.replace(/\\/g, '/')
  if (!parts.length) return top || '.'
  return (top && !top.endsWith('/') ? top + '/' : top) + parts.join('/')
}

// dir, then text on top of it: an absolute text starts over, '' stays
function join(dir, text) {
  if (typeof text !== 'string' || isAbsolute(text)) return text
  if (typeof dir !== 'string') return dir
  return !dir || text === '' ? text || dir : dir.replace(/[\\/]$/, '') + '/' + text
}
const key = dir => (typeof dir === 'string' ? dir : `?${dir.kind}?${dir.unresolved}`)
const uniq = list => [...new Map(list.map(d => [key(d), d])).values()]
const capped = (list, raw) => (list.length > MAX_DIRS ? [{ unresolved: unquoted(raw), kind: 'cd' }] : list)

// The same check the box's wait uses: every Windows sets OS=Windows_NT, in
// Git Bash too, while the session directory's shape can't tell a Git Bash
// /e/repo from a Linux one
export async function isWindows($) {
  try { return (await $.env.get('OS')) === 'Windows_NT' } catch { return false }
}

// /e/repo and /cygdrive/e/repo (Git Bash, Cygwin) as E:/repo; anything else as it is
export function fromMsys(path) {
  const m = String(path).match(/^\/(?:cygdrive\/)?([A-Za-z])(?=\/|$)(.*)$/)
  return m ? m[1].toUpperCase() + ':' + (m[2] || '/') : path
}

// Whether the command runs `git` as a command, then one of `subs`: not the
// same words inside a URL, a file name or an argument. git may follow ; & | (
// { ! ` $( a quote or a newline, then VAR=x assignments, if/then/do/while ...
// and wrappers with their options (sudo -u x --, env -i, xargs -0, time ...),
// as git, git.exe or a path to it, then its global options (-c x, -C dir,
// --git-dir dir, --no-pager ...).
// A miss lets a .env commit through, so when unsure this matches.
const ARG = String.raw`(?:"[^"]*"|'[^']*'|[^\s-]\S*)`
// Wrapper options that take a value (sudo -u x, env -u X, xargs -I {} ...).
// Each token has one reading only, so a long command can't make the regex backtrack.
const VALUE_OPTS = 'ugCDhprtUSadEILnPs'
function gitRunPattern(subs, flags) {
  const start = String.raw`(?:^|[;&|(\x60\n'"{!]|\$\()\s*`
  const option = String.raw`(?:-[${VALUE_OPTS}]\s+[^\s;&|]+|-(?![${VALUE_OPTS}](?:\s|$))\S*)`
  const wrap = String.raw`((?:(?:\w+=${ARG}|if|then|do|else|elif|while|until|(?:time|nohup|exec|xargs|nice|command|env|sudo)(?:\s+${option})*|!|\{)\s+)*)`
  const git = String.raw`(?:"[^"]*[\/\\]git(?:\.exe)?"|'[^']*[\/\\]git(?:\.exe)?'|(?:[^\s"';&|]*[\/\\])?git(?:\.exe)?)`
  const long = GIT_VALUE_LONG_OPTS
  const opts = String.raw`(?:\s+(?:-[cC]\s*${ARG}|--(?:${long})(?:=|\s+)${ARG}|--(?!(?:${long})\b)[\w-]+(?:=\S+)?|-[pP]))*`
  // Group 1: the wrappers before git. Group 2: the sub-command's own arguments,
  // up to the next ; & | or newline (a redirection such as 2>&1 or &> does not end them).
  return new RegExp(`${start}${wrap}${git}${opts}\\s+(?:${subs})\\b((?:[^;&|\\n]|[<>]&|&>)*)`, flags)
}
function gitRuns(cmd, subs) {
  return gitRunPattern(subs, '').test(cmd)
}

// Whether a git add / git stage in the command names a .env file: in its own
// arguments, or, when xargs runs it, anywhere before it (the file list comes
// in on stdin). A .env elsewhere in the command (node --env-file=.env, cat .env,
// a second command) is not staged by the add, unless the add's arguments are
// expanded by the shell ($f, `...`, a glob), where any .env could be what they name.
const STAGED_ENV = new RegExp(String.raw`\.env\b(?!\.(${TEMPLATES}))`)
function addsEnvFile(cmd) {
  for (const m of cmd.matchAll(gitRunPattern('add|stage', 'g'))) {
    if (STAGED_ENV.test(m[2])) return true
    if (/\bxargs\b/.test(m[1]) && STAGED_ENV.test(cmd.slice(0, m.index))) return true
    if (/[$\x60*?[]/.test(m[2]) && STAGED_ENV.test(cmd)) return true
  }
  return false
}

// What a command may hold beside its commit for a folder without a repository
// to surely stay one: programs that write no repository and run no code. git
// only with subcommands that make none. Everything else (unzip, cp, npm, a
// script, a GIT_ variable, any mention of a .git) may bring one in.
const TEXT_ONLY = /^(grep|egrep|fgrep|rg|sed|jq|echo|printf|cat|export|for)$/
// Nor one that changes the index or the .gitignore after both were read.
const GIT_INERT = /^(add|stage|commit|status|diff|log|show|branch|push|fetch|tag|rev-parse|ls-files)$/
const NEW_BRANCH = /^git (?:checkout -b|switch -c) [\w./-]+$/
const FINDS_REPO = /(^|[^\w.-])\.git(?![\w.-])|\bGIT_(?!(?:AUTHOR|COMMITTER)_)[A-Z]|--(?:git-dir|work-tree|separate-git-dir|exec-path|config-env|template)\b|\bgit\b[^\n;&|]*\b(?:init|clone|worktree|submodule)\b/
// A .env or .gitignore named anywhere, also as .e"nv" or .en\v: the command may
// write one that was not there when the folder was read. So may a file it writes
// whose name opens with a dot, a variable or a brace, or stands in $'...'.
const namesEnv = cmd => {
  const plain = cmd.replace(/["'\\]/g, '')
  return /\$'/.test(cmd) || /\.(?:env|gitignore)(?![A-Za-z0-9])/.test(plain) ||
    [...plain.matchAll(/(?:>[|&]?|\btee(?:[ \t]+-a)?)[ \t]*([^\s;&|<>()]+)/g)].some(m => /^[^\w]/.test(m[1].replace(/^.*\/(?=.)/, '')))
}
// Whether a git call sets nothing but names (-c core.worktree or
// core.excludesFile would show it other files) and forces no ignored file in.
const PLAIN_CONFIG = /^(?:user\.(?:name|email|signingkey)|commit\.gpgsign|core\.(?:autocrlf|pager|quotepath)|advice\.\w+)=/i
const isPlainGit = words => {
  const adds = /^(add|stage)$/.test(gitSub(words) ?? '')
  return words.every((w, i) => {
    const t = literal(w)
    if (t === '-c') return PLAIN_CONFIG.test(words[i + 1]?.parts[0]?.lit ?? '')
    if (/^-c./.test(t ?? '')) return false
    return !adds || (t !== null && !/^(?:--f|-[A-Za-z]*f)/.test(t))
  })
}
function gitSub(words) {
  let k = words.findIndex(w => /(^|[\\/])git(\.exe)?$/i.test(literal(w) ?? '')) + 1
  for (; k < words.length; k++) {
    const t = literal(words[k])
    if (t === '-C' || t === '-c') k++
    else if (!t?.startsWith('-')) return t
  }
  return null
}
function makesNoRepo(cmd) {
  return !FINDS_REPO.test(cmd) && !namesEnv(cmd) && !/\b(?:HOME|PATH|XDG_CONFIG_HOME)=/.test(cmd) && shellCommands(cmd).every(c => {
    const name = commandName(c)
    if (name === null) return c.every(isAssignment)
    if (name === 'git') return isPlainGit(c) && (GIT_INERT.test(gitSub(c) ?? '') || NEW_BRANCH.test(c.map(literal).join(' ')))
    return TEXT_ONLY.test(name) || INERT.test(name)
  })
}

// Whether a command makes a new folder, enters it, makes a repository right there
// and only then commits, with nothing beside it but files whose names it spells
// out, none of them a .env. A folder that is not there before such a command can
// hold nothing else as it commits. The order counts: before the git init, or
// after another cd, git would commit in a repository around the folder.
const PLAIN_INIT = /^(-q|--quiet|-b [\w./-]+|--initial-branch=[\w./-]+)( |$)/
function startsProject(cmd) {
  if (/\bGIT_[A-Z]|--(?:git-dir|work-tree|separate-git-dir|exec-path|config-env|template)\b/.test(cmd)) return false
  if (namesEnv(cmd)) return false
  let made = []
  let step = 'mkdir'
  for (const c of shellCommands(cmd)) {
    const texts = c.map(literal)
    if (c.inner || texts.some((t, i) => t === null || isEnvFile(t) || (/[*?[{]/.test(c[i].raw) && !/["']/.test(c[i].raw)))) return false
    const name = commandName(c)
    if (name === 'echo' || name === 'printf' || name === 'cat') continue
    if (texts[0] !== name || (step !== 'commit' && c.op !== '&&')) return false
    if (name === 'mkdir' && step === 'mkdir') made = [...made, ...texts.slice(1)]
    else if (name === 'cd' && step === 'mkdir' && c.length === 2 && made.includes(texts[1])) step = 'init'
    else if (name === 'git' && step === 'init' && texts[1] === 'init') {
      let rest = texts.slice(2).join(' ')
      while (PLAIN_INIT.test(rest)) rest = rest.replace(PLAIN_INIT, '')
      if (rest) return false
      step = 'commit'
    } else if (name !== 'git' || step !== 'commit' || !isPlainGit(c) || texts.includes('-C') || !/^(add|commit)$/.test(gitSub(c) ?? '')) return false
  }
  return step === 'commit'
}
const isMissing = r => r.exitCode === 128 && /^fatal: cannot change to .*: No such file or directory/m.test(String(r.stderr || ''))

// ---- A .env the command makes itself (0.3.1). The repository is read before
// the command runs, so such a file is in no listing yet. Read from the parsed
// words: what the command writes, and what it stages after that.

const SHELL = /^(?:sh|bash|zsh|dash|ksh)$/
// Their arguments name files elsewhere, or are text
const NOT_A_WRITER = /^(?:ssh|docker|podman|gh|git)$/
const OUTPUT_OPTION = /^(?:curl|wget|sort|openssl|gpg2?|sops|age|op)$/
const WRITER = /^(?:tee|touch|truncate|cp|mv|ln|install|dd)$/
const baseName = text => text.split(/[\\/]/).pop()
const dirName = path => path.replace(/[\\/][^\\/]*$/, '') || '/'
const argsOf = words => words.filter(w => !w.redir && !w.fd)
const withLit = (word, lit) => ({ ...word, parts: [{ ...word.parts[0], lit }, ...word.parts.slice(1)] })

// The command's simple commands, with the code it hands to a shell (sh -c '..',
// eval '..', sh <<EOF) read as commands too. Other quoted text and heredocs stay text.
function codeCommands(src, depth = 0) {
  const out = []
  for (const c of shellCommands(src, null, true)) {
    out.push(c)
    if (depth > 3) continue
    const args = argsOf(c)
    const name = commandName(args)
    const text = w => w.parts.map(p => p.lit ?? p.raw ?? p.sub).join('')
    const code = []
    if (name === 'eval') code.push(args.slice(args.findIndex(w => literal(w) === 'eval') + 1).map(text).join(' '))
    else if (name === null || !DATA_PROGRAM.test(name) && !NOT_A_WRITER.test(name)) {
      const sh = args.findIndex(w => SHELL.test(baseName(literal(w) ?? '')))
      const flag = sh < 0 ? -1 : args.findIndex((w, n) => n > sh && /^-\w*c$/.test(literal(w) ?? ''))
      if (flag > 0 && args[flag + 1]) code.push(text(args[flag + 1]))
      else if (sh >= 0 && c.body !== undefined) code.push(c.body)
    }
    for (const text of code) out.push(...unsure(codeCommands(text, depth + 1)))
  }
  return out
}

// a{b,c} as ab and ac, for braces that are not quoted; [word] when there are none
function braces(word) {
  if (!word.parts.some(p => p.lit?.includes('{') && !p.q)) return [word]
  const chars = word.parts.flatMap(p => (p.lit === undefined ? [p] : [...p.lit].map(lit => ({ lit, q: p.q }))))
  const spell = list => {
    for (let from = 0; from < list.length; from++) {
      if (list[from].q || list[from].lit !== '{') continue
      let depth = 0
      const cuts = [from]
      for (let n = from; n < list.length; n++) {
        const ch = list[n].q ? '' : list[n].lit
        if (ch === '{') depth++
        if (ch === ',' && depth === 1) cuts.push(n)
        if (ch === '}' && --depth === 0) {
          if (cuts.length === 1) break
          cuts.push(n)
          return cuts.slice(1).flatMap((to, k) => spell([...list.slice(0, from), ...list.slice(cuts[k] + 1, to), ...list.slice(n + 1)])).slice(0, MAX_DIRS)
        }
      }
    }
    return [list]
  }
  return spell(chars).map(list => {
    const parts = []
    for (const p of list) {
      const last = parts.at(-1)
      if (p.lit !== undefined && last?.lit !== undefined && last.q === p.q) last.lit += p.lit
      else parts.push({ ...p })
    }
    return { ...word, parts: parts.length ? parts : [{ lit: '', q: true }] }
  })
}

// Every path a word may name. `text` null: it can't be known, `raw` is how it
// is written; then also each text it holds if the command's own assignments
// ran, marked `maybe`. A backslash outside quotes is an escape here: .en\v is .env.
// `isHere`: the word is read in the folder its command runs in, so $PWD/x is ./x.
const PWD_CALL = /^(?:\$\(\s*pwd\s*\)|`\s*pwd\s*`)$/
async function spellings($, word, vars, at, isHere = false) {
  const out = []
  for (let w of braces(word)) {
    // "$PWD/x" opens with the empty text before the $
    const [first, ...rest] = w.parts.filter((p, n) => n > 0 || p.lit !== '')
    if (isHere && (first?.name === 'PWD' ? !vars.has('PWD') : PWD_CALL.test(first?.sub ?? ''))) w = { ...w, parts: [{ lit: '.', q: true }, ...rest] }
    const plain = { ...w, parts: w.parts.map(p => (p.lit !== undefined && !p.q ? { ...p, lit: p.lit.replace(/\\(.)/g, '$1') } : p)) }
    const texts = await expand($, plain, vars, at)
    if (texts) out.push(...texts.map(text => ({ text })))
    else {
      const ran = new Map([...vars].map(([name, v]) => [name, { words: v.words.filter(Boolean), sureAt: v.words.some(Boolean) ? -1 : Infinity }]))
      const maybe = (await expand($, plain, ran, at)) ?? []
      out.push({ text: null, raw: unquoted(w.raw) }, ...maybe.map(text => ({ text, maybe: true })))
      // F=$(..)/.env, then > $F: the name shows where F is set
      for (const v of (isHere && vars.get(w.parts.at(-1)?.name)?.words) || []) {
        if (v && !(await expand($, v, ran, at))) out.push({ text: null, raw: v.parts.map(p => p.lit ?? p.raw ?? p.sub).join('') })
      }
    }
  }
  return out
}

// The .env a path's last part is, or may be: .env* and .e* are taken as .env.
// null for any other file.
function envName(text) {
  const base = baseName(text)
  return isEnvFile(base) ? base : /^\.(?:e(?:nv?)?)?[*?[]|^\.env\S*[*?[]/.test(base) ? '.env' : null
}
// The same for a path that can't be known as a whole: $DIR/.env, ${OUT:-.env}
function rawEnvName(raw) {
  const m = raw.match(/(?:^|[\\/\s:=-])(\.env[\w.-]*)\}?$/)
  return m && isEnvFile(m[1]) ? m[1] : null
}

// The files a simple command writes, as far as its words show them:
// { word, append, how }, with `from` (a source whose name is kept) when word is
// a folder: `folder` 'yes', or 'ask' when only the disk can tell.
function writesOf(c) {
  const out = c.filter(w => w.redir).map(word => ({ word, append: word.redir === '>>', how: 'redirect' }))
  const args = argsOf(c)
  const name = commandName(args)
  if (name === 'sed' || name === 'gsed' || name === 'perl') {
    const rest = args.slice(args.findIndex(w => baseName(literal(w) ?? '') === name) + 1)
    if (rest.some(w => (name === 'perl' ? /^-[A-Za-z0]*i/ : /^(?:-[nErsuz]*i|--in-place)/).test(literal(w) ?? ''))) {
      const files = rest.filter(w => !literal(w)?.startsWith('-'))
      out.push(...files.map(word => ({ word, append: false })))
      // -i.bak (on a Mac also -i .bak) leaves the old text beside it, as .env.bak
      const at = rest.findIndex(w => /^(?:-\w*i|--in-place)/.test(literal(w) ?? ''))
      const kept = literal(rest[at]).match(/^(?:-\w*?i|--in-place=?)(.*)$/)[1] || literal(rest[at + 1] ?? { parts: [] })
      if (/^\.[\w.-]+$/.test(kept ?? '')) out.push(...files.map(w => ({ word: { ...w, parts: [...w.parts, { lit: kept, q: true }] }, append: false })))
    }
    // sed's own w command and s///w flag write a file, named to the end of the line
    if (name !== 'perl') {
      for (const w of rest) {
        for (const m of (literal(w) ?? '').matchAll(/w[ \t]+([^\n;}]+)/g)) {
          const lit = m[1].trim()
          if (isEnvFile(lit)) out.push({ word: { parts: [{ lit, q: true }], raw: lit }, append: false })
        }
      }
    }
    return out
  }
  if (name === null || DATA_PROGRAM.test(name) || NOT_A_WRITER.test(name)) return out
  if (OUTPUT_OPTION.test(name)) {
    // -o .env, -qO .env, --output .env, -out .env, or in one word
    for (const [n, w] of args.entries()) {
      const m = w.parts[0]?.lit?.match(/^(?:-[A-Za-z]*[oO]|--?out(?:put)?(?:-document)?)(=|$)/)
      const joined = literal(w)?.match(/^-[A-Za-z]{0,9}?[oO]((?:[^-].*\/)?\.env.*)$/)?.[1]
      if (joined) out.push({ word: withLit(w, joined), append: false })
      else if (m) out.push({ word: m[1] ? withLit(w, w.parts[0].lit.slice(m[0].length)) : args[n + 1] ?? w, append: false })
    }
    return out
  }
  // tee, cp ... as the program, or behind one that runs it (timeout 5 cp, xargs cp)
  const at = args.findIndex(w => WRITER.test(baseName(literal(w) ?? '')))
  if (at < 0) return out
  const writer = baseName(literal(args[at]))
  const files = []
  let append = false
  let into = null
  let noFolder = false
  const valued = { touch: /^-[acfhm]*[rtdA]$|^--(?:reference|date)$/, truncate: /^-[co]*[sr]$|^--(?:size|reference)$/, install: /^-[bCcDdpSsTv]*[mogBf]$|^--(?:mode|owner|group|suffix)$/ }[writer]
  for (let n = at + 1; n < args.length; n++) {
    const t = literal(args[n])
    if (writer === 'dd') {
      const lit = args[n].parts[0]?.lit
      if (lit?.startsWith('of=')) files.push(withLit(args[n], lit.slice(3)))
    } else if (t === '--') {
      files.push(...args.slice(n + 1))
      break
    } else if (!t?.startsWith('-') || t === '-') files.push(args[n])
    else if (valued?.test(t)) n++
    else if (writer === 'tee') append ||= /^(?:-[ip]*a|--append)/.test(t)
    else if (/^(?:cp|mv|ln|install)$/.test(writer)) {
      if (/^-[A-Za-z]*t$|^--target-directory$/.test(t)) into = args[++n] ?? null
      else if (t.startsWith('--target-directory=')) into = withLit(args[n], t.slice(19))
      else if (/^-[A-Za-z]*T|^--no-target-directory$/.test(t)) noFolder = true
    }
  }
  if (!/^(?:cp|mv|ln|install)$/.test(writer)) return [...out, ...files.map(word => ({ word, append }))]
  // braces first: cp .env{.example,} is cp .env.example .env
  const all = files.flatMap(braces)
  const here = { parts: [{ lit: '.', q: true }], raw: '.' }
  const target = into ?? (writer === 'ln' && all.length === 1 ? here : all.at(-1))
  if (!target) return out
  const sources = into || target === here ? all : all.slice(0, -1)
  if (!into && target !== here) out.push({ word: target, append: false })
  if (!noFolder) {
    const isFolder = into || target === here || sources.length > 1 || /(?:^|[\\/])\.{0,2}$/.test(target.parts.at(-1)?.lit ?? 'x')
    for (const from of sources) out.push({ word: target, from, folder: isFolder ? 'yes' : 'ask', append: false })
  }
  return out
}

// The text a simple command writes to its redirection, when the words show it
// for sure; null when not. A backslash in echo means something else in zsh.
function printed(c) {
  const args = argsOf(c)
  const texts = args.map(literal)
  if (texts.includes(null) || args.some(w => /[*?[{~]/.test(w.parts.map(p => (p.q ? '' : p.lit)).join('')))) return null
  const [name, ...rest] = texts
  if (name === 'cat') return rest.length === 0 && c.body !== undefined && (c.bodyQuoted || !/[$`\\]/.test(c.body)) ? c.body : null
  if (name === 'echo') return rest.some(t => t.includes('\\') || /^-/.test(t)) ? null : rest.join(' ') + '\n'
  if (name !== 'printf' || !rest.length) return null
  const [format, ...values] = rest
  if (format === '%s\\n' && values.length) return values.map(v => v + '\n').join('')
  return values.length || /%|\\[^n]|\\$/.test(format) ? null : format.replace(/\\n/g, '\n')
}

// Whether a .gitignore's text surely ignores the file `name`, right beside it or
// (`isBelow`) in a folder under it: the last line that matches decides. A line
// not understood never helps.
function ignores(text, name, isBelow) {
  for (const line of text.split('\n').map(l => l.replace(/[ \r]+$/, '')).reverse()) {
    if (!line || line.startsWith('#')) continue
    const isNegated = line.startsWith('!')
    const pattern = line.slice(isNegated ? 1 : 0).replace(isBelow ? /^\*\*\// : /^(?:\*\*)?\//, '')
    if (/[\\[]/.test(pattern) || isLongGlob(pattern) || (isBelow && /\/./.test(pattern))) {
      if (isNegated) return false
    } else if (!pattern.includes('/') && globPattern(pattern, '[^/]*').test(name)) return !isNegated
  }
  return false
}
// Many * in one pattern could make the regex below take very long
const isLongGlob = glob => glob.split(/\*+/).length > 6
function globPattern(glob, star, tail = '') {
  const body = glob.split(/(\*+|\?|\[[^\]]*\])/).map((t, n) => (n % 2 ? (t[0] === '*' ? star : '.') : t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')
  return new RegExp(`^${body}${tail}$`, 'i')
}

// What a git call stages: { tracked } only files git knows already, { paths }
// the words it names (null: the whole tree), { forced } ignored files too,
// { strange } settings that make git look elsewhere. null when it stages nothing.
function stageOf(c) {
  const args = argsOf(c)
  const program = commandName(args)
  const git = args.findIndex(w => /(^|[\\/])git(\.exe)?$/i.test(literal(w) ?? ''))
  if (git < 0 || (program !== 'git' && program !== null && (DATA_PROGRAM.test(program) || NOT_A_WRITER.test(program)))) return null
  let strange = args.slice(0, git).some(w => /^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|CONFIG\w*)$/.test(assignmentOf(w)?.[1] ?? ''))
  let forced = false
  let k = git + 1
  for (; k < args.length; k++) {
    const t = literal(args[k])
    if (t === '-c') forced ||= !PLAIN_CONFIG.test(args[++k]?.parts[0]?.lit ?? '')
    else if (t === '-C') k++
    else if (/^-c./.test(t ?? '')) forced = true
    else if (/^--(?:git-dir|work-tree|namespace|config-env)\b/.test(t ?? '')) {
      strange = true
      if (GIT_VALUE_LONG_OPT.test(t)) k++
    } else if (GIT_VALUE_LONG_OPT.test(t ?? '')) k++
    else if (!(t ?? args[k].parts[0]?.lit ?? '').startsWith('-')) break
  }
  const sub = literal(args[k] ?? { parts: [] })
  const isAdd = sub === 'add' || sub === 'stage'
  if (!isAdd && sub !== 'commit') return null
  let whole = false
  let tracked = !isAdd
  const paths = []
  for (k++; k < args.length; k++) {
    const t = literal(args[k])
    if (t === '--') {
      paths.push(...args.slice(k + 1))
      break
    }
    if (t === null || !t.startsWith('-') || t === '-') paths.push(args[k])
    else if (t === '--dry-run') return null
    else if (t.startsWith('--pathspec-from-file')) whole = true
    else if (isAdd) {
      if (/^--(?:al|no-ignore-r)|^-[A-Za-z]*A/.test(t)) whole = true
      else if (/^--(?:up|ren|pat|int|ed)|^-[A-Za-z]*[upie]/.test(t)) whole = tracked = true
      if (/^--f|^-[A-Za-z]*f/.test(t)) forced = true
      if (/^-[A-Za-z]*n/.test(t)) return null
    } else if (/^--(?:all|interactive|patch)$/.test(t)) whole = true
    else if (/^--(?:message|file|reuse-message|reedit-message|template|author|date|cleanup|fixup|squash|trailer)$/.test(t)) k++
    else if (/^-[A-Za-z]/.test(t)) {
      // -am "text": the letters up to the first one that takes the rest as its value
      const m = t.match(/^-([^mFCctSu]*)([mFCctSu]?)(.*)$/)
      if (/[ap]/.test(m[1])) whole = true
      if (/[mFCct]/.test(m[2]) && !m[3]) k++
    }
  }
  // xargs git add: the names come in on stdin
  if (args.slice(0, git).some(w => baseName(literal(w) ?? '') === 'xargs')) return { tracked, paths: null, forced, strange }
  if (!whole && !paths.length) return null
  return { tracked, paths: paths.length ? paths : null, forced, strange }
}

// Whether command `i` has surely run, and worked, if command `j` runs: it runs
// for sure (`isSure` is the grep before a || below), or only && lies between them
function surelyBefore(cmds, i, j, isSure = false) {
  const c = cmds[i]
  if (i >= j || !c.top || c.inner || c.sub) return false
  if (c.sure || isSure) return true
  if (c.prev === '||') return false
  for (let k = i; k < j; k++) {
    if (cmds[k].sub && !cmds[k].inner) continue // $( ) in a word
    if (cmds[k].inner || !cmds[k].atLevel || cmds[k].op !== '&&') return false
  }
  return true
}

const TEMP_CALL = /^(?:\$\(|`)\s*mktemp\s+-d\s*[)`]$/
const IN_NO_REPO = /is outside repository|^fatal: Invalid path|beyond a symbolic link|is in submodule/m

// Why a command that writes a .env and stages broadly after it must be stopped:
// { why, isSure }, not sure when git could not be asked; null when it need not be
async function madeEnvReason($, cmd) {
  const cmds = codeCommands(cmd)
  const stages = cmds.flatMap((c, at) => {
    const stage = stageOf(c)
    return stage ? [{ ...stage, at }] : []
  })
  if (!stages.length) return null
  const vars = assignments(cmds, true)
  let cwd = ''
  try { cwd = await $.session.cwd() } catch {}
  // T=$(mktemp -d) is a new folder outside every repository, F=$PWD/x lies in the
  // session's folder as long as nothing moves
  const isTemp = /\bTMPDIR\b/.test(cmd) ? () => false : p => TEMP_CALL.test(p.sub ?? '')
  const isStill = cwd && !vars.has('PWD') && !/\b(?:cd|pushd|popd)\b/.test(cmd)
  const known = p => (isTemp(p) ? { lit: '/tmp/mktemp', q: true } : isStill && (p.name === 'PWD' || PWD_CALL.test(p.sub ?? '')) ? { lit: cwd, q: true } : p)
  for (const v of vars.values()) v.words = v.words.map(w => w && { ...w, parts: w.parts.map(known) })
  const windows = await isWindows($)

  // Which loop a command stands in: there, what is written later is staged in
  // the next round. A function may be called anywhere, so then no order holds.
  let open = 0
  let loop = 0
  const loops = cmds.map(c => {
    for (const w of c) {
      const t = literal(w) ?? ''
      if (/^(?:for|while|until|select)$/.test(t)) {
        if (!open++) loop++
        break
      }
      if (t === 'done') {
        open = Math.max(0, open - 1)
        break
      }
      if (!/^(?:then|do|else|elif|if|!|time|\{)$/.test(t)) break
    }
    return open ? loop : 0
  })
  const anyOrder = cmds.some(c => literal(c[0]) === 'function' || (c.op === '(' && c.filter(w => !LEADS.test(literal(w) ?? '')).length === 1 && !c.some(isAssignment)))
  const isBefore = (i, j) => i <= j || anyOrder || (loops[i] > 0 && loops[i] === loops[j])

  const envs = []
  const ignoreFiles = [] // each change to a .gitignore: { at, text of its path, content }
  for (const [at, c] of cmds.entries()) {
    for (const w of writesOf(c)) {
      const targets = await spellings($, w.word, vars, at, true)
      if (w.from) {
        const sources = (await spellings($, w.from, vars, at)).flatMap(s => (s.text === null ? rawEnvName(s.raw) : envName(s.text)) ?? [])
        for (const name of sources) {
          for (const t of targets) envs.push({ at, name, path: t.text === null ? null : join(t.text, name), folder: w.folder === 'ask' && t.text !== null ? t.text : null })
        }
        continue
      }
      for (const t of targets) {
        const name = t.text === null ? rawEnvName(t.raw) : envName(t.text)
        if (name) envs.push({ at, name, path: t.text === null ? null : t.text.replace(/[^\\/]*$/, '') + name, folder: null })
        else if (baseName(t.text ?? t.raw) === '.gitignore' && commandName(argsOf(c)) !== 'touch') ignoreFiles.push({ at, path: t.text, append: w.append, content: w.how === 'redirect' && !t.maybe ? printed(c) : null })
      }
    }
    // rm, mv or git checkout of a .gitignore: its text is not known after that
    const args = argsOf(c)
    const name = commandName(args)
    if (name === 'rm' || name === 'mv' || (name === 'git' && !/^(?:add|stage|commit|status|diff|log|show|ls-files|check-ignore)$/.test(gitSub(args) ?? ''))) {
      for (const w of args) for (const t of await spellings($, w, vars, at)) if (baseName(t.text ?? t.raw) === '.gitignore') ignoreFiles.push({ at, path: t.text, append: false, content: null })
    }
  }
  if (!envs.length) return null

  const native = path => (windows ? fromMsys(path) : path)
  // A path as the disk has it; null when it can't be known
  const full = (dir, text) => {
    const path = text === null ? null : join(dir, text)
    if (typeof path !== 'string') return null
    return isAbsolute(path) ? lexical(native(path)) : cwd ? lexical(join(native(cwd), path)) : null
  }
  const asked = new Map()
  // check-ignore reads a path as it is and refuses to run with literal pathspecs;
  // ls-files would take the [id] of a folder name as a glob without them
  const git = (dir, args) => {
    const id = JSON.stringify([dir, args])
    if (!asked.has(id)) asked.set(id, $.process.run(['git', ...(dir ? ['-C', native(dir)] : []), ...args], { env: { ...ENGLISH, GIT_LITERAL_PATHSPECS: args[0] === 'ls-files' ? '1' : '0' } }))
    return asked.get(id)
  }

  // Whether the stage's words take the file in
  const covers = async (stage, dir, file) => {
    if (!stage.paths) return true
    const top = path => path.split('/')[1]
    for (const w of stage.paths) {
      for (const { text } of await spellings($, w, vars, stage.at)) {
        const path = text === null || text.startsWith(':') ? null : full(dir, text)
        // Two spellings of one place (/tmp and /private/tmp) can't be compared
        if (path === null || top(path) !== top(file)) return true
        if (isLongGlob(path)) return true
        if (/[*?[]/.test(path) ? globPattern(path, '.*', '(?:/.*)?').test(file) : (file + '/').toLowerCase().startsWith(path.replace(/\/$/, '').toLowerCase() + '/')) return true
      }
    }
    return false
  }

  // Whether the stage names only files that are there: no folder, no glob
  const namesFiles = async (stage, dir) => {
    for (const w of stage.paths ?? [null]) {
      for (const { text } of w ? await spellings($, w, vars, stage.at) : [{ text: null }]) {
        const path = text === null || /^:|[*?[]/.test(text) ? null : full(dir, text)
        try { if (path === null || isEnvFile(path) || (await $.fs.stat(path)).kind !== 'file') return false } catch { return false }
      }
    }
    return true
  }

  // The .gitignore the command writes that is nearest above the file, in the same
  // repository; null when one it does not write lies nearer and may say otherwise
  const nearestIgnore = async (trace, before, file, dir) => {
    const written = new Set(before.flatMap(f => trace.at[f.at].map(d => full(d, f.path))))
    for (let folder = dirName(file); ; folder = dirName(folder)) {
      const path = folder.replace(/\/$/, '') + '/.gitignore'
      if (written.has(path)) {
        const isBeside = folder === dirName(file)
        return isBeside || [0, 1].includes((await git(dir, ['check-ignore', '-q', '--', path])).exitCode) ? path : null
      }
      try { if (await $.fs.exists(path)) return null } catch { return null }
      if (folder === dirName(folder)) return null
    }
  }

  // What the command itself does to .gitignore files before the stage: `covers`
  // the .env for sure, `keeps` an ignore that git reports now
  const ignoring = async (trace, env, file, stage, dir) => {
    const before = ignoreFiles.filter(f => isBefore(f.at, stage.at))
    const own = await nearestIgnore(trace, before, file, dir)
    const same = (a, b) => trace.at[a].map(key).join('\n') === trace.at[b].map(key).join('\n')
    const texts = new Map()
    let keeps = true
    // git clean, stash and reset may take a new .gitignore away again
    let isSure = !anyOrder && !cmds.some((c, at) => isBefore(at, stage.at) && commandName(argsOf(c)) === 'git' && /^(?:clean|stash|reset)$/.test(gitSub(argsOf(c)) ?? ''))
    for (const f of before) {
      for (const dir of trace.at[f.at]) {
        const path = full(dir, f.path)
        if (path === null) {
          keeps = isSure = false
          continue
        }
        if (!texts.has(path)) {
          try { texts.set(path, (await $.fs.exists(path)) ? String(await $.fs.read(path)) : '') } catch { texts.set(path, null) }
        }
        const old = texts.get(path)
        const now = f.content === null || (f.append && old === null) ? null : f.append ? old + f.content : f.content
        if (!f.append || now === null || (old !== '' && !old.endsWith('\n') && !f.content.startsWith('\n')) || /^!/m.test(f.content)) keeps = false
        texts.set(path, now)
        if (path !== own) continue
        // grep -q .env .gitignore || echo .env >> .gitignore: the echo runs when
        // the file as it stands holds no .env
        const prev = f.at > 0 ? cmds[f.at - 1] : null
        const isFallback = cmds[f.at].prev === '||' && prev.sure && !prev.inner && old !== null && !old.includes('env') &&
          commandName(argsOf(prev)) === 'grep' && argsOf(prev).some(w => isEnvFile((literal(w) ?? '').replace(/[\\^$]/g, ''))) &&
          argsOf(prev).some(w => baseName(literal(w) ?? '') === '.gitignore')
        if (!surelyBefore(cmds, f.at, stage.at, isFallback) || !(trace.at[f.at].length === 1 || same(f.at, env.at))) isSure = false
      }
    }
    const text = texts.get(own)
    return { keeps, isBeside: own !== null && dirName(own) === dirName(file), covers: isSure && typeof text === 'string' && ignores(text, env.name, dirName(own) !== dirName(file)) }
  }

  const inits = cmds.flatMap((c, at) => (commandName(argsOf(c)) === 'git' && /^(?:init|clone)$/.test(gitSub(argsOf(c)) ?? '') ? [at] : []))
  const removes = []
  for (const [at, c] of cmds.entries()) {
    const args = argsOf(c)
    // rm -i may be told to keep it
    if (literal(args[0] ?? { parts: [] }) === 'rm' && !args.some(w => /^-\w*[iI]|^--int/.test(literal(w) ?? ''))) removes.push({ at, texts: (await Promise.all(args.slice(1).map(w => spellings($, w, vars, at)))).flat().filter(s => !s.maybe).map(s => s.text) })
  }

  // First as if every cd that surely runs works, then also where a failed one leaves the rest
  const places = new Set()
  for (const cdsWork of [true, false]) {
    const trace = { cmds, at: [], git: [] }
    await gitDirs($, cmd, cdsWork, trace)
    for (const env of envs) {
      for (const stage of stages.filter(s => isBefore(env.at, s.at))) {
        for (const from of trace.at[env.at]) {
          const file = full(from, env.path)
          if (env.folder !== null) {
            const folder = full(from, env.folder)
            let kind = 'other'
            try { kind = (await $.fs.stat(folder)).kind } catch {}
            if (kind !== 'dir') continue
          }
          if (file !== null && !anyOrder && removes.some(r => r.at > env.at && surelyBefore(cmds, r.at, stage.at) &&
            trace.at[r.at].every(d => r.texts.some(t => t !== null && full(d, t) === file)))) continue
          for (const dir of trace.git[stage.at] ?? trace.at[stage.at]) {
            const broad = stage.tracked ? 'alle geänderten Dateien' : 'breit Dateien'
            const start = `Angehalten: Dieser Befehl schreibt ${env.name} und nimmt danach ${broad} in Git auf.`
            const next = `Nächster Schritt: ${env.name} zuerst in .gitignore eintragen, dann git add in einem eigenen Aufruf, oder nur einzelne Dateien nennen.`
            const unsure = why => ({ isSure: false, why: `${start} Ob Git die Datei ignoriert, ist nicht prüfbar. ${next} this command writes ${env.name} and then stages broadly, and the guard could not check whether git ignores it (${why}).` })
            if (file === null && typeof dir === 'string' && (await namesFiles(stage, dir))) continue
            if (typeof dir !== 'string' || file === null) return unsure(typeof dir !== 'string' ? `couldn't resolve \`${dir.unresolved}\`` : "couldn't resolve where the file goes")
            if (cdsWork) places.add(dir)
            if (!(await covers(stage, dir, file))) continue
            if (stage.strange) return unsure('GIT_DIR, --git-dir or --work-tree points git elsewhere')
            const ignored = await git(dir, ['check-ignore', '-q', '--', file])
            const said = String(ignored.stderr || '')
            if (ignored.exitCode === 128 && IN_NO_REPO.test(said)) continue
            const isNoRepo = isNotARepo(ignored) || isMissing(ignored)
            if (isNoRepo && !places.has(dir)) continue
            const isRead = ignored.exitCode === 0 || ignored.exitCode === 1
            // An ignored file that git tracks already is staged all the same
            const list = isNoRepo ? null : await git(dir, ['ls-files', '-z', '--', file])
            const isTracked = list !== null && (list.exitCode !== 0 || list.stdout !== '')
            if (stage.tracked && isRead && !isTracked) continue
            const own = await ignoring(trace, env, file, stage, dir)
            // git init in a folder of this repository: the .gitignore around it no longer counts there
            if (isRead && !(own.covers && own.isBeside) && inits.some(at => isBefore(at, stage.at)) && String((await git(dir, ['rev-parse', '--show-cdup'])).stdout).trim() !== '') {
              return unsure('git init makes a new repository there')
            }
            if (!stage.forced && ignored.exitCode === 0 && (own.keeps || own.covers)) continue
            if (!stage.forced && !isTracked && own.covers) continue
            if (!isRead) return unsure(said.trim().split('\n')[0] || 'git failed')
            const about = ignoreFiles.length && !stage.forced ? ' Ob die .gitignore aus demselben Befehl die Datei abdeckt, ist nicht sicher.' : ''
            return { isSure: true, why: `${start}${about} ${next} this command writes ${env.name} and then stages it. Put it in .gitignore first and stage in a separate call.` }
          }
        }
      }
    }
  }
  return null
}

// Why a Bash command must be blocked: it stages or commits a .env file
export async function commitBlockReason($, cmd) {
  if (addsEnvFile(cmd)) {
    return 'Eine .env gehört nicht in Git. staging a .env file is blocked.'
  }
  // A .env this command makes itself, before it stages: no listing shows it yet
  const made = /git/i.test(cmd) ? await madeEnvReason($, cmd) : null
  if (made?.isSure) return made.why
  // Where git could not say, its own trouble with the commit is named first
  return (gitRuns(cmd, 'commit') && (await listedEnvReason($, cmd))) || made?.why || ''
}

// Why a commit must be stopped for what is in the repository now, or could not be read
async function listedEnvReason($, cmd) {
  // The index is read before the command runs. If the same command stages
  // (git add ... && git commit, or commit -a), count what it could stage too:
  // every changed or untracked file git does not ignore.
  const stages = gitRuns(cmd, 'add|stage') || /\bcommit\b[^;&|]*\s(-a|--all|-\w*a\w*)\b/.test(cmd)
  // #37: whether a git commit is still there with the data taken out: one the
  // shell runs, not one named in a grep pattern, a heredoc or a script's text
  const runsCommit = gitRuns(withoutData(cmd), 'commit')
  // In these two cases nothing was checked: say so, so a parsing problem
  // doesn't read like a found secret, or like a clean check
  const next = 'Commit nicht prüfbar, darum angehalten. Nächster Schritt: Commit in einem eigenen Aufruf mit git -C <Ordner>.'
  const unsure = 'This is not a detected .env: the guard could not check this commit.'
  const surely = new Set((await gitDirs($, cmd, true)).map(key))
  let isRepoSeen = false
  let skipped = ''
  dirs: for (const dir of await gitDirs($, cmd)) {
    if (typeof dir !== 'string') {
      return dir.kind === 'cd'
        ? `${next} couldn't resolve the directory \`${dir.unresolved}\` moves to before git runs (cd -, popd, a variable this command does not set itself, a substitution, or too many possible values). ${unsure}`
        : `${next} couldn't resolve the git -C directory \`${dir.unresolved}\` (a variable this command does not set itself, a substitution, or too many possible values). ${unsure}`
    }
    const git = (args, init) => $.process.run(['git', ...(dir ? ['-C', dir] : []), ...args], init)
    // From a subfolder (cd sub, git -C repo/sub) both must still see the whole
    // tree: git commit takes the whole index, and git add -A, -u, :/ and
    // commit -a stage the whole tree, while ls-files lists only the folder it
    // runs in. So: diff.relative off, which would hide the rest of the index,
    // and ls-files on :/, the top of the tree, with pathspec magic on so :/ is
    // not read as a file name. A git add . from a subfolder is checked against
    // the whole tree too: more than it stages, never less.
    // -z: names come NUL-separated and as they are. Without it git quotes a
    // name with non-ASCII, a quote, a backslash or a newline in it
    // ("caf\303\251/.env"), and the quoted name doesn't end in .env.
    const checks = [git(['-c', 'diff.relative=false', 'diff', '--cached', '--name-only', '-z'], { env: ENGLISH })]
    if (stages) checks.push(git(['ls-files', '-z', '--full-name', '--modified', '--others', '--exclude-standard', '--', ':/'], { env: { ...ENGLISH, GIT_LITERAL_PATHSPECS: '0' } }))
    for (const r of await Promise.all(checks)) {
      if (r.exitCode !== 0) {
        // #37: the command commits nothing, it only names a commit in data,
        // and this directory is in no repository: nothing here can be
        // committed. Any real git commit keeps the block, whatever ran before
        // it (git init, a clone, an unzip ...). Asked on its own: outside a
        // repository git diff --cached becomes diff --no-index and fails on
        // its options instead (exit 129).
        const probe = await git(['rev-parse', '--git-dir'], { env: ENGLISH })
        if (!runsCommit && isNotARepo(probe)) continue dirs
        // A folder this command makes itself, and fills with nothing but plain files
        if (isMissing(probe) && surely.has(key(dir)) && startsProject(cmd)) continue dirs
        const said = String(r.stderr || '').trim().split('\n')[0]
        const why = `${next} couldn't read git state in ${await where($, dir)}${said ? ` (git: ${said})` : ''}. ${unsure}`
        // Only where a failed cd would leave git: no repository, and nothing in
        // the command that could make one (or make the missing folder, maybe
        // inside a repository). It is let go once the folder the cd names has
        // been checked.
        if (!surely.has(key(dir)) && (isNotARepo(probe) || (isMissing(probe) && !/\b(?:mkdir|mv)\b/.test(cmd))) && makesNoRepo(cmd)) {
          skipped ||= why
          continue dirs
        }
        return why
      }
      const env = r.stdout.split('\0').find(isEnvFile)
      if (env) {
        return stages
          ? `Commit angehalten: Er könnte ${env} mitnehmen. this command could stage and commit ${env}. Add it to .gitignore, or stage named files in a separate step.`
          : 'Commit angehalten: Er enthielte eine .env. this commit would include a .env file. Unstage it with git rm --cached.'
      }
    }
    isRepoSeen = true
  }
  return isRepoSeen ? '' : skipped
}

// git's own messages, untranslated, so "not a repository" can be told apart.
// LC_ALL=C turns gettext off; LANGUAGE would win over a non-C LC_ALL. A message
// translated anyway is just another failure, and blocks.
const ENGLISH = { LC_ALL: 'C', LANGUAGE: 'C' }

// Whether git failed only because the directory is in no repository. Not a
// missing directory ("cannot change to": the same command may make it), not
// "dubious ownership" (a repository git would not read), not anything else.
export function isNotARepo(r) {
  return r.exitCode === 128 && /^fatal: not a git repository\b/m.test(String(r.stderr || ''))
}

// The directory git ran in, for a message: the session's own is named, since
// a plain git (and a relative -C or cd) runs from there
async function where($, dir) {
  let cwd = ''
  try { cwd = await $.session.cwd() } catch {}
  if (!dir) return cwd ? `${cwd} (the session directory)` : 'the session directory'
  return isAbsolute(dir) || !cwd ? dir : `${dir} (under ${cwd})`
}
