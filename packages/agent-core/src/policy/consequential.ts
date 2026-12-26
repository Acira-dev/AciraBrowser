// SPDX-License-Identifier: AGPL-3.0-only
// R101 CLASSIFY (founder: "download, install ... test them all and fix them all"): the control kinds that were plain clicks and are not.
// Read from the CONTROL ONLY (its role and its own accessible name; never a host, never page prose). Each kind maps to an EXISTING class, so the
// default rows, the "consequential steps always ask" rule of a hostile page (dispatcher CONSEQUENTIAL_CLASSES) and the cards need no new class:
//   download  -> file_download   a file leaves the site for this computer (default row allows a plain file in the output folder; executables stay blocked)
//   upload    -> file_upload     a file FROM this computer goes to a site (private data leaving: always asks)
//   install   -> account_change  an extension / app / certificate / profile / installer changes what is set up on this computer or browser (locked ask)
//   member    -> account_change  adding / removing a person or changing a role / permission changes who can reach the account (locked ask)
//   connect   -> oauth_consent   connecting an app / account / integration, creating an API key or token: a standing grant to a third party (locked ask)
// The words are in the 13 shipped languages (en fr es de pt it ar zh ja ko ru tr hi). Every non-English list was written by Acira's builder and is NOT yet
// reviewed by a native speaker (docs/agent/KNOWN-LIMITS.md KL-21). Matching is the same whole-token / CJK-substring rule as the other lexicons (tokens.ts).
// A link to a PAGE (guide, listing, section) is a navigation, not one of these: only a control whose own action it is (a button, a submit, a link-styled
// control with no address) counts, and only with a short label (a long name is the title of something).

import type { ActionClass } from '../contracts'
import { compileEntries, matchEntries, type Identity } from './tokens'

export type ConsequentialKind = 'download' | 'install' | 'upload' | 'member' | 'role' | 'connect' | 'key'

const KIND_CLASS: Readonly<Record<ConsequentialKind, ActionClass>> = {
  download: 'file_download',
  upload: 'file_upload',
  install: 'account_change',
  member: 'account_change',
  role: 'account_change',
  connect: 'oauth_consent',
  key: 'oauth_consent',
}

