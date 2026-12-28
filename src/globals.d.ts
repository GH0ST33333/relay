declare module "*.md" {
  const text: string
  export default text
}

/** Filled in by tools/build.mjs and tools/test.mjs. */
declare const __RELAY_BUILD__: string
declare const __RELAY_VAULT_ORIGIN__: string
