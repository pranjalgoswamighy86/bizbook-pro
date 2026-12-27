const { spawnSync } = require('child_process')

// Windows sandboxes may deny Turbopack's junction creation. Webpack avoids
// that requirement while Linux deployments retain Next.js's default builder.
const args = [require.resolve('next/dist/bin/next'), 'build']
if (process.platform === 'win32') args.push('--webpack')
const result = spawnSync(process.execPath, args, { stdio: 'inherit', env: process.env })
if (result.error) console.error(result.error)
process.exit(result.status ?? 1)
