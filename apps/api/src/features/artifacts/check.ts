/**
 * What would quietly go wrong in a page once it is open, said when it is published: something its content policy
 * blocks, a file it names that isn't there, or a browser call that does nothing on an artifact. A reading of the
 * source, not a run of it, so these are warnings and never a refusal.
 */
import { RUNTIME } from './guide.js'
import type { ArtifactFile } from './schema.js'
import { CONTENT_POLICY, FONTS, opens } from './serve.js'

const DIRECTIVES = Object.fromEntries(
  CONTENT_POLICY.split('; ').map((line) => {
    const [name, ...sources] = line.split(' ')
    return [name!, sources]
  }),
)

const allows = (directive: string, url: URL) =>
  (DIRECTIVES[directive] ?? DIRECTIVES['default-src']!).some((source) => source === url.origin)

interface Use {
  directive: string
  what: string
  target: string
}

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
    .exec(tag)
    ?.slice(1)
    .find((value) => value !== undefined)

/** Everything a page's tags load, and under which rule of the policy. */
const usesOf = (html: string): Use[] =>
  [...html.matchAll(/<(script|link|img|iframe|video|audio|source)\b[^>]*>/gi)].flatMap(([tag, name]) => {
    const kind = name!.toLowerCase()
    const target = attribute(tag, kind === 'link' ? 'href' : 'src')
    if (!target) return []
    if (kind === 'link') {
      const rel = attribute(tag, 'rel')?.toLowerCase() ?? ''
      return rel.includes('stylesheet')
        ? [{ directive: 'style-src', what: 'stylesheet', target }]
        : rel.includes('icon')
          ? [{ directive: 'img-src', what: 'icon', target }]
          : []
    }
    const directive =
      { script: 'script-src', img: 'img-src', iframe: 'frame-src' }[kind as 'script' | 'img' | 'iframe'] ?? 'media-src'
    return [{ directive, what: kind, target }]
  })

const SILENT: [RegExp, string][] = [
  [
    /@import\s+(?:url\()?['"]?https:\/\/fonts\.googleapis\.com/,
    `imports fonts.googleapis.com, which is blocked: change it to ${new URL(FONTS.styles).host}, which serves the same fonts at the same paths without tracking visitors.`,
  ],
  [
    /\bclaude\s*\.\s*use\b/,
    `calls claude.use, which isn't here: load ${RUNTIME} and call loaner.use, with the same db and user calls.`,
  ],
  [/\bnavigator\.serviceWorker\b/, 'registers a service worker, which would keep showing old versions: leave it out.'],
  [
    /\b(?:fetch|EventSource|WebSocket)\(\s*['"`](?:https?|wss?):\/\//,
    'calls another site from the browser, which is blocked: put the data in the artifact as a file, or in its database.',
  ],
]

/** Comments out, an unclosed one to the end of the page, as a browser reads them. */
const withoutComments = (html: string) => {
  const [first = '', ...commented] = html.split('<!--')
  return [first, ...commented.map((part) => part.split('-->').slice(1).join('-->'))].join(' ')
}

/** What to tell whoever published this page, in the order to fix it; none when nothing looks wrong. */
export const warningsFor = (path: string, source: string, files: ArtifactFile[]): string[] => {
  const html = withoutComments(source)
  const loads = usesOf(html).flatMap(({ directive, what, target }) => {
    if (/^(data:|blob:|#|about:)/i.test(target) || target.includes('${')) return []
    const base = new URL(path, 'http://artifact/')
    const url = URL.canParse(target, base) ? new URL(target, base) : undefined
    if (!url) return [`The ${what} "${target}" isn't a valid address.`]
    if (url.origin !== base.origin)
      return allows(directive, url)
        ? []
        : [
            /(^|\.)(googleapis|gstatic)\.com$/.test(url.hostname) && url.hostname.startsWith('fonts.')
              ? `The ${what} ${target} is blocked: change fonts.googleapis.com to ${new URL(FONTS.styles).host}, which serves the same fonts at the same paths without tracking visitors.`
              : `The ${what} ${target} is blocked: ${
                  directive === 'script-src' || directive === 'style-src'
                    ? 'load it from cdn.jsdelivr.net, cdnjs.cloudflare.com or unpkg.com, or publish it as a file of the artifact.'
                    : 'publish it as a file of the artifact and use its relative path.'
                }`,
          ]
    return opens(files, decodeURIComponent(url.pathname))
      ? []
      : [`The ${what} "${target}" isn't one of its files: publish it too.`]
  })
  const silent = SILENT.filter(([pattern]) => pattern.test(html)).map(([, says]) => `It ${says}`)
  const usesRuntime = /\bloaner\s*(\?\.|\.)\s*use\b/.test(html) && !html.includes(RUNTIME)
  const missing = [
    usesRuntime
      ? `It calls loaner.use without loading it: add <script src="${RUNTIME}"></script> before that script.`
      : undefined,
    /<meta[^>]+name\s*=\s*["']?viewport/i.test(html)
      ? undefined
      : 'It has no viewport meta, so phones show it zoomed out: add <meta name="viewport" content="width=device-width, initial-scale=1">.',
    /<title[^>]*>\s*[^<\s]/i.test(html)
      ? undefined
      : 'It has no <title>, which is its name in the browser tab and in lists.',
  ].filter((one) => one !== undefined)
  return [...new Set([...loads, ...silent, ...missing])].map((warning) => `${path}: ${warning}`).slice(0, 20)
}
