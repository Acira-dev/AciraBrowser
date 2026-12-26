import { t } from "../../i18n";
import type { AccountView } from "../../runtime/account";
import type { SyncView } from "../../runtime/sync";
import { isFirstChoicePending } from "../account/firstSyncFlow";
import { agoText } from "../account/syncFlow";

/** Why a person cannot sign in from this window right now, or null when they can. The row stays and says this one line (it never disappears without a word). */
export function signInBlocked(view: AccountView, privateWindow = false): string | null {
  if (privateWindow) return t("profiles.account.why.private");
  if (view.problem === "storage") return t("profiles.account.why.storage");
  if (view.problem === "offline" && !view.signedIn) return t("profiles.account.why.offline");
  return null;
}

/** What the signed-in account is doing, in a few words: "Synced 2 minutes ago", "Syncing…", "Sync is off". */
export function syncWords(view: AccountView, sync: SyncView, now: number): string {
  if (view.keyless && view.available) return t("profiles.account.syncNeedsPassword");
  if (sync.needsPass || view.keyless) return t("profiles.account.syncForInsiders");
  if (!sync.available) return t("profiles.account.signedIn");
  if (!sync.on || isFirstChoicePending(sync)) return t("profiles.account.syncOff");
  if (sync.running) return t("profiles.account.syncing");
  if (sync.lastSyncAt) return t("profiles.account.synced", { when: agoText(sync.lastSyncAt, now) });
  return t("profiles.account.syncing");
}
