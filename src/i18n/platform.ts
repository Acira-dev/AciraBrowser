/** "This PC" is the Mac, in every language that says so (the English "this PC" is turned in every message below; the others only here, since "PC" may stand for another computer elsewhere). */
const macWording = new Set(['setup.import.found', 'setup.ready.recordDetail', 'usage.sent.uninstall', 'pw.vault.unavailable', 'tor.vault.unavailable', 'workspaces.securedUnavailable',
  'extensionmanager.loadAnExtensionYouAre', 'extensionmanager.itCannotOpenFilesOn', 'extensionmanager.itCanOpenFilesOn', 'extensionmanager.fileAccessHint', 'ext.reviewDetail', 'ext.noFiles', 'ext.devHelp']);
const pcIsMac = (text: string) => text.replace(/(?<!\{)\bPC\b(?!\})/g, 'Mac').replace(/(?<!\p{L})ПК(?!\p{L})/gu, 'Mac');
/** A profile goes to another computer, which may be a PC or a Mac: only Japanese wrote "別のPC". */
const otherComputer = new Set(['transfer.menu', 'transfer.choice.title', 'transfer.code.path', 'transfer.receive.hint']);
/** Messages whose only platform word is the OS name. Every language writes it "Windows", so a Mac says macOS and Linux says Linux in the same sentence. */
const osNameMessages = new Set(['language.system', 'browsersettings.animationSystemOff', 'privacy.passkeysDetail', 'vpn.control.protonApp',
  // Beta 15: the agent's lines about who keeps its keys and pictures, who is asked, and who did not confirm that a program closed
  'pn.replay.PrivacySection.recordRunsSoYouCan', 'pn.replay.PrivacySection.recordRunsSoYouCanAi', 'pn.model.PresetConnect.keysStayOnThisComputer', 'pn.model.PresetConnect.keysStayOnThisComputerAi',
  'pn.replay.ReplayView.waitingForWindows', 'say.notice.agent_tree_kill',
  // Passwords and setup: a Mac has its own `.mac` sentences there, picked where they are drawn; these are Linux's
  'pwp.waiting', 'pwp.exportCsvDetail', 'pwp.note.encrypted', 'passwords.saveAllPasswordsToA', 'passwords.seeCopyEditOrDelete', 'setup.look.line1', 'setup.default.line2']);
/** Sentences no swap can turn (a Mac has no PIN, "winget" is a Windows installer, the firewall asks another question): the catalogs hold the whole sentence for a Mac (`<id>.mac`) and for
 *  Linux (`<id>.linux`). The lookups (index.ts, main.ts) take it here, so the places that draw the sentence need not know. Where a catalog has none, the message itself is read, with the swap below. */
const ownSentence = new Set(['pn.import.model.windowsAsksForYourPin', 'pn.import.model.confirmWithYourWindowsPin', 'pn.import.model.clickExportPasswordsAgainIn', 'pn.import.model.clickExportAndConfirmWith',
  'pn.run.StatusLine.thisSiteCanTBe', 'pn.replay.PrivacySection.bankingPaymentHealthAndOther', 'pn.phone.model.theFirstTimeWindowsAsks', 'pn.run.WorkLog.agentProcessesNotConfirmedClosed',
  'pn.vault.bitwardenmodel.installTheNativeBitwardenCli', 'pn.vault.bridgesmodel.needsTheNativeLpassExe',
  // (only Linux's own: "saved after Linux" says nothing)
  'pn.import.ImportWizard.passwordsFileSavedToYour', 'pn.import.ImportWizard.youAreProbablySignedOut']);
/** "Set up Windows Hello or a Windows password" helps nobody elsewhere: the catalogs already hold the sentence that is true on every system. */
const cannotCheck = new Set(['pw.gate.unavailable', 'gate.aciraCanTVerifyYou']);
/** The id a message is read by on this system: its own sentence there, or the message itself. */
export const systemId = (id: string, platform: string): string => cannotCheck.has(id) && (platform === 'darwin' || platform === 'linux') ? 'local.verificationUnavailable' : ownSentence.has(id) ? platform === 'darwin' ? `${id}.mac` : platform === 'linux' ? `${id}.linux` : id : id;

/** Keys written in Windows terms inside a sentence ("Ctrl+S", "Ctrl+Shift+E", "Alt+T") are Mac keys on a Mac: ⌘S, ⇧⌘E, ⌥T, in the Mac's
 * ⌥⇧⌘ order. Letters only: Ctrl+Tab is the Control key there too, and Option+digit is not the workspace key. German and French write the
 * keys as their keyboards label them ("Strg+Umschalt+E", "Ctrl+Maj+E"): the same keys. */
