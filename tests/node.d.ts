/** The few pieces of Node the tests use, declared here so the project needs no extra types package. */
declare module "node:test" {
  type Fn = (t: { diagnostic(message: string): void }) => void | Promise<void>
  export function test(name: string, fn: Fn): void
  export function describe(name: string, fn: () => void): void
  export function beforeEach(fn: () => void | Promise<void>): void
}
declare module "node:assert/strict" {
  type Assert = {
    (value: unknown, message?: string): asserts value
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T
    notEqual(actual: unknown, expected: unknown, message?: string): void
    deepEqual(actual: unknown, expected: unknown, message?: string): void
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void
    match(value: string, re: RegExp, message?: string): void
    doesNotMatch(value: string, re: RegExp, message?: string): void
    throws(fn: () => unknown, expected?: RegExp, message?: string): void
    rejects(promise: Promise<unknown> | (() => Promise<unknown>), expected?: RegExp, message?: string): Promise<void>
    fail(message?: string): never
  }
  const assert: Assert
  export default assert
}
declare module "node:fs" {
  export function readFileSync(path: string, encoding: "utf8"): string
  export function readdirSync(path: string): string[]
  export function writeFileSync(path: string, data: string | Uint8Array): void
  export function mkdirSync(path: string, options: { recursive: boolean }): void
}
declare module "fake-indexeddb/auto" {}
declare const process: { cwd(): string; argv: string[]; env: Record<string, string | undefined> }
