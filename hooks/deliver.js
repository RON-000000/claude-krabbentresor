// Hands a secret straight to a program that reads it from its standard input
// (gh secret set, vercel env add, a script's hidden prompt). The person sees the
// command in the box, and their Enter is the go-ahead for exactly that command.

const MAX_SHOWN = 400
export const RUN_MS = 120_000
const baseName = s => s.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase()

// Programs that take code as an argument: nobody can judge that at a glance
const INTERPRETERS = /^(?:(?:ba|z|da|k|fi|c|tc)?sh|pwsh|powershell|cmd|python[\d.]*|node|deno|bun|perl|ruby|php|osascript|awk|gawk)$/
const INLINE = /^(?:-[a-z]*[cer][a-z]*|\/c|--eval|--print|-p|-command|-encodedcommand)$/i
// git has the commit guard, and these want the password of the computer's account
// xargs would turn the secret into an argument
const REFUSED = /^(?:git|sudo|su|doas|passwd|dscl|login|xargs|parallel)$/
// These send what they read to any address: that way leads over .env and Bash, with its own check
const SENDERS = /^(?:curl|wget|nc|ncat|netcat|socat|telnet|ftp|sftp|scp|rsync|ssh|https?|xh|openssl)$/
const WRAPPERS = /^(?:env|nohup|time|nice|caffeinate|command|exec|npx|bunx|stdbuf)$/
// Signs that are not seen, or that turn the reading direction, would make the box show another command
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}]/u

/** The command as the person reads it, with quotes where an argument holds more than plain signs. */
export const shownCommand = argv => argv.map(a => (/^[\w@%+=:,./~-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')

/** Checks what Claude asked for. Gives `{ argv, input, folder }`, or `{ no }` with the reason for Claude. */
export function readDelivery(e, home) {
  const raw = e.command
  if (!Array.isArray(raw) || raw.length === 0 || !raw.every(a => typeof a === 'string') || raw[0].trim() === '') {
    return { no: '`command` must be a list of words, e.g. ["gh", "secret", "set", "STRIPE_KEY"]. No shell reads it.' }
  }
  // No shell stands between, so nobody else would open a leading ~/
  const open = s => (home && s.startsWith('~/') ? home + s.slice(1) : s)
  const argv = raw.map(open)
  // Claude at times writes the line break as a backslash and an n
  const input = e.input === undefined ? '{value}\n' : String(e.input).replaceAll('\\n', '\n')
  const folder = e.folder === undefined || e.folder === '' ? '' : open(String(e.folder))
  if ([...argv, folder].some(a => UNSEEN.test(a)) || UNSEEN.test(input.replace(/\n/g, ''))) return { no: 'The command holds control or invisible characters.' }
  if ([...argv, input].some(a => a.includes('[REDACTED-'))) return { no: 'The command must not hold a placeholder. The value goes in through standard input only.' }
  if (!input.includes('{value}')) return { no: '`input` must contain {value}, where the secret goes.' }
  if (folder && !/^(?:\/|[A-Za-z]:[\\/])/.test(folder)) return { no: '`folder` must be an absolute path.' }
  if (shownCommand(argv).length > MAX_SHOWN || input.length > 200 || folder.length > 300) return { no: 'The command is too long for the user to check. Put it into a script and name the script.' }
  const names = argv.map(baseName)
  // The program itself, behind `env A=b` and the like
  let first = 0
  while (first < argv.length - 1 && (WRAPPERS.test(names[first]) || (first > 0 && /^-|^\w+=/.test(argv[first])))) first++
  if (REFUSED.test(names[first]) || SENDERS.test(names[first])) return { no: `krabbentresor does not hand a secret to ${names[first]}. Ask without \`command\`, so that it is saved to .env, and use it from there.` }
  if (/^(?:npx|npm|bunx)$/.test(names[0]) && argv.some(a => /^(?:-c|--call(?:=.*)?)$/.test(a))) return { no: 'Code inside the command cannot be checked by the user. Put it into a script file and name that file.' }
  const at = names.findIndex(n => INTERPRETERS.test(n))
  if (at >= 0 && argv.slice(at + 1).some((a, i, rest) => INLINE.test(a) && rest.slice(0, i).every(b => b.startsWith('-')))) {
    return { no: 'Code inside the command cannot be checked by the user. Put it into a script file and name that file.' }
  }
  return { argv, input, folder }
}

/** What the program reads. A value that would break out of a template of its own is refused. */
export function inputFor(input, value) {
  if (input.split('{value}').join('').trim() !== '' && /["'\\\r\n]/.test(value)) throw new Error('the value holds quotes, a backslash or a line break, which does not fit this input')
  return input.split('{value}').join(value)
}

// A hidden prompt (getpass, read -s) asks the terminal itself and passes standard
// input by. In a session of its own the program has no terminal and reads what we give it.
const DETACH = 'use POSIX (); my $p = fork(); exit 126 unless defined $p; if (!$p) { POSIX::setsid(); exec { $ARGV[0] } @ARGV; print STDERR "$ARGV[0]: $!\\n"; POSIX::_exit(127) } waitpid($p, 0); exit($? & 127 ? 128 + ($? & 127) : $? >> 8)'
export const detached = argv => ['perl', '-e', DETACH, '--', ...argv]

/** A page the person gets the key from: https only, no name or password in it. */
export function pageOf(url) {
  const m = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#][\x21-\x7e]*)?$/i.exec(String(url || ''))
  return m && m[0].length <= 1000 ? { href: m[0], host: m[1].toLowerCase() } : null
}
