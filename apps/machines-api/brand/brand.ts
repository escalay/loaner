// One brand on every surface. Edit it or icon.svg, then `npx @escalay/kit brand` renders src/brand.gen.ts again.
import { defineBrand } from '../src/kit/brand/index.js'

export default defineBrand({
  name: 'machines-api',
  title: 'Machines API',
  description: 'Machines API, an agent-ready API.',
  accent: '#2563eb',
})
