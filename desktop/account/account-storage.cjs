'use strict';
// Launch plan, optional accounts: the protected storage the account files use. NO PROTECTED STORAGE, NO ACCOUNT: the refresh token and the data key are never written without the operating system's
// protection, and on Linux the two backends that protect nothing are refused exactly as desktop/browser-services/session-cookie-restore.cjs refuses them for website sessions: `basic_text` (a fixed,
// public key) and `unknown` (no keyring was found). It is a thin layer over the shared {available, wrap, unwrap} of desktop/passwords/vault.cjs (safeStorageKeys), which is NOT changed: the vault and
// the contributor key keep their own rules; only the account code asks this stricter question.
// A scripted run (a throwaway profile named by ACIRA_BROWSER_TEST_DATA) may say ACIRA_TEST_PASSWORD_STORE=basic_text (or unknown) to be told it is on Linux with no keyring, like the cookie restore.

const WEAK_BACKENDS = ['basic_text', 'unknown'];

/** Whether the protection is real: Electron says it can encrypt and, on Linux, the chosen backend is a keyring. Any error is "no". */
function protectedStorage({ safeStorage, platform = process.platform, env = process.env }) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false;
    const forced = env.ACIRA_BROWSER_TEST_DATA ? env.ACIRA_TEST_PASSWORD_STORE : undefined;
    if (WEAK_BACKENDS.includes(forced)) return false;
    return !(platform === 'linux' && WEAK_BACKENDS.includes(safeStorage.getSelectedStorageBackend?.()));
  } catch { return false; }
}

/** `{available(), wrap(buffer), unwrap(blob)}` for the account store. `shared` is passwords/vault.cjs safeStorageKeys(safeStorage); `available` is the stricter question above, asked every time. */
function accountKeys({ shared, safeStorage, platform = process.platform, env = process.env }) {
  return { available: () => protectedStorage({ safeStorage, platform, env }), wrap: (buffer) => shared.wrap(buffer), unwrap: (blob) => shared.unwrap(blob) };
}

module.exports = { accountKeys, protectedStorage, WEAK_BACKENDS };
