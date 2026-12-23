// The crew's figure: a block body, stub arms and two pairs of legs, in units on a 20 by 17 stage, feet on y 13.
export const POSES = {
  denken: 'überlegt', lesen: 'liest', suchen: 'sucht', web: 'schaut ins Netz', schreiben: 'schreibt', bauen: 'baut um',
  laufen: 'führt aus', testen: 'testet', packen: 'packt ein', reden: 'gibt weiter', planen: 'plant', zaubern: 'nutzt ein Werkzeug',
  bewachen: 'passt auf', wegschauen: 'schaut weg',
  kasse: 'steht an der Kasse', frieren: 'ist eingefroren',
  retten: 'sichert', stoppen: 'hält an', merken: 'merkt sich etwas', lotsen: 'weist den Weg', funken: 'funkt',
  warten: 'wartet', kaffee: 'macht Pause', schlafen: 'döst',
  ziel: 'fertig', pokal: 'fertig', konfetti: 'fertig', fehler: 'Fehler', aufgeben: 'abgebrochen',
} as const
export type Pose = keyof typeof POSES

export const TONES = {
  ton: { label: 'Ton', base: '#c07f5c', shade: '#9a6247' }, terrakotta: { label: 'Terrakotta', base: '#d97757', shade: '#b1593b' },
  koralle: { label: 'Koralle', base: '#ee8577', shade: '#c9614f' }, kirsche: { label: 'Kirsche', base: '#c94f5c', shade: '#9d3543' },
  himbeere: { label: 'Himbeere', base: '#cf5f92', shade: '#a44372' }, flieder: { label: 'Flieder', base: '#a08bd0', shade: '#7c67ad' },
  traube: { label: 'Traube', base: '#7d62b8', shade: '#5e4693' }, enzian: { label: 'Enzian', base: '#5b7fd1', shade: '#4060ab' },
  himmel: { label: 'Himmel', base: '#6fb0dc', shade: '#4c8cb8' }, meer: { label: 'Meer', base: '#4f9da6', shade: '#377780' },
  minze: { label: 'Minze', base: '#6dbd9f', shade: '#4a9679' }, moos: { label: 'Moos', base: '#7fa35b', shade: '#5f8040' },
  limette: { label: 'Limette', base: '#aebf4b', shade: '#8a9a30' }, honig: { label: 'Honig', base: '#e0b04c', shade: '#b98a2c' },
  kuerbis: { label: 'Kürbis', base: '#e08a3c', shade: '#b86a22' }, marroni: { label: 'Marroni', base: '#8d6350', shade: '#6d4838' },
  kiesel: { label: 'Kiesel', base: '#9a9fa8', shade: '#767b85' }, rahm: { label: 'Rahm', base: '#dccbb0', shade: '#b7a487' },
} as const
export type ToneId = keyof typeof TONES
export type Tone = ToneId | `#${string}`

