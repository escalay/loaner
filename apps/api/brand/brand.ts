// One brand on every surface. Edit it or icon.svg, then `npx @escalay/kit brand` renders src/brand.gen.ts again.
import { defineBrand } from '../src/kit/brand/index.js'

export default defineBrand({
  name: 'loaner',
  title: 'Loaner',
  description: 'Linux machines lent to agents: run long commands, follow their output, reach their servers.',
  accent: '#2f6b4a',
})
