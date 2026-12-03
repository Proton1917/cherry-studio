import { execSync } from 'node:child_process'

if (process.env.VALIDATION_SKIP_WORKSPACE_BUILD !== 'true') {
  execSync(
    'pnpm --filter @cherrystudio/agent-runtime build && pnpm --filter @cherrystudio/remote-protocol build && pnpm --filter @cherrystudio/remote-transport build && pnpm --filter @cherrystudio/sandbox build',
    { stdio: 'inherit' }
  )
}
