// The OS-keychain adapter SettingsStore uses to encrypt provider keys. Kept in its own module so
// settings.ts has no Electron import and node:test can drive the store with a fake keychain.

import { safeStorage } from "electron";
import type { KeyEncryption } from "./settings";

export const safeStorageKeyEncryption: KeyEncryption = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptStringAsync(plain),
  decrypt: async (encrypted) => (await safeStorage.decryptStringAsync(encrypted)).result,
};