/** The two colors of a shell: a named tone's, or a color of one's own with a darker one under it. */
export function shellOf(tone: Tone): { base: string; shade: string } {
  if (Object.hasOwn(TONES, tone)) return TONES[tone as ToneId]
  if (!/^#[0-9a-f]{6}$/i.test(tone)) return TONES.ton
  const shade = [1, 3, 5].map(i => Math.round(parseInt(tone.slice(i, i + 2), 16) * 0.79).toString(16).padStart(2, '0')).join('')
  return { base: tone.toLowerCase(), shade: `#${shade}` }
}

// Rows from top to brim; x counts from the shell's left edge, sink is how far a hat reaches down over the shell.
type Hat = { label: string; x?: number; sink?: number; rows: string[] }
export const HATS = {
  keiner: { label: 'Kein Hut', rows: [] },
  samichlaus: { label: 'Samichlaus', x: 1, rows: ['...rr.', '.rrrrw', 'wwwwww'] },
  zauberer: { label: 'Zauberhut', rows: ['...pp...', '..pyp...', 'pppppppp'] },
  helm: { label: 'Bauhelm', rows: ['..yyyy..', '.yyooyy.', 'yyyyyyyy'] },
  krone: { label: 'Krone', x: 1, rows: ['y.yy.y', 'yyyyyy'] },
  kopfhoerer: { label: 'Kopfhörer', x: -1, sink: 3, rows: ['.kkkkkkkk.', 'k........k', 'b........b', 'b........b'] },
  koch: { label: 'Kochmütze', x: 1, rows: ['.wwww.', 'wwwwww', '.wwww.', '.ssss.'] },
  cowboy: { label: 'Cowboyhut', x: -1, rows: ['...nnnn...', '...NNNN...', 'nnnnnnnnnn'] },
  zylinder: { label: 'Zylinder', rows: ['..kkkk..', '..kkkk..', '..rrrr..', 'kkkkkkkk'] },
  beret: { label: 'Béret', rows: ['....k...', '.rrrrrr.', 'rrrrrrr.'] },
  pudelmuetze: { label: 'Pudelmütze', rows: ['...ww...', '..bbbb..', '.bbbbbb.', 'wbwbwbwb'] },
  strohhut: { label: 'Strohhut', x: -1, rows: ['...yyyy...', '...rrrr...', 'yyyyyyyyyy'] },
  pirat: { label: 'Piratenhut', rows: ['..kkkk..', '.kkwwkk.', 'kkkkkkkk'] },
  detektiv: { label: 'Detektivmütze', x: -1, rows: ['....nn....', '..nNnNnN..', 'NnNnNnNnNn'] },
  suedwester: { label: 'Südwester', x: -1, rows: ['...yyyy...', '..yyyyyy..', 'yyyyyyyyoo'] },
  schirm: { label: 'Regenschirm', x: -1, rows: ['....rr....', '..rrwwrr..', 'rrrwwwwrrr', '....ss....'] },
  hase: { label: 'Hasenohren', rows: ['.w....w.', '.wm..mw.', '.wm..mw.'] },
  geweih: { label: 'Geweih', rows: ['n.n..n.n', 'nnn..nnn', '.n....n.'] },
  elf: { label: 'Elfenmütze', rows: ['.....y..', '...ggg..', '..gggg..', 'rrrrrrrr'] },
  hexe: { label: 'Hexenhut', x: -1, rows: ['.....k....', '....kk....', '...OOOO...', 'kkkkkkkkkk'] },
  kuerbis: { label: 'Kürbis', rows: ['...GG...', '.OOoOOO.', 'OOoOOoOO'] },
  party: { label: 'Partyhut', rows: ['...yy...', '...mm...', '..cmmc..', '..mccm..'] },
  schlafmuetze: { label: 'Schlafmütze', rows: ['.......w', '..bbbbb.', '.bbbbbb.', 'wwwwwwww'] },
  blumen: { label: 'Blumenkranz', rows: ['.m.y.c..', 'gmgygcgg'] },
  blatt: { label: 'Herbstblatt', x: 1, rows: ['...n..', '.OOrr.', '..Or..'] },
  schweizer: { label: 'Schweizer Kappe', rows: ['..rrwrr.', '.rrwwwr.', 'rrrrwrrrr'] },
  schein: { label: 'Heiligenschein', x: 1, rows: ['.yyyy.', '......'] },
  clown: { label: 'Clownhaar', x: -1, sink: 1, rows: ['.rr.....gg', 'rrr.yy.ggg', 'rr......gg'] },
  doktor: { label: 'Doktorhut', rows: ['kkkkkkkk', '..kkkk.y'] },
  herz: { label: 'Herz', x: 1, rows: ['.rr.rr', '.rrrrr', '..rrr.', '...r..'] },
  raebe: { label: 'Räbeliechtli', x: 1, rows: ['..GG..', '.mmmm.', '.wyyw.', '..ww..'] },
  propeller: { label: 'Propellermütze', rows: ['rrr..bbb', '...kk...', '.yyrrbb.'] },
  ei: { label: 'Eierschale', rows: ['...ww...', '..wwww..', '.wwwwww.', 'w.ww.w.w'] },
  sterne: { label: 'Sternenreif', rows: ['y..y..y.', 'k..k..k.'] },
  feuerwehr: { label: 'Feuerwehrhelm', x: -1, rows: ['....yy....', '..rryyrr..', '.rrrrrrrr.', 'RRRRRRRRRR'] },
  ski: { label: 'Skihelm', sink: 1, rows: ['..cccc..', '.cccccc.', 'cccccccc', 'kkkkkkkk'] },
} as const satisfies Record<string, Hat>
export type HatId = keyof typeof HATS

export const FACES = {
  keins: 'Ohne', sonnenbrille: 'Sonnenbrille', brille: 'Brille', augenklappe: 'Augenklappe', rotnase: 'Rote Nase', bart: 'Bart',
  schnauz: 'Schnauz', wangen: 'Rote Wangen', schal: 'Schal', fliege: 'Fliege',
} as const
export type FaceId = keyof typeof FACES
export const SKIES = { keiner: 'Ohne', schnee: 'Schnee', regen: 'Regen', sonne: 'Sonne', sterne: 'Sterne', blaetter: 'Blätter', blitz: 'Gewitter', blueten: 'Blüten', feuerwerk: 'Feuerwerk', nebel: 'Nebel' } as const
export type SkyId = keyof typeof SKIES

export type Outfit = { tone: Tone; hat: HatId; face: FaceId; sky: SkyId }

const INK: Record<string, string> = {
  r: '#cf3f35', R: '#9c2b25', w: '#efe8da', p: '#6a58b5', y: '#f2c14e', o: '#cf8f2a', O: '#e5822f', k: '#3a3945', b: '#5a9fd0', c: '#62c4cf',
  g: '#4f9a58', G: '#35703f', n: '#a8764c', N: '#7a5233', m: '#e58bb0', s: '#9aa0aa', E: '#17120f', l: '#cfe6f2',
}
const r = (x: number, y: number, w: number, h: number, fill: string) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`
const E = INK.E as string

/** Characters as pixels of the given size, one rect per run of a color. */
function art(rows: readonly string[], x0: number, y0: number, size = 0.5): string {
  let out = ''
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const c = row[x] as string
      let n = 1
      while (row[x + n] === c) n += 1
      if (c !== '.') out += r(x0 + x * size, y0 + y * size, n * size, size, INK[c] ?? '#f0f')
      x += n
    }
  })
  return out
}

const eyes = {
  open: (dx = 0, dy = 0) => `<g class="blink">${r(5 + dx, 6 + dy, 1, 1.5, E)}${r(10 + dx, 6 + dy, 1, 1.5, E)}</g>`,
  happy: () => art(['.EE.', 'E..E'], 4.5, 6.5) + art(['.EE.', 'E..E'], 9.5, 6.5),
  shut: () => art(['E..', '.E.', '..E', '.E.', 'E..'], 5, 5.75) + art(['..E', '.E.', 'E..', '.E.', '..E'], 9.5, 5.75),
  asleep: () => r(4.75, 7, 1.5, 0.5, E) + r(9.75, 7, 1.5, 0.5, E),
}

function faceArt(id: FaceId): string {
  switch (id) {
    case 'sonnenbrille': return r(4.5, 6, 3, 0.5, E) + r(8.5, 6, 3, 0.5, E) + r(7.5, 6, 1, 0.5, E) + r(4.75, 6.5, 2.25, 1.25, E) + r(9, 6.5, 2.25, 1.25, E) + r(5.25, 6.5, 0.5, 0.5, '#7f8794') + r(9.5, 6.5, 0.5, 0.5, '#7f8794')
    case 'brille': return art(['.wwww..wwww.', 'w....ww....w', 'w....ww....w', 'w....ww....w', '.wwww..wwww.'], 5 - 0.5, 5.5, 0.58)
    case 'augenklappe': return r(4, 5.5, 8, 0.5, E) + r(9.25, 5.75, 2.25, 2, E)
    case 'rotnase': return r(7.25, 7.5, 1.5, 1.25, '#d8453a')
    case 'bart': return r(5, 8.5, 6, 1, '#f7f3ea') + r(5.5, 9.5, 5, 1, '#f7f3ea') + r(6.5, 10.5, 3, 0.75, '#f7f3ea') + r(7.25, 8.75, 1.5, 0.5, '#b5473e')
    case 'schnauz': return art(['.kkk.kkk.', 'kkkkkkkkk', 'k.......k'], 5.75, 8)
    case 'wangen': return r(4.25, 8, 1.25, 0.75, '#e96f6f') + r(10.5, 8, 1.25, 0.75, '#e96f6f')
    case 'schal': return r(3.75, 9, 8.5, 1.25, '#cf3f35') + r(5, 9, 1, 1.25, '#fbf7ef') + r(8, 9, 1, 1.25, '#fbf7ef') + r(10.25, 10.25, 1.5, 2, '#cf3f35') + r(10.25, 11.5, 1.5, 0.5, '#fbf7ef')
    case 'fliege': return art(['r...r', 'rrRrr', 'r...r'], 6.75, 8.75)
    default: return ''
  }
}

function skyArt(id: SkyId): string {
  const at = [[1, 0], [16.5, 1.5], [3, 3.5], [18, 5], [0.5, 6.5], [15, -2], [2.5, -2.5]]
  const drops = (cls: string, w: number, h: number, inks: string[]) => at.map(([x, y], i) => `<g class="${cls}${i % 3}">${r(x as number, y as number, w, h, inks[i % inks.length] as string)}</g>`).join('')
  switch (id) {
    case 'schnee': return drops('fall', 0.75, 0.75, ['#dfeefa', '#b9d3ea'])
    case 'regen': return drops('fall', 0.4, 1.5, ['#6fa8dc'])
    case 'blaetter': return drops('fall', 1, 0.75, ['#d9792f', '#c2493a', '#d8a93a'])
    case 'blueten': return drops('fall', 0.9, 0.75, ['#f0a5c3', '#f7cadb'])
    case 'sonne': return `<g class="glow">${art(['..y..y..', '...yy...', 'y.yyyy.y', '.yyyyyy.', '.yyyyyy.', 'y.yyyy.y', '...yy...', '..y..y..'], 0, -2.5)}</g>`
    case 'sterne': return art(['.yy.', 'yy..', 'yy..', '.yy.'], 1, -2) + at.slice(1, 5).map(([x, y], i) => `<g class="tw${i % 3}">${r(x as number, y as number, 0.6, 0.6, '#f2d98a')}</g>`).join('')
    case 'blitz': return drops('fall', 0.4, 1.4, ['#7f96c9']) + `<g class="glow">${art(['..yy', '.yy.', 'yyyy', '..y.', '.y..', 'y...'], 0.5, -2.5)}</g>`
    case 'feuerwerk': return `<g class="glow">${art(['r..y..r', '.r.y.r.', 'yy.w.yy', '.r.y.r.', 'r..y..r'], 0, -2.5)}</g><g class="tw1">${art(['c.b.c', '.cbc.', 'bbwbb', '.cbc.', 'c.b.c'], 15.5, -1)}</g>`
    case 'nebel': return `<g class="look">${r(0, 8, 5, 0.6, '#b4bcc6')}${r(13, 5, 6, 0.6, '#b4bcc6')}${r(12, 11.5, 7, 0.6, '#b4bcc6')}</g>`
    default: return ''
  }
}

const CSS = '<style>@keyframes blink{0%,92%,100%{transform:scaleY(1)}96%{transform:scaleY(.15)}}@keyframes bob{50%{transform:translateY(-.5px)}}@keyframes step{50%{transform:translateX(.5px)}}@keyframes hit{50%{transform:rotate(18deg)}}@keyframes look{50%{transform:translate(-.8px,.6px)}}@keyframes puff{50%{opacity:.25}}@keyframes fall{0%{transform:translateY(-4px);opacity:0}20%,75%{opacity:1}100%{transform:translateY(8px);opacity:0}}@keyframes hop{50%{transform:translateY(-1.2px)}}' +
  '.blink{animation:blink 4s infinite;transform-origin:8px 6.7px}.up{animation:bob 1.2s steps(2) infinite}.hop{animation:hop .8s ease-in-out infinite}.slow{animation:bob 3.4s ease-in-out infinite}.a{animation:step .8s steps(2) infinite}.hit{animation:hit .9s steps(3) infinite;transform-origin:12px 5px}.look{animation:look 2.4s ease-in-out infinite}.wave{animation:bob 1s steps(2) infinite}.glow,.tw0{animation:puff 3.2s ease-in-out infinite}.tw1{animation:puff 3.6s ease-in-out -1s infinite}.tw2{animation:puff 4s ease-in-out -2s infinite}[class^=dust]{animation:puff 1s infinite}.fall0{animation:fall 4s linear infinite}.fall1{animation:fall 5s linear -2s infinite}.fall2{animation:fall 6s linear -3.5s infinite}</style>'

const LEGS = [4, 6, 9, 11]

/** One figure as SVG. Motion is CSS alone and rests in a whole picture. */
export function figure(pose: Pose, outfit: Outfit, motion = true): string {
  const { base, shade } = shellOf(outfit.tone)
  const left = r(2, 7, 2, 2, base)
  const right = r(12, 7, 2, 2, base)
  const raised = r(11, 3.5, 2, 2, base)
  const both = r(3, 3.5, 2, 2, base) + raised
  let arms = left + right
  let face = eyes.open()
  let front = ''
  let mood = 'slow'
  let legs = LEGS.map(x => r(x, 11, 1, 2, base)).join('')
  switch (pose) {
    case 'lesen': face = eyes.open(0, 0.75); front = art(['RwwwwwwwRwwwwwwwR', 'RwsssswwRwsssswwR', 'RwwwwwwwRwwwwwwwR', 'RwssswwwRwssswwwR', 'RRRRRRRRRRRRRRRRR'], 3.75, 9); break
    case 'suchen': face = eyes.open(0.5); mood = 'up'; front = `<g class="look">${art(['.ssss.', 'slllls', 'slwlls', 'slllls', '.ssss.', '.ss...', 'ss....'], 14, 5)}</g>`; break
    case 'web': face = eyes.open(0.5, -0.25); front = `<g class="look">${art(['......kkk', '..oookkkk', 'ooooookkk', '..oook...'], 11.5, 5.5)}</g>`; break
    case 'schreiben': face = eyes.open(0.25, 0.5); mood = 'up'; front = `<g class="a">${art(['.....rr', '....yyr', '...yyy.', '..yyy..', '.yyy...', '.ny....', 'n......'], 13.5, 5)}</g>` + r(13, 9.5, 5, 3.5, '#fbf7ef') + r(13.75, 10.25, 3, 0.4, '#9aa0aa') + r(13.75, 11.25, 2, 0.4, '#9aa0aa'); break
    case 'bauen': arms = left; mood = 'up'; front = `<g class="hit">${raised}${r(13, 2, 0.75, 2.5, '#8b6a4a')}${r(12, 1, 3, 1.25, '#9aa0aa')}</g>`; break
    case 'laufen':
      mood = 'up'
      legs = `<g class="a">${LEGS.map((x, i) => r(x, 11, 1, i % 2 ? 2 : 1.5, base) + (i % 2 ? '' : r(x + 0.5, 12, 1, 0.5, base))).join('')}</g>`
      front = [0, 1, 2].map(i => `<g class="dust${i}">${r(0.5 + i * 0.8, 9 + i, 1, 0.5, '#9d968c')}</g>`).join('')
      break
    case 'testen': face = eyes.open(0.5); front = art(['..ss..', '..ww..', '..ww..', '.wccw.', 'wccccw', 'wgcccw', '.wwww.'], 13.5, 5.5) + `<g class="tw0">${r(14.5, 4, 0.6, 0.6, '#62c4cf')}${r(15.5, 2.8, 0.6, 0.6, '#4f9a58')}</g>`; break
    case 'packen': mood = 'up'; front = art(['nnnnyynnnn', 'nnnnyynnnn', 'NNNNooNNNN', 'nnnnyynnnn', 'nnnnyynnnn', 'nnnnyynnnn', 'NNNNooNNNN'], 13, 9.5); break
    case 'reden': face = eyes.open(0.5); mood = 'up'; front = art(['......r', '...rrrr', 'kkrrrrr', 'kkrrrrr', '...rrrr', '......r'], 13, 6) + `<g class="glow">${r(17.25, 5.5, 1.5, 0.5, '#f2c14e')}${r(17.5, 7.25, 2, 0.5, '#f2c14e')}${r(17.25, 9, 1.5, 0.5, '#f2c14e')}</g>`; break
    case 'planen': face = eyes.open(0.25, -0.5); front = `<g class="glow">${art(['.yyyy.', 'yyyyyy', 'yywyyy', 'yyyyyy', '.yyyy.', '..ss..', '..ss..'], 14.5, 1)}</g>`; break
    case 'zaubern': arms = left; mood = 'up'; front = `<g class="hit">${raised}${art(['....kw', '...kk.', '..kk..', '.kk...'], 12, 2)}</g><g class="tw1">${art(['..y..', '.yyy.', '..y..'], 15.5, 0)}</g><g class="tw0">${art(['.m.', 'mmm', '.m.'], 17, 3.5)}</g>`; break
    case 'bewachen': face = eyes.open(0.25); front = art(['..ssss..', '.ss..ss.', '.ss..ss.', 'yyyyyyyy', 'yyykkyyy', 'yyykkyyy', 'yyyyyyyy', 'oooooooo'], 13.5, 7); break
    case 'wegschauen': face = ''; arms = r(2, 7, 2, 1.5, base) + r(12, 7, 2, 1.5, base); front = `<g class="slow">${r(4, 5.75, 3.25, 2.25, shade)}${r(8.75, 5.75, 3.25, 2.25, shade)}${r(5.25, 5.75, 0.25, 1.5, base)}${r(6.25, 5.75, 0.25, 1.5, base)}${r(9.75, 5.75, 0.25, 1.5, base)}${r(10.75, 5.75, 0.25, 1.5, base)}</g>`; break
    case 'kasse': face = eyes.open(0.25, 0.25); front = art(['.gggggg.', '.gwwwwg.', '.gwkkwg.', 'gggggggg', 'gsgsgsgg', 'gggggggg', 'gsgsgsgg', 'GGGGGGGG', 'GGGyyGGG'], 13.5, 8.5) + `<g class="wave">${art(['.yy.', 'yoyy', 'yoyy', '.yy.'], 14.5, 4.5)}</g>`; break
    case 'frieren':
      face = eyes.open()
      mood = 'a'
      // The ice goes over everything, hat and all, so it is drawn last.
      front = `<g opacity=".5">${r(1, 0, 14, 13, '#a9dcf3')}</g>${r(1, 0, 14, 0.5, '#e3f5fd')}${r(1, 0.5, 0.5, 12.5, '#e3f5fd')}${r(14.5, 0.5, 0.5, 12.5, '#7dbcdc')}${r(1.5, 12.5, 13, 0.5, '#7dbcdc')}${art(['....w', '...w.', '..w..', '.w...', 'w....'], 2.25, 1.25)}${art(['..w', '.w.', 'w..'], 12.25, 9.5)}`
      break
    case 'retten': arms = left; face = eyes.open(0.25); front = `<g class="wave">${raised}${art(['..rrww..', '.rrrwww.', 'rrr..www', 'rr....ww', 'ww....rr', 'www..rrr', '.wwwrrr.', '..wwrr..'], 12.5, 1)}</g>`; break
    case 'stoppen': arms = left; front = `<g class="wave">${raised}${art(['..rrrrr..', '.rrrrrrr.', 'rrrrrrrrr', 'rwwwwwwwr', 'rwwwwwwwr', 'rrrrrrrrr', '.rrrrrrr.', '..rrrrr..', '....s....', '....s....', '....s....'], 12, -2)}</g>`; break
    case 'merken': face = eyes.open(0.25, 0.5); front = art(['yyyyyyyy', 'ywwwwwwy', 'ywsssswy', 'ywwwwwwy', 'ywssswwy', 'ywwwwwwy', 'yyyyyyyy'], 13, 8.5) + `<g class="tw0">${art(['.r.r.', 'rrrrr', 'rrrrr', '.rrr.', '..r..'], 14, 4.5)}</g>`; break
    case 'lotsen': face = eyes.open(0.5); front = art(['..rrr..', '..yyy..', '.kkkkk.', '..www..', '..rrr..', '..www..', '..rrr..', '.wwwww.', '.rrrrr.', 'kkkkkkk'], 14, 8) + `<g class="glow">${r(12, 8.6, 2.6, 0.5, '#f2c14e')}${r(16.6, 8.6, 2.6, 0.5, '#f2c14e')}</g>`; break
    case 'funken': face = eyes.open(0.25); mood = 'up'; front = art(['....k', '....k', '.kkkk', '.kggk', '.kkkk', '.krkk', '.kkkk'], 13, 6) + `<g class="tw0">${art(['cc.', '..c', '..c'], 16.5, 4)}</g><g class="tw1">${art(['ccc.', '...c', '...c', '...c'], 17, 2)}</g>`; break
    case 'warten':
      face = eyes.open(0.5)
      arms = left
      front = outfit.sky === 'schnee'
        ? r(12.5, 9.5, 4.5, 3.5, '#dbe8f4') + r(13.25, 6.5, 3, 3, '#eef5fb') + r(12.5, 12.5, 4.5, 0.5, '#b9cfe3') + r(13.75, 4.5, 2, 1.5, '#34343c') + r(13, 6, 3.5, 0.5, '#34343c') + r(13.75, 7.25, 0.5, 0.5, E) + r(15.25, 7.25, 0.5, 0.5, E) + r(14.25, 8, 1.25, 0.5, '#e8864a')
        : art(['nnnnnnnn', '.wyyyyw.', '..wyyw..', '...yw...', '...yw...', '..w.yw..', '.wyyyyw.', 'nnnnnnnn'], 13.5, 9)
      break
    case 'kaffee': face = eyes.happy(); front = art(['wwwwww..', 'wwwwwwww', 'wrrwww.w', 'wwwwwwww', 'wwwwww..'], 13, 7.5) + `<g class="tw0">${r(13.75, 5.75, 0.5, 1.25, '#c9c2b8')}${r(15, 5, 0.5, 1.5, '#c9c2b8')}</g>`; break
    case 'schlafen': face = eyes.asleep(); front = `<g class="tw0">${art(['kkkk', '..k.', '.k..', 'kkkk'], 13.5, 3.5).replaceAll(INK.k as string, '#8fa3d8')}</g><g class="tw1">${art(['kkkkk', '...k.', '..k..', '.k...', 'kkkkk'], 16, 0).replaceAll(INK.k as string, '#8fa3d8')}</g>`; break
    case 'ziel': face = eyes.happy(); arms = left; mood = 'hop'; front = `<g class="wave">${raised}${r(12.25, 0, 0.5, 4, '#6a6660')}${Array.from({ length: 35 }, (_, i) => r(12.75 + (i % 7) * 0.6, 0.25 + Math.floor(i / 7) * 0.6 + (i % 7 > 2 ? 0.3 : 0), 0.6, 0.6, ((i % 7) + Math.floor(i / 7)) % 2 ? '#fbfaf6' : '#1c1b1a')).join('')}</g>`; break
    case 'pokal': face = eyes.happy(); arms = left; mood = 'hop'; front = `<g class="wave">${raised}${art(['yyyyyyyyy', 'y.yywyy.y', 'y.yywyy.y', '.yyyyyyy.', '...yyy...', '....y....', '..ooooo..'], 11, 0)}</g>`; break
    case 'konfetti': face = eyes.happy(); arms = both; mood = 'hop'; front = [[1, 2, 'r'], [2.5, 5, 'y'], [15, 1, 'c'], [16.5, 4, 'm'], [14.5, 6, 'g'], [0.5, 8, 'b'], [17.5, 7.5, 'y'], [13.5, -1.5, 'r'], [2.5, -1, 'g']].map(([x, y, c], i) => `<g class="tw${i % 3}">${r(x as number, y as number, 0.8, 0.8, INK[c as string] as string)}</g>`).join(''); break
    case 'fehler': face = eyes.shut(); mood = 'a'; front = r(15, 3, 1, 2.5, '#d9534a') + r(15, 6, 1, 1, '#d9534a'); break
    case 'aufgeben': face = eyes.asleep(); arms = left; front = `<g class="wave">${raised}${r(12.25, 0, 0.5, 4, '#6a6660')}${r(12.75, 0.25, 4.25, 2.75, '#fbfaf6')}${r(12.75, 3, 4.25, 0.3, '#cfcabf')}</g>`; break
  }
  const isBlind = outfit.face === 'sonnenbrille' && face.includes('blink')
  const hat = HATS[outfit.hat] as Hat
  const top = outfit.hat === 'keiner' ? '' : art(hat.rows, 4 + (hat.x ?? 0), 5 - hat.rows.length + (hat.sink ?? 0), 1)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -3 20 16" shape-rendering="crispEdges">${motion ? CSS : ''}${skyArt(outfit.sky)}<g class="${mood}">${arms}${r(4, 5, 8, 6, base)}${r(4, 10.5, 8, 0.5, shade)}${isBlind ? '' : face}${faceArt(outfit.face)}${top}</g>${legs}${front}</svg>`
}