const writtenKey = /\b((?:Ctrl|Strg|Alt|Shift|Umschalt|Maj)(?:\+(?:Ctrl|Strg|Alt|Shift|Umschalt|Maj))*)\+([A-Z]\b|Space\b|\.(?![\w.]))/g;
const macModifier: Record<string, string> = { Ctrl: '⌘', Strg: '⌘', Alt: '⌥', Shift: '⇧', Umschalt: '⇧', Maj: '⇧' };
const macOrder = '⌥⇧⌘';
/** Any other "Alt" is the Option key on a Mac, in every language ("Alt+click", "Alt+Up", "Alt-Klick", "按住 Alt 点击" read Option), and
 * Alt+Enter is Option+Return there. Alt+digit is left alone: Option+digit is not the workspace key (import.desc.spaces says ⌃1–8). */
const optionKey = (text: string) => text.replace(/\bAlt\+Enter\b/g, 'Option+Return').replace(/\bAlt\b(?!\s*\+\s*\d)/g, 'Option');
/** The same conversion for text that is still written in English in the code (a Settings row's detail), for a Mac only. */
export const macKeys = (text: string) =>
  optionKey(text.replace(writtenKey, (_match, modifiers: string, key: string) =>
    [...new Set(modifiers.split('+').map((name) => macModifier[name]))].sort((a, b) => macOrder.indexOf(a) - macOrder.indexOf(b)).join('') + key));

const replaceAll = (text: string, pairs: readonly (readonly [string, string])[]) => pairs.reduce((out, [from, to]) => out.replaceAll(from, to), text);
/** "Windows Settings" in the thirteen catalogs, and what a Mac calls that place in the same sentence. */
const systemSettings = [
  ['Windows Settings', 'System Settings'], ['إعدادات Windows', 'إعدادات النظام'], ['Windows-Einstellungen', 'Systemeinstellungen'],
  ['Configuración de Windows', 'Ajustes del Sistema'], ['Paramètres de Windows', 'Réglages Système'], ['Windows सेटिंग', 'सिस्टम सेटिंग'],
  ['Impostazioni di Windows', 'Impostazioni di Sistema'], ['Windows の設定', 'システム設定'], ['Windows 설정', '시스템 설정'],
  ['Configurações do Windows', 'Configurações do Sistema'], ['configurações do Windows', 'configurações do Sistema'], ['настройках Windows', 'системных настройках'],
  ['Windows Ayarları', 'Sistem Ayarları'], [' Windows 设置', '系统设置'], ['Paramètres Windows', 'Réglages Système'], ['настроек Windows', 'системных настроек'], ['параметров Windows', 'системных настроек'],
] as const;
const settingsMessages = new Set(['tor.clock.detail', 'tor.err.clock.detail', 'setup.default.detailRequested', 'defaultbrowserrow.requestedDetail']);
/** The clause about keys with the Windows key in the Shortcuts note, in the thirteen catalogs, and the sentence without it. */
const withoutWindowsKey = [
  [', Esc and keys with the Windows key stay', ' and Esc stay'], [' والمفاتيح المصحوبة بمفتاح Windows', ''], [', Esc und Tasten mit der Windows-Taste bleiben', ' und Esc bleiben'],
  [', Esc y las teclas con la tecla Windows se reservan', ' y Esc se reservan'], [', Échap et les touches avec la touche Windows restent', ' et Échap restent'],
  [', Esc और Windows कुंजी वाले संयोजन सिस्टम के लिए रहते हैं', ' और Esc सिस्टम के लिए रहते हैं'], [', Esc e i tasti con il tasto Windows restano', ' ed Esc restano'],
  ['、Esc、および Windows キーを使うキーはシステム用に予約されています', '、Esc はシステム用に予約されています'], [', Esc 및 Windows 키를 사용하는 조합은 시스템에서 처리합니다', ' 및 Esc는 시스템에서 처리합니다'],
  [', Esc e teclas com a tecla Windows ficam', ' e Esc ficam'], [', Esc и сочетания с клавишей Windows остаются', ' и Esc остаются'], [', Esc ve Windows tuşu içeren birleşimler sistemde kalır', ' ve Esc sistemde kalır'],
  ['、Esc 以及带 Windows 键的组合键由系统保留', '和 Esc 由系统保留'],
] as const;

/** The toast after Delete file, setup's password hand-off, the passwords file's question and the agent's import, in the thirteen catalogs: written with the Windows word for the Recycle Bin, which a Mac calls the Trash (in
 * the Mac's own word for each language; German, French, Italian, Korean, Portuguese and Russian use the same word on both). Linux says
 * "Trash" in English and keeps the catalog's word in the others. */
const trashMessages = new Set(['dl.trashed', 'dl.noTrashMessage', 'handoff.trash', 'handoff.trashed', 'pw.dialog.trashTitle', 'pw.dialog.trashDetail', 'pw.dialog.trashConfirm',
  'pn.import.ImportSection.moveTheFileToThe', 'pn.import.ImportSection.aciraOffersToMoveThe', 'pn.import.ImportSection.theFileIsInThe', 'pn.import.ImportWizard.theExportFileIsIn', 'pn.import.ImportWizard.moveTheExportFileTo',
  'pn.import.model.whenTheImportIsDone', 'pn.import.model.theFileHoldsYourPasswords']);
