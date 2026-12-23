// Notices when Claude sends the person off to put a secret in by hand: in the
// chat, in the terminal or in a file. Works on words, German and English.

const SECRET = /\b(?:api[- ]?(?:keys?|codes?|tokens?|schlüssel)|(?:access|auth|bearer|bot|refresh)[- ]?tokens?|(?:zugangs|zugriffs|geheim)(?:schlüssel|tokens?|codes?|daten)|(?:client|app|webhook|signing)[- ]?secrets?|(?:private|secret)[- ]?keys?|tokens?|secrets?|schlüssel|your keys?|passw(?:ort|örter|ords?)|credentials?|[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD))(?![\p{L}\d-])/iu
const PUT_DE = /(?:\b(?:füge?|gib|geben|trage?|setze?|kopiere?)\b(?:[^.!?\n]|\.env\S*){0,120}\b(?:ein|hinein|rein)\b|\b(?:einfügen|eingeben|eintragen|einsetzen)\b|\b(?:schicke?|sende?|nenne?|gib) (?:mir|ihn mir|es mir)\b|\bspeichere?\b[^.!?\n]{0,80}\bin\b[^.!?\n]{0,30}\.env)/iu
const PUT_EN = /\b(?:paste|enter|type|provide|supply|send me|give me|share|add|put|set|export)\b/i
// English verbs are common words, so they need to say where to as well
const WHERE_EN = /\b(?:here|chat|terminal|prompt|below|me|\.env\S*|when (?:asked|prompted)|your)\b|\.env/i
// Said about, asked about, warned of, or done already
const NOT_ASKED = /\b(?:nie|niemals|nicht|kein(?:e|en|er)?|never|not|don['’]t|without|no|soll ich|should i|shall i|welche[nrs]?|which|wo soll|where|ich (?:füge|trage|gebe|setze|speichere)|wurde|worden)\b|^i(?:['’](?:ll|ve)| will| have)\b/i

export function asksForSecret(text) {
  const plain = String(text || '').slice(-12_000).replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/[*_]{2}/g, '')
  if (/request_secret|krabbentresor/i.test(plain)) return false
  return plain.split(/(?<=[.!?:])\s+|\n+/).some(s => SECRET.test(s) && !NOT_ASKED.test(s) && (PUT_DE.test(s) || (PUT_EN.test(s) && WHERE_EN.test(s))))
}

/** What Claude reads in every session that can show the box. */
export const RULE = `# Secrets (Krabbentresor)
Whenever a task needs a secret from the user (API key, access token, client secret, password for a service, webhook secret), call mcp__krabbentresor__request_secret. It opens a masked field in the app. Do this every time, also when the secret is only needed once or belongs somewhere other than .env.
- Do not ask the user to paste a secret into the chat, to edit a .env file, or to run a command in a terminal that asks for the secret.
- A program that reads the secret from a hidden prompt or from standard input (a setup script, \`gh secret set NAME\`, \`vercel env add NAME production\`, \`wrangler secret put NAME\`): pass it as \`command\` and the value goes straight in. A script you write yourself should read the secret from standard input or the environment, so that this works.
- If the user first has to create the secret on a website, say in \`reason\` what to click and pass the page as \`url\`, then call the tool right away: the field stays open for 30 minutes.
- One call per secret. The user's own login passwords, one-time codes and card numbers are not for this tool: the user enters those on the website itself.`

export const NUDGE = 'Öffne für diese Eingabe bitte das Feld im Krabbentresor (request_secret), statt mich den Schlüssel im Terminal, im Chat oder in einer Datei eingeben zu lassen. Liest ihn ein Skript oder Befehl ein, gib den Befehl als command mit.'
