/**
 * Contract for the main-build chunk guard: reading a member the target chunk never
 * exports must fail the build, and both real export forms rolldown emits must pass.
 *
 */
import { describe, expect, it } from 'vitest'

import { chunkExportGuardPlugin } from '../build/checkChunkExports'

const FACADE = `const require_target = require("./target.js");
exports.createOpenAI = require_target.createOpenAI;`

/** What rolldown emitted for the merged facade chunk: only an unrelated `default`. */
const TARGET_WITHOUT_EXPORT = `const require_main = require("./main.js");
Object.defineProperty(exports, "default", {
	enumerable: true,
	get: function() {
		return require_main.require_token_util();
	}
});`

const run = (bundle: Record<string, string>) => {
  const plugin = chunkExportGuardPlugin()
  const hook = plugin.generateBundle as (
    this: { error: (message: string) => never },
    options: unknown,
    bundle: unknown
  ) => void
  hook.call(
    {
      error: (message) => {
        throw new Error(message)
      }
    },
    { format: 'cjs' },
    Object.fromEntries(Object.entries(bundle).map(([fileName, code]) => [fileName, { type: 'chunk', code }]))
  )
}

describe('chunkExportGuardPlugin', () => {
  it('fails when a chunk reads a member its target never exports', () => {
    expect(() => run({ 'facade.js': FACADE, 'target.js': TARGET_WITHOUT_EXPORT })).toThrow(
      'facade.js reads "createOpenAI" from target.js, which does not export it'
    )
  })

  it('passes when the target assigns the member onto exports', () => {
    expect(() =>
      run({ 'facade.js': FACADE, 'target.js': 'function createOpenAI() {}\nexports.createOpenAI = createOpenAI;' })
    ).not.toThrow()
  })

  it('passes when the target defines the member as an exports getter', () => {
    expect(() =>
      run({
        'facade.js': FACADE,
        'target.js': 'Object.defineProperty(exports, "createOpenAI", { get: function() { return null; } });'
      })
    ).not.toThrow()
  })

  it('checks cross-chunk reads in a compressed mixed declaration', () => {
    expect(() =>
      run({
        'facade.js': 'const e=require(`./target.js`),t={ready:true};exports.ready=t.ready,exports.run=e.run;',
        'target.js': 'Object.defineProperty(exports,`default`,{enumerable:!0,get:function(){return 1}});'
      })
    ).toThrow('facade.js reads "run" from target.js, which does not export it')
  })

  it('accepts compressed getters and follows lexical bindings through nested functions', () => {
    expect(() =>
      run({
        'facade.js':
          'const e=require(`./target.js`);exports.run=()=>e[`run`];function f(e){return e.local}function g(require){const e=require(`./other.js`);return e.local}',
        'target.js': 'Object.defineProperty(exports,`run`,{enumerable:!0,get:function(){return 1}});'
      })
    ).not.toThrow()
  })

  it('ignores a shadowed exports object and a shadowed defineProperty function', () => {
    expect(() =>
      run({
        'facade.js': 'let t=require(`./target.js`);exports.run=t.run;',
        'target.js': 'function f(exports){exports.run=1}function g(Object){Object.defineProperty(exports,`run`,{})}'
      })
    ).toThrow('facade.js reads "run" from target.js, which does not export it')
  })
})
