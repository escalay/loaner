/** The artifacts MCP tools: each one call to a route. */
import { z } from '@hono/zod-openapi'
import { mcpTool, type McpTool } from '../../kit/mcp/index.js'
import { numbered } from '../files/edit.js'
import type { ArtifactSchema, EditedSchema, PublishedSchema, routes } from './routes.js'
import { TOPICS } from './guide.js'
import { GUIDE_PATH, PATH, UPLOADS_PATH } from './routes.js'

type Artifact = z.infer<typeof ArtifactSchema>
type Published = z.infer<typeof PublishedSchema>
type Edited = z.infer<typeof EditedSchema>
interface Invited {
  id: string
  name: string
  level: string
  owner: boolean
  seenAt: string | null
  link: string
}

const name = z.string().describe('The artifact’s name (list_artifacts shows them).')
const baseVersion = z
  .number()
  .int()
  .min(1)
  .describe('The version you are changing, from your last publish, read_artifact or get_artifact.')
const label = z.string().optional().describe('What changed, in a few words.')
const at = (artifact: string, rest = '') => `${PATH}/${encodeURIComponent(artifact)}${rest}`

const line = (a: Artifact) => `${a.name}, ${a.title}, version ${a.version}, ${a.url}`
const published = (a: Published) =>
  [
    `"${a.title}" is online at ${a.url} (name ${a.name}, version ${a.version}, ${a.files.length} ${a.files.length === 1 ? 'file' : 'files'}).`,
    ...(a.warnings.length ? ['Fix before you share it:', ...a.warnings.map((warning) => `- ${warning}`)] : []),
    ...(a.locked ? ['It asks for its password.'] : []),
    `See it as a visitor does: look_at_artifact "${a.name}". To change it: edit_artifact or publish_artifact with name "${a.name}" and baseVersion ${a.version}.`,
  ].join('\n')

