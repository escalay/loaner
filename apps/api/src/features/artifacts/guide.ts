/**
 * What artifact_guide answers: the loaner-artifacts skill's playbooks, one topic at a time, and whole pages to start
 * from. The same text the skill ships, for an agent that reached Loaner over MCP alone.
 */
import { readFileSync } from 'node:fs'
import { GUIDE_FILES } from '../../guide.gen.js'

const SKILL = 'skills/loaner-artifacts'
const starter = (name: string) => readFileSync(new URL(`./starters/${name}.html`, import.meta.url), 'utf8')

export const THEME = '/_loaner/theme-1.css'
export const RUNTIME = '/_loaner/loaner-1.js'
export const runtimeJs = () => readFileSync(new URL('./runtime/loaner-1.js', import.meta.url), 'utf8')
export const themeCss = () => readFileSync(new URL('./theme/theme-1.css', import.meta.url), 'utf8')

/** Each topic: what it is for, and its text. */
export const GUIDE_TOPICS = {
  publish: { about: 'publish a page, change it, go back; what a page can load', file: 'references/publish-a-page.md' },
  design: {
    about: 'the first screen, the theme and its classes, rules for every page',
    file: 'references/design-a-page.md',
  },
  charts: { about: 'which chart, its colours, how to draw it', file: 'references/draw-a-chart.md' },
  diagrams: { about: 'when to draw one and how, as inline SVG', file: 'references/draw-a-diagram.md' },
  data: { about: 'a database for what people do on the page; its calls and rules', file: 'references/save-data.md' },
  people: { about: 'inviting someone to write, personal links', file: 'references/invite-people.md' },
  privacy: { about: 'a password on this or any other URL', file: 'references/keep-it-private.md' },
  http: { about: 'each tool as an HTTP call, a command and an SDK method', file: 'references/without-mcp.md' },
  'starter-dashboard': { about: 'a whole page: figures, a line, bars, a table', starter: 'dashboard' },
  'starter-document': { about: 'a whole page: a decision, facts, a diagram, questions', starter: 'document' },
  'starter-tracker': { about: 'a whole page: a board people change together', starter: 'tracker' },
  'starter-poll': { about: 'a whole page: one vote each, counted live', starter: 'poll' },
} as const
export type GuideTopic = keyof typeof GUIDE_TOPICS
export const TOPICS = Object.keys(GUIDE_TOPICS) as [GuideTopic, ...GuideTopic[]]

const fileText = (path: string) => {
  const text = (GUIDE_FILES as Record<string, string>)[`${SKILL}/${path}`]
  if (text === undefined) throw new Error(`The guide has no ${SKILL}/${path}: run pnpm guide`)
  return text
}

/** The playbooks link each other by file; here each is a topic. */
const asTopics = (text: string) =>
  Object.entries(GUIDE_TOPICS).reduce(
    (said, [topic, found]) =>
      'file' in found
        ? said.replace(
            new RegExp(
              `\\[([^\\]]+)\\]\\((?:references/)?${found.file.replace('references/', '').replace('.md', '\\.md')}(?:#[a-z-]+)?\\)`,
              'g',
            ),
            (_, words: string) =>
              found.file.includes(`/${words}.`)
                ? `artifact_guide \`${topic}\``
                : `${words} (artifact_guide \`${topic}\`)`,
          )
        : said,
    text,
  )

/** One topic's text, or the start page when none is named. */
export const guideText = (topic?: GuideTopic) => {
  if (!topic) return asTopics(fileText('SKILL.md').replace(/^---[\s\S]*?\n---\n+/, ''))
  const found = GUIDE_TOPICS[topic]
  return 'starter' in found ? starter(found.starter) : asTopics(fileText(found.file))
}