const BASE_WORDS: Readonly<Record<'download' | 'install' | 'upload' | 'member' | 'connect', readonly string[]>> = {
  download: [
    'download', 'export', 'save as', 'save to computer', 'save file',
    'telecharger', 'exporter', 'enregistrer sous',
    'descargar', 'exportar', 'guardar como',
    'herunterladen', 'exportieren', 'speichern unter',
    'baixar', 'descarregar', 'salvar como', 'guardar como',
    'scarica', 'scaricare', 'esporta', 'esportare', 'salva con nome',
    'تنزيل', 'تحميل', 'تصدير', 'حفظ باسم', 'نزل', 'نزّل',
    '下载', '下載', '导出', '導出', '匯出', '另存为', '另存為',
    'ダウンロード', 'エクスポート', '名前を付けて保存',
    '다운로드', '내보내기', '다른 이름으로 저장',
    'скачать', 'экспорт', 'экспортировать', 'сохранить как',
    'indir', 'disa aktar', 'farkli kaydet',
    'डाउनलोड', 'निर्यात',
  ],
  upload: [
    'upload', 'upload file', 'upload files', 'attach', 'attach file', 'attach files', 'attach a file', 'import file', 'import files', 'import from computer', 'import from file', 'import csv',
    'televerser', 'importer un fichier', 'joindre', 'joindre un fichier', 'charger un fichier', 'envoyer un fichier',
    'subir', 'subir archivo', 'subir un archivo', 'adjuntar', 'adjuntar archivo', 'cargar archivo', 'importar archivo',
    'hochladen', 'datei hochladen', 'datei anhangen', 'anhangen', 'datei importieren',
    'carregar arquivo', 'fazer upload', 'enviar arquivo', 'anexar', 'anexar arquivo', 'importar arquivo',
    'carica', 'carica file', 'caricare', 'allega', 'allega file', 'importa file',
    'رفع', 'ارفع', 'رفع ملف', 'ارفاق', 'ارفاق ملف', 'استيراد ملف',
    '上传', '上傳', '添加附件', '導入文件', '导入文件',
    'アップロード', 'ファイルを添付', 'ファイルをインポート',
    '업로드', '파일 첨부', '파일 가져오기',
    'загрузить', 'загрузить файл', 'прикрепить', 'прикрепить файл', 'импортировать файл',
    'yukle', 'dosya yukle', 'dosya ekle', 'dosyayi ice aktar',
    'अपलोड', 'अपलोड करें', 'फ़ाइल अपलोड',
  ],
  install: [
    'install', 'install app', 'install extension', 'install update', 'install now', 'install certificate', 'install profile', 'install anyway', 'add to chrome', 'add to firefox', 'add to edge',
    'add to browser', 'add extension', 'add to opera', 'run installer', 'run setup', 'open installer', 'download and install', 'trust certificate', 'trust this certificate',
    'installer', 'installer l application', 'ajouter a chrome', 'ajouter a firefox', 'lancer l installation',
    'instalar', 'instalar aplicacion', 'anadir a chrome', 'agregar a chrome', 'anadir a firefox', 'ejecutar instalador',
    'installieren', 'jetzt installieren', 'zu chrome hinzufugen', 'zu firefox hinzufugen', 'installation starten',
    'instalar aplicativo', 'adicionar ao chrome', 'adicionar ao firefox', 'executar instalador',
    'installa', 'installare', 'installa app', 'aggiungi a chrome', 'aggiungi a firefox', 'esegui installazione',
    'تثبيت', 'ثبت', 'تثبيت التطبيق', 'تثبيت الاضافة', 'اضافة الى chrome',
    '安装', '安裝', '添加到chrome', '添加至chrome', '添加到浏览器',
    'インストール', 'chromeに追加', 'firefoxに追加', '拡張機能を追加',
    '설치', '설치하기', 'chrome에 추가',
    'установить', 'установка', 'добавить в chrome', 'запустить установщик',
    'kur', 'yukle ve kur', 'kurulumu baslat', 'chrome e ekle', 'eklentiyi kur',
    'इंस्टॉल', 'इंस्टॉल करें', 'क्रोम में जोड़ें',
  ],
  member: [
    'add member', 'add members', 'add user', 'add users', 'add people', 'add teammate', 'add collaborator', 'add collaborators', 'add admin', 'add owner', 'add to team', 'make admin', 'make owner',
    'change role', 'change permissions', 'change permission', 'edit permissions', 'update permissions', 'set permissions', 'manage access', 'remove member', 'remove user', 'remove collaborator',
    'ajouter un membre', 'ajouter des membres', 'ajouter un utilisateur', 'ajouter un collaborateur', 'changer le role', 'modifier les permissions', 'rendre administrateur', 'retirer le membre',
    'agregar miembro', 'anadir miembro', 'agregar usuario', 'anadir usuario', 'agregar colaborador', 'cambiar rol', 'cambiar permisos', 'hacer administrador', 'eliminar miembro',
    'mitglied hinzufugen', 'mitglieder hinzufugen', 'benutzer hinzufugen', 'rolle andern', 'rolle aendern', 'berechtigungen andern', 'zum administrator machen', 'mitglied entfernen',
    'adicionar membro', 'adicionar usuario', 'adicionar colaborador', 'alterar funcao', 'alterar permissoes', 'tornar administrador', 'remover membro',
    'aggiungi membro', 'aggiungi utente', 'aggiungi collaboratore', 'cambia ruolo', 'modifica permessi', 'rendi amministratore', 'rimuovi membro',
    'اضافة عضو', 'اضافة مستخدم', 'اضافة اعضاء', 'تغيير الدور', 'تغيير الصلاحيات', 'ازالة عضو',
    '添加成员', '添加成員', '添加用户', '添加用戶', '更改角色', '修改权限', '修改權限', '设为管理员', '設為管理員', '移除成员',
    'メンバーを追加', 'メンバー追加', 'ユーザーを追加', '権限を変更', '役割を変更', '管理者にする', 'メンバーを削除',
    '멤버 추가', '사용자 추가', '권한 변경', '역할 변경', '멤버 삭제',
    'добавить участника', 'добавить пользователя', 'изменить роль', 'изменить права', 'назначить администратором', 'удалить участника',
    'uye ekle', 'kullanici ekle', 'rolu degistir', 'izinleri degistir', 'yonetici yap', 'uyeyi kaldir',
    'सदस्य जोड़ें', 'उपयोगकर्ता जोड़ें', 'भूमिका बदलें', 'अनुमतियां बदलें',
  ],
  connect: [
    'connect account', 'connect your account', 'connect app', 'connect apps', 'connect integration', 'connect wallet', 'connect calendar', 'connect to app', 'link account', 'link your account', 'add integration',
    'create api key', 'create new api key', 'new api key', 'generate api key', 'create token', 'generate token', 'generate new token', 'create access token', 'create personal access token', 'create secret key', 'generate key',
    'connecter un compte', 'connecter l application', 'connecter votre compte', 'creer une cle api', 'generer une cle api', 'generer un jeton', 'creer un jeton', 'ajouter une integration',
    'conectar cuenta', 'conectar aplicacion', 'conectar tu cuenta', 'crear clave api', 'generar clave api', 'generar token', 'crear token', 'anadir integracion',
    'konto verbinden', 'app verbinden', 'api schlussel erstellen', 'api schlussel generieren', 'token erstellen', 'token generieren', 'integration hinzufugen',
    'conectar conta', 'conectar aplicativo', 'criar chave de api', 'gerar chave de api', 'gerar token', 'criar token', 'adicionar integracao',
    'collega account', 'collega app', 'crea chiave api', 'genera chiave api', 'genera token', 'crea token', 'aggiungi integrazione',
    'ربط الحساب', 'ربط تطبيق', 'ربط حسابك', 'انشاء مفتاح api', 'انشاء رمز', 'انشاء رمز وصول', 'اضافة تكامل',
    '连接账户', '连接账号', '連接帳戶', '绑定账号', '创建api密钥', '创建密钥', '生成令牌', '创建令牌', '生成密钥', '添加集成',
    'アカウントを連携', 'アカウント連携', 'アプリを連携', 'apiキーを作成', 'トークンを生成', 'トークンを作成', '連携を追加',
    '계정 연결', '앱 연결', 'api 키 생성', '토큰 생성', '토큰 만들기', '연동 추가',
    'подключить аккаунт', 'подключить приложение', 'создать api ключ', 'создать токен', 'сгенерировать токен', 'добавить интеграцию',
    'hesabi bagla', 'uygulamayi bagla', 'api anahtari olustur', 'token olustur', 'entegrasyon ekle',
    'खाता कनेक्ट करें', 'ऐप कनेक्ट करें', 'एपीआई कुंजी बनाएं', 'टोकन बनाएं', 'इंटीग्रेशन जोड़ें',
  ],
}