const linuxTrash = [['Recycle Bin', 'Trash'], ['mpty the bin', 'mpty the Trash']] as const;
const macTrash = [
  ...linuxTrash, ['سلة المحذوفات', 'سلة المهملات'], ['Papelera de reciclaje', 'Papelera'], ['रीसायकल बिन', 'ट्रैश'], ['बिन खाली', 'ट्रैश खाली'],
  ['ごみ箱', 'ゴミ箱'], ['Geri Dönüşüm Kutusu’na', 'Çöp Sepeti’ne'], ['Geri Dönüşüm Kutusu’nda', 'Çöp Sepeti’nde'], ['Geri Dönüşüm Kutusu\'nda', 'Çöp Sepeti’nde'], ['Geri Dönüşüm Kutusu', 'Çöp Sepeti'], ['kutuyu boşaltın', 'sepeti boşaltın'], ['回收站', '废纸篓'],
] as const;

/** Native security names in the shared secured-workspace copy. Translate the catalog
 * before substituting parameters, so a workspace's own name is never rewritten. */
export function platformCatalogText(id: string, text: string, platform: string): string {
  if (trashMessages.has(id)) return platform === 'darwin' ? replaceAll(text, macTrash) : platform === 'linux' ? replaceAll(text, linuxTrash) : text;
  // 14.10 (real Linux): Settings > Languages offered "Same as Windows" there. The OS name in these messages is Linux's own, as a Mac's is macOS.
  // Beta 15: where Windows Hello asks for the person, Linux asks (its own password window), and the place the clock and the default browser are set is its System Settings.
  if (platform === 'linux') {
    if (settingsMessages.has(id)) return replaceAll(text, systemSettings);
    if (/^(?:pn|say|workspaces)\./.test(id) || id === 'vaultui.agentUnavailable') text = text.replace(/Windows[ -]Hello/g, 'Linux');
    return osNameMessages.has(id) || id.startsWith('workspaces.') ? text.replaceAll('Windows', 'Linux') : text;
  }
  if (platform !== 'darwin') return text;
  // The agent's own messages (the panel's pn.* and the card sentences say.*) were written on Windows: a Mac confirms a vault use with Touch ID (or the account password), its computer is a Mac, its key store the Keychain/macOS.
  // 14.10: Settings › Passwords' line about saved logins and cards in Acira tasks is the agent's too (it said "Your device sign-in (Windows Hello)" on a Mac).
  if (id.startsWith('pn.') || id.startsWith('say.') || id === 'vaultui.agentUnavailable') text = pcIsMac(text.replaceAll('Windows Hello', 'Touch ID').replaceAll('Windows-Hello', 'Touch-ID')).replaceAll('encrypted by Windows', 'encrypted by macOS');
  if (macWording.has(id)) text = pcIsMac(text);
  if (otherComputer.has(id)) text = text.replaceAll('別のPC', '別のコンピュータ');
  // A Tor window opens with Option+Cmd+N on a Mac (Option+Shift+N types a character), in every language: Alt+Shift+N, Alt+Umschalt+N, Alt+Maj+N.
  if (id === 'privacy.forAnonymityRatherThanA') text = text.replace(/Alt\+[^+()（）\s]+\+N/, '⌥⌘N');
  // The English copy calls the computer "this PC" (folders an extension is loaded from, files it cannot open, what setup found).
  text = macKeys(text.replaceAll('this PC', 'this Mac'));
  if (id.startsWith('workspaces.')) return text.replaceAll('Windows Hello', 'macOS').replaceAll('Windows', 'macOS');
  // The Nth workspace opens with Control+digit on a Mac (Option+digit types a character), in every language: ⌃1–8, as the toasts write it.
  if (id === 'import.desc.spaces') return text.replaceAll('Alt+1–8', '⌃1–8');
  // A Mac has no Windows key: its clause leaves the sentence, in every language.
  if (id === 'shortcuts.systemKeysNote') return replaceAll(text, withoutWindowsKey);
  // The key that clears a shortcut is Backspace on Windows; a Mac's is labelled delete (the ⌫ in its key caps), in every language.
  if (id === 'settingslede.shortcuts' || id === 'routinespage.shortcutPressAKeyCombination') return text.replace(/Backspace|Rücktaste|Retour arrière/g, 'Delete');
  // The Mac's own name for the place Windows calls Settings (the clock fix Tor asks for, the default browser), in every language.
  if (settingsMessages.has(id)) return replaceAll(text, systemSettings);
  return osNameMessages.has(id) ? text.replaceAll('Windows', 'macOS') : text;
}
