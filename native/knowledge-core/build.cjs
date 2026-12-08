const { execFileSync } = require('node:child_process')
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const sourceFiles = [
  __filename,
  ...[
    'Cargo.toml',
    'Cargo.lock',
    'build.rs',
    'src/lib.rs',
    'src/tokenx.rs',
    'src/token_limit.rs',
    'src/ranking.rs'
  ].map((name) => path.join(__dirname, name))
]

function resolveCargoTarget(platform, arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  if (platform === 'win32') return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'
  throw new Error(`Unsupported knowledge-core addon target: ${platform}-${arch}`)
}

function resolveCompiledLibraryName(platform) {
  if (platform === 'darwin') return 'libneutron_knowledge_core.dylib'
  if (platform === 'win32') return 'neutron_knowledge_core.dll'
  return 'libneutron_knowledge_core.so'
}

function buildKnowledgeCore({ platform = process.platform, arch = process.arch } = {}) {
  if (platform !== process.platform) throw new Error('knowledge-core addon requires a matching build host')
  if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
    throw new Error(`Unsupported knowledge-core addon target: ${platform}-${arch}`)
  }
  const directory = path.join(root, 'resources/binaries', `${platform}-${arch}`)
  const destination = path.join(directory, 'knowledge-core.node')
  if (
    existsSync(destination) &&
    sourceFiles.every((file) => existsSync(file) && statSync(file).mtimeMs < statSync(destination).mtimeMs)
  ) {
    return destination
  }

  const rustTarget = resolveCargoTarget(platform, arch)
  mkdirSync(directory, { recursive: true })
  const temporary = mkdtempSync(path.join(directory, '.knowledge-core-'))
  const output = path.join(temporary, 'knowledge-core.node')
  try {
    execFileSync('cargo', ['build', '--release', '--target', rustTarget], {
      cwd: __dirname,
      stdio: 'inherit'
    })
    const builtLib = path.join(__dirname, 'target', rustTarget, 'release', resolveCompiledLibraryName(platform))
    copyFileSync(builtLib, output)
    renameSync(output, destination)
    return destination
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

module.exports = { buildKnowledgeCore, sourceFiles }
if (require.main === module) {
  buildKnowledgeCore({ arch: process.argv[2] ?? process.arch })
}
