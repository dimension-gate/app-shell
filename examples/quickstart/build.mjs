// 零依赖构建：清空 dist/ 后把静态页面复制过去。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
const dist = path.join(root, 'dist')

fs.rmSync(dist, { recursive: true, force: true })
fs.mkdirSync(dist, { recursive: true })
fs.copyFileSync(path.join(root, 'index.html'), path.join(dist, 'index.html'))

console.log('Built dist/index.html')