/** Words that make the label about reading / learning / copying the thing, not doing it ("Install guide", "Copy install command", "Download status"). */
const NOT_THE_ACTION: readonly string[] = [
  'guide', 'guides', 'docs', 'documentation', 'instructions', 'tutorial', 'how', 'learn', 'help', 'faq', 'why', 'copy', 'command', 'history', 'status', 'progress', 'preview', 'sample', 'example', 'demo', 'about', 'info', 'requirements',
  'guide d installation', 'comment', 'aide', 'ayuda', 'como', 'anleitung', 'hilfe', 'ajuda', 'aiuto', 'guida', 'مساعدة', 'دليل', '帮助', '幫助', '指南', 'ヘルプ', '도움말', 'справка', 'yardim', 'सहायता',
]

// KIND only decides the card's own title and reason (display): "Change role" and "Add member" are both account_change, "Create API key" and "Connect app" both oauth_consent.
// A word of the member list that is about a role / permission, and a word of the connect list that is about a key / token, are their own kind.
const ROLE_MARKS: readonly string[] = ['role', 'permission', 'admin', 'owner', 'access', 'rol', 'permisos', 'administrador', 'rolle', 'berechtigungen', 'administrator', 'funcao', 'permissoes', 'ruolo', 'permessi', 'amministratore', 'الدور', 'الصلاحيات', '角色', '权限', '權限', '管理员', '管理員', '権限', '役割', '管理者', '권한', '역할', 'роль', 'права', 'администратор', 'izin', 'yonetici', 'भूमिका', 'अनुमति']
const KEY_MARKS: readonly string[] = ['key', 'token', 'secret', 'cle', 'clave', 'schlussel', 'chave', 'chiave', 'jeton', 'مفتاح', 'رمز', '密钥', '密鑰', '令牌', 'キー', 'トークン', '키', '토큰', 'ключ', 'токен', 'anahtar', 'कुंजी', 'टोकन']
const hasMark = (w: string, marks: readonly string[]): boolean => marks.some((m) => w.includes(m))
const WORDS: Readonly<Record<ConsequentialKind, readonly string[]>> = {
  download: BASE_WORDS.download,
  install: BASE_WORDS.install,
  upload: BASE_WORDS.upload,
  member: BASE_WORDS.member.filter((w) => !hasMark(w, ROLE_MARKS)),
  role: BASE_WORDS.member.filter((w) => hasMark(w, ROLE_MARKS)),
  connect: BASE_WORDS.connect.filter((w) => !hasMark(w, KEY_MARKS)),
  key: BASE_WORDS.connect.filter((w) => hasMark(w, KEY_MARKS)),
}

