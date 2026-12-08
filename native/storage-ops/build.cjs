const { execFileSync } = require('node:child_process')
const { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '../..')
const sourceFiles = [
  __filename,
  ...['Cargo.toml', 'Cargo.lock', 'build.rs', 'src/lib.rs', 'src/cursor.rs', 'src/snippet.rs', 'src/search.rs'].map(
    (name) => path.join(__dirname, name)
  )
]

function resolveCargoTarget(platform, arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  if (platform === 'win32') return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc'
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu'
  throw new Error(`Unsupported storage-ops addon target: ${platform}-${arch}`)
}

function resolveCompiledLibraryName(platform) {
  if (platform === 'darwin') return 'libneutron_storage_ops.dylib'
  if (platform === 'win32') return 'neutron_storage_ops.dll'
  return 'libneutron_storage_ops.so'
}

function buildStorageOps({ platform = process.platform, arch = process.arch } = {}) {
  if (platform !== process.platform) throw new Error('storage-ops addon requires a matching build host')
  if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
    throw new Error(`Unsupported storage-ops addon target: ${platform}-${arch}`)
  }
  const directory = path.join(root, 'resources/binaries', `${platform}-${arch}`)
  const destination = path.join(directory, 'storage-ops.node')
  if (
    existsSync(destination) &&
    sourceFiles.every((file) => existsSync(file) && statSync(file).mtimeMs < statSync(destination).mtimeMs)
  ) {
    return destination
  }

  const rustTarget = resolveCargoTarget(platform, arch)
  mkdirSync(directory, { recursive: true })
  const temporary = mkdtempSync(path.join(directory, '.storage-ops-'))
  const output = path.join(temporary, 'storage-ops.node')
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

module.exports = { buildStorageOps, sourceFiles }
if (require.main === module) {
  buildStorageOps({ arch: process.argv[2] ?? process.arch })
}
