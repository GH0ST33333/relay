/** The one place the real browser is plugged in. The page asks for a vault and never sees infra/. */
import { browserPlatform } from "../infra/platform"
import { Vault } from "./vault"

export const createVault = () => new Vault(browserPlatform)
export const storageInfo = () => browserPlatform.storage()