export const tools: McpTool[] = [
  mcpTool({
    name: 'artifact_guide',
    title: 'How to make a good artifact',
    description:
      'Read before you write your first artifact: publish (what a page can load, versions), design (the built-in theme and its classes), charts, diagrams, data (a database for pages people fill in), people (inviting them), or a whole working page to start from (starter-dashboard, starter-document, starter-tracker, starter-poll). With no topic: where to start.',
    input: z.object({ topic: z.enum(TOPICS).optional().describe('What to read.') }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'artifact guide',
      examples: [{ run: 'artifact guide --topic design', about: 'The theme and its classes' }],
    },
    call: (query) => ({ path: GUIDE_PATH, query }),
    summarize: (guide: { topic: string | null; text: string; topics: { topic: string; about: string }[] }) =>
      guide.topic
        ? guide.text
        : `${guide.text}\n\nTopics:\n${guide.topics.map((one) => `- ${one.topic}: ${one.about}`).join('\n')}`,
  }),
  mcpTool({
    name: 'publish_artifact',
    title: 'Publish an artifact',
    description:
      'Puts a web page online at once at a URL of its own, and publishes new versions of it: a report, dashboard, tracker, document, tool, game or any page made to be looked at or used. No machine and no build. New: files with an index.html (complete HTML; styles, scripts, images and data may be more files, loaded by relative path). Read artifact_guide once first. A new version: name and baseVersion with only the files that changed. The answer has the URL, the version, and warnings about anything that would quietly fail. For an app with a server or a build step use deploy_app.',
    input: z.object({
      files: z
        .array(
          z.object({
            path: z.string().describe('e.g. index.html, css/site.css, data/sales.csv.'),
            content: z.string().describe('The whole file as text, or base64 with encoding "base64".'),
            encoding: z.enum(['utf8', 'base64']).optional(),
          }),
        )
        .describe('The files to publish.'),
      name: z
        .string()
        .optional()
        .describe(
          'With baseVersion: the artifact to change. Without: a name to have in the URL, which people can guess; leave it out for a random, private one.',
        ),
      baseVersion: baseVersion.optional().describe('Only for a new version of an artifact: the version you changed.'),
      title: z.string().optional().describe('Default: the page’s <title>.'),
      label,
      password: z
        .string()
        .optional()
        .describe(
          'New artifact only: ask whoever opens it for this password (4 characters or more). lock_url does it later.',
        ),
      remove: z.array(z.string()).optional().describe('New version only: paths to drop.'),
      replace: z.boolean().optional().describe('New version only: keep nothing but the files sent here.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'artifact publish',
      examples: [
        {
          run: `artifact publish --files '[{"path":"index.html","content":"<h1>Hello</h1>"}]'`,
          about: 'A page online at once',
        },
      ],
    },
    call: ({ name: artifact, baseVersion: base, remove, replace, password, ...rest }) =>
      artifact !== undefined && base !== undefined
        ? { method: 'POST', path: at(artifact, '/versions'), body: { ...rest, baseVersion: base, remove, replace } }
        : { method: 'POST', path: PATH, body: { ...rest, name: artifact, password } },
    summarize: published,
  }),
  mcpTool({
    name: 'look_at_artifact',
    title: 'See an artifact in a browser',
    description:
      'Opens an artifact in a real browser, on a desktop and on a phone in dark, and answers what went wrong (script errors, blocked or missing files, a page too wide for a phone) with a picture of each. Use it after publishing and before you give the user the URL. It sees what a visitor with only the URL sees; pass `as` to see what someone invited does, buttons to write included. It borrows a machine slot for about ten seconds.',
    input: z.object({
      name,
      path: z.string().optional().describe('Another page of it, e.g. /about.'),
      as: z.string().optional().describe('"me" for the owner, or an id from list_artifact_people.'),
      from: z
        .number()
        .int()
        .optional()
        .describe('Start the pictures this many pixels down: for the rest of a long page.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'artifact look',
      examples: [{ run: 'artifact look <name>', about: 'What a visitor sees, and what broke' }],
    },
    call: ({ name: artifact, ...query }) => ({ method: 'POST', path: at(artifact, '/look'), query }),
    summarize: (l: {
      title: string
      version: number
      problems: { kind: string; text: string }[]
      pictures: Record<string, string>
      pageHeights: Record<string, number>
    }) =>
      [
        l.problems.length
          ? `"${l.title}" (version ${l.version}) opened with ${l.problems.length} ${l.problems.length === 1 ? 'problem' : 'problems'}:`
          : `"${l.title}" (version ${l.version}) opened with no errors. Look at the pictures before you call it done:`,
        ...l.problems.map((one) => `- ${one.kind}: ${one.text}`),
        `Desktop (the page is ${l.pageHeights.desktop} px tall, a picture shows 2000): ${l.pictures.desktop}`,
        `Phone, dark (${l.pageHeights.phone} px tall): ${l.pictures.phone}`,
      ].join('\n'),
    images: (l: { pictures: Record<string, string> }) => Object.values(l.pictures).map((url) => new URL(url).pathname),
  }),
  mcpTool({
    name: 'edit_artifact',
    title: 'Change part of an artifact',
    description:
      'Replaces exact pieces of text in one file of an artifact and publishes the result as one new version, without sending the whole page again. Each oldText must be in the file once (add surrounding text to make it unique, or set replaceAll); if one isn’t, nothing is published.',
    input: z.object({
      name,
      baseVersion,
      edits: z
        .array(
          z.object({
            oldText: z.string().describe('The text as it is in the file now.'),
            newText: z.string().describe('What takes its place; empty removes it.'),
            replaceAll: z.boolean().optional(),
          }),
        )
        .describe('Applied in order.'),
      path: z.string().optional().describe('The file (index.html by default).'),
      label,
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'artifact edit',
      examples: [
        {
          run: `artifact edit <name> --base-version 3 --edits '[{"oldText":"Draft","newText":"Final"}]'`,
          about: 'One word changed',
        },
      ],
    },
    call: ({ name: artifact, ...rest }) => ({ method: 'POST', path: at(artifact, '/edits'), body: rest }),
    summarize: (a: Edited) =>
      [published(a), ...a.snippets.map((snippet) => numbered(snippet.text, snippet.startLine))].join('\n\n'),
  }),
  mcpTool({
    name: 'read_artifact',
    title: 'Read an artifact’s file',
    description:
      'The source of one file of an artifact, with the version it is from: read it before you change an artifact you didn’t just publish. Long files come in parts (offset, limit). get_artifact lists its files.',
    input: z.object({
      name,
      path: z.string().optional().describe('The file (index.html by default).'),
      version: z.number().int().min(1).optional().describe('An earlier version (the live one by default).'),
      offset: z.number().int().min(1).optional().describe('The first line to read.'),
      limit: z.number().int().min(1).optional().describe('At most this many lines.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'artifact read', examples: [{ run: 'artifact read <name>', about: 'Its page’s source' }] },
    call: ({ name: artifact, ...query }) => ({ path: at(artifact, '/file'), query }),
    summarize: (f: z.infer<(typeof routes.read)['responses'][200]['content']['application/hal+json']['schema']>) =>
      [
        `${f.path} of ${f.name}, version ${f.version}${f.version === f.liveVersion ? ' (live: send it as baseVersion)' : ` (the live one is ${f.liveVersion})`}, ${f.bytes} bytes${f.encoding === 'base64' ? ', as base64' : ''}${f.nextOffset ? `. Read on with offset ${f.nextOffset} (${f.totalLines} lines)` : ''}:`,
        f.content,
      ].join('\n'),
  }),
  mcpTool({
    name: 'get_artifact',
    title: 'An artifact',
    description: 'Its URL, live version, files and warnings, without the files’ content.',
    input: z.object({ name }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'artifact view', examples: [{ run: 'artifact view <name>', about: 'Its URL, version and files' }] },
    call: ({ name: artifact }) => ({ path: at(artifact) }),
    summarize: (a: Published) =>
      [
        line(a),
        ...a.files.map((file) => `- ${file.path} (${file.bytes} bytes)`),
        ...a.warnings.map((one) => `! ${one}`),
      ].join('\n'),
  }),
  mcpTool({
    name: 'list_artifacts',
    title: 'Artifacts',
    description: 'Your artifacts with their titles, versions and URLs, the newest first.',
    input: z.object({
      limit: z.number().int().min(1).max(100).optional().describe('At most this many (default 50).'),
      cursor: z.string().optional().describe('Where the next page starts.'),
    }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'artifact list', examples: [{ run: 'artifact list', about: 'Everything published' }] },
    call: (query) => ({ path: PATH, query }),
    summarize: (page: { _embedded: { artifacts: Artifact[] } }) =>
      page._embedded.artifacts.map(line).join('\n') || 'No artifacts yet. publish_artifact makes one.',
  }),
  mcpTool({
    name: 'list_artifact_versions',
    title: 'An artifact’s versions',
    description: 'Every version kept of an artifact, with what changed and when. restore_artifact goes back to one.',
    input: z.object({ name }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: {
      name: 'artifact versions',
      examples: [{ run: 'artifact versions <name>', about: 'What changed, and when' }],
    },
    call: ({ name: artifact }) => ({ path: at(artifact, '/versions') }),
    summarize: (r: { versions: { version: number; live: boolean; label: string | null; createdAt: string }[] }) =>
      r.versions
        .map(
          (v) => `${v.version}${v.live ? ' (live)' : ''}, ${v.createdAt.slice(0, 16)}${v.label ? `, ${v.label}` : ''}`,
        )
        .join('\n'),
  }),
  mcpTool({
    name: 'restore_artifact',
    title: 'Go back to an earlier version',
    description:
      'Publishes an earlier version’s files again as a new version, at the same URL. Nothing published since is lost.',
    input: z.object({ name, baseVersion, version: z.number().int().min(1).describe('The version to go back to.') }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'artifact restore',
      examples: [{ run: 'artifact restore <name> --base-version 5 --version 3', about: 'Back to version 3' }],
    },
    call: ({ name: artifact, ...rest }) => ({ method: 'POST', path: at(artifact, '/restore'), body: rest }),
    summarize: published,
  }),
  mcpTool({
    name: 'delete_artifact',
    title: 'Delete an artifact',
    description:
      'Deletes an artifact with every version, its database and its people, for good; its URL stops working. Only when the user asks.',
    input: z.object({ name }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: { name: 'artifact delete', examples: [{ run: 'artifact delete <name> --yes', about: 'Delete it for good' }] },
    call: ({ name: artifact }) => ({ method: 'DELETE', path: at(artifact) }),
    summarize: () => 'Deleted: its URL answers 404 now.',
  }),
  mcpTool({
    name: 'upload_artifact',
    title: 'Publish a folder',
    description:
      'For a page whose files are on the computer you or the user work on (a built site, pictures, a big dataset): answers one command that publishes a folder with an index.html at its top, with no key. Run it where the folder is; run it again after a change, for an hour. For a page you are writing yourself, publish_artifact.',
    input: z.object({
      name: z.string().optional().describe('An artifact of yours to publish to, or a name for a new one.'),
      title: z.string().optional().describe('Default: the page’s <title>.'),
    }),
    annotations: { openWorldHint: false },
    cli: {
      name: 'artifact upload',
      examples: [{ run: 'artifact upload', about: 'A link and the command that uses it' }],
    },
    call: (body) => ({ method: 'POST', path: UPLOADS_PATH, body }),
    summarize: (upload: { send: string; expiresAt: string }) =>
      `Run this where the folder is (it works until ${upload.expiresAt.slice(11, 16)} UTC and prints the URL):\n${upload.send}`,
  }),
  mcpTool({
    name: 'invite_to_artifact',
    title: 'Invite someone to an artifact',
    description:
      'Lets a person write to an artifact’s database, under a name: answers their personal link, shown once, which works on all their devices until they are taken off. Give it to the user to send. Anyone with the plain URL can already look.',
    input: z.object({
      artifact: name,
      name: z.string().describe('What the page calls them, e.g. Ana.'),
      level: z.enum(['write', 'admin']).optional().describe('write (the default), or admin for a co-owner.'),
    }),
    annotations: { openWorldHint: false },
    cli: { name: 'artifact invite', examples: [{ run: 'artifact invite team-lunch --name Ana', about: 'Her link' }] },
    call: ({ artifact, ...rest }) => ({ method: 'POST', path: at(artifact, '/people'), body: rest }),
    summarize: (p: Invited) => `${p.name}’s link (only for them, shown once): ${p.link}`,
  }),
  mcpTool({
    name: 'artifact_link',
    title: 'A personal link',
    description:
      'A new personal link, for the user themselves (the default: it opens their artifact as its owner, so they can write and tidy up in it) or for someone invited who lost theirs.',
    input: z.object({
      artifact: name,
      person: z.string().optional().describe('Their id from list_artifact_people; leave out for the user.'),
      endOthers: z.boolean().optional().describe('Also stop every link they had, when one got into the wrong hands.'),
    }),
    annotations: { openWorldHint: false },
    cli: { name: 'artifact link', examples: [{ run: 'artifact link team-lunch', about: 'Open it as its owner' }] },
    call: ({ artifact, person, endOthers }) => ({
      method: 'POST',
      path: at(artifact, `/people/${encodeURIComponent(person ?? 'me')}/links`),
      body: endOthers === undefined ? {} : { endOthers },
    }),
    summarize: (p: Invited) =>
      `${p.owner ? 'The owner’s link, for the user alone' : `${p.name}’s link, only for them`} (shown once): ${p.link}`,
  }),
  mcpTool({
    name: 'list_artifact_people',
    title: 'The people of an artifact',
    description: 'Who was invited, their ids in its data, and when each last opened it.',
    input: z.object({ artifact: name }),
    annotations: { readOnlyHint: true, openWorldHint: false },
    cli: { name: 'artifact people', examples: [{ run: 'artifact people team-lunch', about: 'Who is invited' }] },
    call: ({ artifact }) => ({ path: at(artifact, '/people') }),
    summarize: (r: { people: Omit<Invited, 'link'>[] }) =>
      r.people
        .map(
          (p) =>
            `${p.id}, ${p.name}, ${p.owner ? 'owner' : p.level}, ${p.seenAt ? `last seen ${p.seenAt.slice(0, 16)}` : 'not opened yet'}`,
        )
        .join('\n'),
  }),
  mcpTool({
    name: 'change_artifact_person',
    title: 'Rename someone on an artifact',
    description:
      'Changes what the page calls someone, or whether they are a co-owner; their links go on working. The user is called "Owner" on the page until you give them a name here.',
    input: z.object({
      artifact: name,
      person: z.string().optional().describe('Their id from list_artifact_people; leave out for the user.'),
      name: z.string().optional().describe('The new name.'),
      level: z.enum(['write', 'admin']).optional().describe('admin for a co-owner.'),
    }),
    annotations: { idempotentHint: true, openWorldHint: false },
    cli: {
      name: 'artifact rename-person',
      examples: [{ run: 'artifact rename-person team-lunch --name Nour', about: 'What it calls you' }],
    },
    call: ({ artifact, person, ...change }) => ({
      method: 'PATCH',
      path: at(artifact, `/people/${encodeURIComponent(person ?? 'me')}`),
      body: change,
    }),
    summarize: (p: Omit<Invited, 'link'>) => `${p.id} is ${p.name}, ${p.owner ? 'the owner' : p.level}.`,
  }),
  mcpTool({
    name: 'remove_from_artifact',
    title: 'Take someone off an artifact',
    description: 'Stops a person’s links at once. What they wrote stays, under their name.',
    input: z.object({ artifact: name, person: z.string().describe('Their id from list_artifact_people.') }),
    annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    cli: {
      name: 'artifact uninvite',
      examples: [{ run: 'artifact uninvite team-lunch --person <id> --yes', about: 'Stop their links' }],
    },
    call: ({ artifact, person }) => ({ method: 'DELETE', path: at(artifact, `/people/${encodeURIComponent(person)}`) }),
    summarize: () => 'Taken off: their links don’t work any more.',
  }),
]
