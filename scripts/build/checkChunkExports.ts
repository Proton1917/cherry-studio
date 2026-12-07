import { posix } from 'node:path'

import { Linter, type Rule, type Scope } from 'eslint'
import type { Plugin } from 'vite'

type Identifier = Scope.Reference['identifier']
type BareNode<T = Rule.Node> = T extends Rule.Node ? Omit<T, 'parent'> : never

function propertyName(key: BareNode, computed: boolean): string | undefined {
  if (key.type === 'Identifier' && !computed) return key.name
  if (key.type === 'Literal' && typeof key.value === 'string') return key.value
  if (key.type === 'TemplateLiteral' && key.expressions.length === 0) return key.quasis[0]?.value.cooked ?? undefined
  return undefined
}

function isGlobal(reference: Scope.Reference): boolean {
  return reference.resolved?.scope.type === 'global' && reference.resolved.defs.length === 0
}

function inspectChunk(linter: Linter, fileName: string, code: string) {
  const parseError = linter
    .verify(code, { languageOptions: { sourceType: 'commonjs' }, linterOptions: { noInlineConfig: true } })
    .find((message) => message.fatal)
  if (parseError) throw new Error(`${fileName}:${parseError.line}:${parseError.column}: ${parseError.message}`)

  const references = new Map<Identifier, Scope.Reference>()
  for (const scope of linter.getSourceCode().scopeManager.scopes) {
    for (const reference of scope.references) references.set(reference.identifier, reference)
  }

  const dependencies = new Map<Scope.Variable, string>()
  for (const reference of references.values()) {
    const identifier = reference.identifier as Identifier & { parent: Rule.Node }
    if (identifier.name !== 'require' || !isGlobal(reference)) continue
    const call = identifier.parent
    if (call.type !== 'CallExpression' || call.callee !== identifier) continue
    const declaration = call.parent
    const argument = call.arguments[0]
    if (declaration.type !== 'VariableDeclarator' || declaration.id.type !== 'Identifier' || !argument) continue
    const target = propertyName(argument, true)
    if (!target?.startsWith('./')) continue
    const binding = references.get(declaration.id)?.resolved
    if (!binding || binding.references.some((reference) => reference.isWrite() && !reference.init)) continue
    dependencies.set(binding, posix.join(posix.dirname(fileName), target))
  }

  const exports = new Set<string>()
  const reads = new Map<string, Set<string>>()
  for (const reference of references.values()) {
    const identifier = reference.identifier as Identifier & { parent: Rule.Node }
    const parent = identifier.parent
    const dependency = reference.resolved && dependencies.get(reference.resolved)

    if (dependency && parent.type === 'MemberExpression' && parent.object === identifier) {
      const usage = parent.parent
      if (usage.type === 'AssignmentExpression' && usage.left === parent && usage.operator === '=') continue
      if (usage.type === 'UnaryExpression' && usage.operator === 'delete') continue
      const name = propertyName(parent.property, parent.computed)
      if (name === undefined) continue
      const names = reads.get(dependency) ?? new Set<string>()
      names.add(name)
      reads.set(dependency, names)
    }

    if (!isGlobal(reference)) continue
    const target =
      identifier.name === 'exports'
        ? identifier
        : identifier.name === 'module' &&
            parent.type === 'MemberExpression' &&
            parent.object === identifier &&
            propertyName(parent.property, parent.computed) === 'exports'
          ? parent
          : undefined
    if (!target) continue
    const exportUse = target.parent
    if (
      exportUse.type === 'MemberExpression' &&
      exportUse.object === target &&
      exportUse.parent.type === 'AssignmentExpression' &&
      exportUse.parent.left === exportUse &&
      exportUse.parent.operator === '='
    ) {
      const name = propertyName(exportUse.property, exportUse.computed)
      if (name !== undefined) exports.add(name)
    }
    if (
      exportUse.type === 'CallExpression' &&
      exportUse.arguments[0] === target &&
      exportUse.callee.type === 'MemberExpression' &&
      exportUse.callee.object.type === 'Identifier' &&
      exportUse.callee.object.name === 'Object' &&
      propertyName(exportUse.callee.property, exportUse.callee.computed) === 'defineProperty'
    ) {
      const object = references.get(exportUse.callee.object)
      const key = exportUse.arguments[1]
      const name = object && isGlobal(object) && key ? propertyName(key, true) : undefined
      if (name !== undefined) exports.add(name)
    }
  }
  return { exports, reads }
}

/**
 * Fails the build when a chunk reads a binding its target chunk never exports.
 *
 * Rolldown can merge a re-export-only facade chunk into a real one and emit only the
 * facade's exports, so the importer resolves `undefined` at runtime with no build error.
 * That shipped a dead OpenAI provider in 2.0.6.
 */
export function chunkExportGuardPlugin(): Plugin {
  return {
    name: 'cherry-chunk-export-guard',
    generateBundle(options, bundle) {
      if (options.format !== 'cjs') return

      const linter = new Linter()
      const chunks = new Map<string, ReturnType<typeof inspectChunk>>()
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type === 'chunk') chunks.set(fileName, inspectChunk(linter, fileName, output.code))
      }

      const broken: string[] = []
      for (const [fileName, { reads }] of chunks) {
        for (const [dependency, members] of reads) {
          for (const member of members) {
            if (!chunks.get(dependency)?.exports.has(member)) {
              broken.push(`${fileName} reads "${member}" from ${dependency}, which does not export it`)
            }
          }
        }
      }

      if (broken.length) this.error(`Broken cross-chunk imports:\n  ${broken.join('\n  ')}`)
    }
  }
}