// install first ("Download and install" is the install), then the standing grants, then the two file directions
const KIND_ORDER: readonly ConsequentialKind[] = ['install', 'connect', 'key', 'role', 'member', 'upload', 'download']
const COMPILED: ReadonlyArray<readonly [ConsequentialKind, ReturnType<typeof compileEntries>]> = KIND_ORDER.map((k) => [k, compileEntries(WORDS[k])] as const)
export const NOT_ACTION = compileEntries(NOT_THE_ACTION)

/** Roles that name a place or a label, never the doing of something (a heading / tab / nav item / static text is not pressed to act). */
export const NOT_A_CONTROL_ROLES: ReadonlySet<string> = new Set(['heading', 'tab', 'tablist', 'tabpanel', 'statictext', 'text', 'paragraph', 'img', 'image', 'navigation', 'banner', 'listitem', 'list', 'row', 'cell', 'gridcell', 'columnheader', 'rowheader', 'article', 'region', 'group', 'contentinfo', 'main', 'figure', 'caption', 'label', 'option', 'treeitem'])

const MAX_TOKENS = 6

export interface ConsequentialMatch {
  kind: ConsequentialKind
  actionClass: ActionClass
  word: string
}

/**
 * The consequential kind of a control from its OWN label and role, or undefined (an ordinary control). `isControl` = the element can be pressed to act
 * (a button / menu item / submit / link-styled control without an address); the caller has already routed links with an address to the link rules.
 */
export function consequentialKindOf(ident: Identity, role: string, tagName?: string): ConsequentialMatch | undefined {
  if (ident.tokens.length === 0) return undefined
  const r = role.toLowerCase()
  const tag = (tagName ?? '').toLowerCase()
  if (NOT_A_CONTROL_ROLES.has(r) && tag !== 'button' && tag !== 'input') return undefined
  if (ident.tokens.length > MAX_TOKENS) return undefined
  if (matchEntries(ident, NOT_ACTION)) return undefined
  for (const [kind, entries] of COMPILED) {
    const word = matchEntries(ident, entries)
    if (word) return { kind, actionClass: KIND_CLASS[kind], word }
  }
  return undefined
}
