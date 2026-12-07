import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import type { SecureKeyValueStore } from "../storage/secure-vault";

/** Keychain items are readable after first unlock (background sync) and never migrate to another device. */
const OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export const expoSecureStore: SecureKeyValueStore = {
  getItem: (key) => SecureStore.getItemAsync(key, OPTIONS),
  setItem: (key, value) => SecureStore.setItemAsync(key, value, OPTIONS),
  deleteItem: (key) => SecureStore.deleteItemAsync(key, OPTIONS),
};

export const secureRandomBytes = (count: number): Promise<Uint8Array> => Crypto.getRandomBytesAsync(count);
