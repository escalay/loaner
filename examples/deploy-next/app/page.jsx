// Rendered on each request, so the page shows the server is running, not a file built once
export const dynamic = 'force-dynamic'

export default function Home() {
  return <h1>Hello from Next.js on Loaner, at {new Date().toISOString()}</h1>
}
