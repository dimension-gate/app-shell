import { copyFile, mkdir } from 'node:fs/promises'

const output = process.argv[2]
if (output !== 'dist' && output !== 'dist-shell') {
  throw new Error('Usage: node build.mjs <dist|dist-shell>')
}

const dir = new URL(`./${output}/`, import.meta.url)
await mkdir(dir, { recursive: true })
await copyFile(new URL('./index.html', import.meta.url), new URL('index.html', dir))
console.log(`Built ${output}/index.html`)
