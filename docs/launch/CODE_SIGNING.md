# Code signing for Acira Browser — plain-words guide for the founder

Nothing has been bought or enrolled. The build is already wired so that signing switches on the moment you give it a certificate, by setting environment variables. Prices, eligibility and waiting times below are from general knowledge and change often: **check each provider's page before paying.**

## Why Windows warns about an unsigned Acira
Windows has two layers of protection that look at downloaded programs:

1. **SmartScreen** ("Windows protected your PC"). It asks: "Do I know this publisher and have many people run this file?" An unsigned file has *no* publisher, so it is "unknown" and always gets the blue warning with **Run anyway** hidden behind **More info**. A signed file shows your company name instead of "Unknown publisher", but SmartScreen still wants a track record: a brand-new certificate can show the warning for a few days or weeks until enough people have installed without problems.
2. **Smart App Control** (Windows 11, on some new PCs). When it is in its strict mode it refuses programs that are not signed by a trusted publisher — no "Run anyway" at all. Unsigned builds simply cannot run for those users. This is the strongest reason to sign.

Signing proves *who* published the file and that nobody changed it afterwards. It does not make the software safe by itself, and it does not remove SmartScreen instantly.

## Your options

| Option | What it is | Rough cost | Identity check | Good for |
|---|---|---|---|---|
| **Azure Trusted Signing** (Microsoft; may now be called Artifact Signing) | Microsoft signs for you from the cloud. No file or USB key to lose. | about US$10/month (basic plan; ~US$100/month premium) | Microsoft verifies you or your company. Availability has been limited by country (organisations in the US, Canada, UK and EU; individuals in the US and Canada). **Check whether your country and legal entity are accepted.** | Cheapest, easiest to automate, short-lived certificates handled for you |
| **OV code-signing certificate** (Sectigo, DigiCert, SSL.com and resellers) | Organisation-validated certificate. Since 2023 the private key must live on secure hardware: a USB token shipped to you, or a cloud service (cloud HSM) the provider hosts. | roughly US$200–450 per year, plus a token or cloud-signing fee | The provider checks your company exists (registry entry, phone number, sometimes a D-U-N-S number) and that you are who you say. | Works anywhere in the world a company is registered; slower |
| **EV code-signing certificate** | Stricter vetting, hardware key. | roughly US$300–700 per year | Strictest checks. | Since 2024 it no longer gives an automatic SmartScreen pass, so it is rarely worth the extra cost for us |

A personal (non-company) certificate is possible with some providers but usually requires government ID checks and fewer providers offer it.

## What you (the founder) do
1. Decide the legal name that will appear to users ("Publisher"). It must match your registration exactly — this becomes `ACIRA_PUBLISHER_NAME`.
2. Pick Azure Trusted Signing if your country and company qualify; otherwise an OV certificate delivered as a cloud-HSM service (best for automation) or a USB token.
3. Complete the identity check. Typical timelines: Azure, a few days to a few weeks if your documents are in order; OV certificates, 1–10 working days after you answer the verification call and send registry documents; delays usually come from a name that differs between documents, or a company too new to appear in public registers.
4. Give the build machine the credentials (below). Never commit them to the repository.

## How the build uses it (already done)
`packaging/electron-builder.cjs` reads environment variables; with none set it builds unsigned exactly as today. Set the variables, then run the normal build command in `docs/launch/RELEASING.md`:

**Azure Trusted Signing** — `ACIRA_SIGN=azure`, `ACIRA_PUBLISHER_NAME`, `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` (an Azure app registration allowed to sign), `ACIRA_AZURE_ENDPOINT` (the regional signing URL), `ACIRA_AZURE_ACCOUNT`, `ACIRA_AZURE_PROFILE`.

**Certum (cloud, SimplySign) — the Acira, Inc. certificate (25 Nov 2026)** — `ACIRA_SIGN=certum`, `ACIRA_PUBLISHER_NAME` (the certificate's common name, exactly: `Acira, Inc.`), `ACIRA_CERTUM_THUMBPRINT` (its SHA-1 thumbprint). Steps for the laptop: the next section.

**Certificate file** — `CSC_LINK` (path to the .pfx or its base64), `CSC_KEY_PASSWORD`, `ACIRA_PUBLISHER_NAME` (must equal the certificate's common name). Only for older certificates; new OV certificates are hardware-bound and cannot be exported.

**Cloud HSM or USB token** — `ACIRA_SIGN_COMMAND` = path to the small signing script the provider gives you (it receives each file to sign), plus `ACIRA_PUBLISHER_NAME`.

When any of these is active the build: signs the installer, the uninstaller and `AciraBrowser.exe`, and the helper programs (`acira-progress.exe`, `acira-uninstall.exe`, and `acira-verify.exe`, which ships inside the app: the Windows Hello / password check); names the files without "unsigned"; and tells the in-app updater to **verify the publisher** on every update (so a stolen GitHub account alone can no longer ship a malicious update; Acira checks it with `acira-verify.exe`, not with PowerShell). A missing variable stops the build with a clear message instead of silently producing an unsigned file.

**Which command signs (updated 25 Nov 2026).** `npm run build:windows:widevine` (the build that ships) signs when `ACIRA_SIGN=certum` is set: the next section lists what, in which order. `npm run build:windows` (the plain build) stops when signing is asked for, rather than go on half signed; without `ACIRA_SIGN` both build unsigned as before. `node scripts/release.mjs` (electron-builder from source) signs too, in every mode; since 14.9 it builds QA candidates only (`--qa-identity`) and never a real Acira (`docs/launch/TEST_HOOKS.md`, "Packaging paths"). Every Windows build shipped before this change (up to 14.4) is unsigned: `AciraBrowser.exe`, `AciraBrowserSetup.exe` and the helpers have no publisher. The Mac app is Developer ID signed and notarized.

## Signing with the Certum certificate: the Windows laptop's steps
The certificate is Acira, Inc.'s, in Certum's cloud (SimplySign), RSA 3072, valid to 25 Nov 2027. The key never leaves Certum: SimplySign Desktop, logged in, makes the certificate usable from the Windows certificate store, and `signtool` signs through it. **A person does the login; no session or script ever handles that password or token.** Never write the thumbprint or the account into a file in git.

**Once, by a person**
1. Install the Windows SDK (it brings `signtool.exe`; or set `ACIRA_SIGNTOOL` to its path) and SimplySign Desktop (https://simplysign.certum.pl/pobierz/).
2. Activate SimplySign: the "Secret" e-mail from Certum, the "Recovering access" e-mail, enter the secret on Certum's page, scan the QR code with the SimplySign phone app (Certum's activation guide).
3. In SimplySign Desktop (tray icon, next to the clock): log in as below, then *Manage certificates > Certificate list*, right-click the Acira certificate, *Show certificate*, *Install certificate* for the **current user**, automatic store. Open the *Details* tab and copy the **Thumbprint** (40 hex digits; spaces and the invisible mark Windows copies with it are ignored).

**Before every signed build, by a person**
1. SimplySign Desktop tray icon > *Connect to SimplySign*: user name, and the one-time token from the SimplySign phone app. The login lasts as long as SimplySign Desktop stays running and logged in: once per build day. If it ends mid-build the build stops with "log in to SimplySign": log in again and start again.
2. In the PowerShell window that will run the build (never in a file in the repository):
   ```
   $env:ACIRA_SIGN='certum'; $env:ACIRA_PUBLISHER_NAME='Acira, Inc.'
   $env:ACIRA_CERTUM_THUMBPRINT='<the 40 hex digits>'
   npm run build:windows:widevine
   ```
   `ACIRA_PUBLISHER_NAME` takes several names separated by `|` when a second spelling must also be accepted; every name listed goes into the app's `app-update.yml` (below).

**What the build does** (`scripts/build-windows.mjs`, `scripts/release-sign.mjs`)
- Before anything is compiled or downloaded: checks the name and thumbprint are given, `signtool.exe` exists, the certificate is in the current user's store (`certutil -user -store My <thumbprint>`), and **signs one throwaway copy of a small Windows program** (`where.exe`, deleted afterwards; it also proves Certum's timestamp server answers). If SimplySign is not logged in the build stops at once with one line: "SimplySign is not logged in: log in on the laptop, then run the build again" (a wrong thumbprint gives the same line; the lines under it say which). One login lasts as long as SimplySign Desktop stays running and logged in, so log in once per build day. The test costs one of Certum's 5,000 signatures a month.
- Signs, in this order: `acira-verify.exe` (when the portable package is made); `AciraBrowser.exe` **before** castlabs' VMP signature (Windows wants VMP after Authenticode; nothing may touch the program afterwards, and the build checks that the signed file is the one that ships); the installer's helpers `acira-progress.exe`, `acira-uninstall.exe` and `acira-verify.exe`; then electron-builder signs the **uninstaller and the setup** through `scripts/release-sign-hook.cjs` while it builds, so `latest.yml` and the blockmap describe the signed setup.
- Each file: `signtool sign /v /s My /sha1 <thumbprint> /fd SHA256 /tr http://time.certum.pl /td SHA256 <file>` (Certum's own signtool guide; `ACIRA_TIMESTAMP_URL` changes the timestamp server), then verified: Windows must call the signature `Valid`, the signer's common name must be one of the accepted names, the certificate must be the one named by the thumbprint, and the signature must carry a timestamp (so it stays valid after the certificate expires).
- `app-update.yml` inside the app names the accepted publisher(s) (`publisherName`), so the installed app only installs updates signed by them (checked by `acira-verify.exe`, no script host). **List every name the app will ever be signed with from the first signed build**; changing certificate or name later without a bridge release signed under the old name locks installed copies out of updates. Installs from 14.4 and earlier name no publisher and accept the first signed build.
- What stops the build, always with the file and the reason: signtool failing (the message repeats the SimplySign hint), a file not `Valid`, another signer or certificate, no timestamp, a missing record for the program, the setup, the uninstaller or a helper, the program changed after signing.
- Where the result is: `WINDOWS-BUILD-RESULT.json` (`signing`: mode, accepted names, and for every file the signer, thumbprint, timestamp authority, signing time and SHA-256), the sealed `ACIRA-PROVENANCE.json` (`widevine.authenticodeFiles`), `ACIRA-INSTALLER-PROVENANCE.json` (`installer.signing`), and `release/sign-records-<version>-<commit>.jsonl`. `scripts/handoff.mjs` reads the setup's signature from Windows itself; `packaging/release-publish.cjs` then accepts the Windows build for the `update.acirabrowser.com` feed.

**Not signed by this build, on purpose:** castlabs' Electron libraries (`ffmpeg.dll`, `libEGL.dll`, ...), Tor's programs and the app's `.node` files stay as their makers shipped them. Smart App Control checks every loaded file: whether those pass on a clean Windows 11 PC is one of the laptop checks in `docs/launch/WINDOWS_WIDEVINE.md` / the signing plan. **Check on the laptop before an Insider gets the build:** `Get-AuthenticodeSignature` on the setup, the uninstaller (run it silently once and read the file it leaves), `AciraBrowser.exe` and the three helpers; `castlabs_evs.vmp verify-pkg`; install over 14.4 and update from a signed build to a second signed build.

## After the first signed release
- Expect SmartScreen to keep warning for a little while; it improves as downloads accumulate. Do not re-sign with a different certificate or name unnecessarily — reputation attaches to the publisher.
- Keep the timestamp server setting (default DigiCert's) so old releases stay valid after the certificate expires.
- Put the certificate renewal date in a calendar.

## Turning on Azure Trusted Signing, step by step
1. **Check you qualify** on Microsoft's Trusted Signing (Artifact Signing) page: public certificates go to organisations in the USA, Canada, the EU and the UK, and to individual developers in the USA and Canada (check again; it changes). If Acira, Inc. is not registered in one of those, use an OV certificate from a cloud-HSM provider instead (`ACIRA_SIGN_COMMAND`).
2. **Azure subscription**: sign in at portal.azure.com and create a pay-as-you-go subscription. In the subscription, *Resource providers*, register `Microsoft.CodeSigning`.
3. **Signing account**: create a *Trusted Signing Account* (search "Trusted Signing" or "Artifact Signing"): a resource group such as `acira-signing`, an account name such as `acira-signing`, a region (its endpoint becomes `ACIRA_AZURE_ENDPOINT`, for East US `https://eus.codesigning.azure.net/`), the Basic plan. The account name becomes `ACIRA_AZURE_ACCOUNT`.
4. **Identity check**: in the account, *Access control (IAM)*, give yourself the role *Trusted Signing Identity Verifier*. Then *Identity validation*, *New*, *Public*, *Organization*: the legal name exactly as registered (it becomes the Publisher users see, and `ACIRA_PUBLISHER_NAME`), the address, an email on the company's domain, the registration number. Wait for the approval email.
5. **Certificate profile**: *Certificate profiles*, *Create*, *Public Trust*, pick the validated identity, name it (for example `acira-public`): that name is `ACIRA_AZURE_PROFILE`.
6. **A signer for the build**: Microsoft Entra ID, *App registrations*, *New registration* (`acira-signer`), then *Certificates & secrets*, *New client secret*. Note the Directory (tenant) ID (`AZURE_TENANT_ID`), the Application (client) ID (`AZURE_CLIENT_ID`) and the secret's value (`AZURE_CLIENT_SECRET`, shown once). Back in the signing account, *IAM*, give `acira-signer` the role *Trusted Signing Certificate Profile Signer*.
7. **The Windows laptop**: install Microsoft's Trusted Signing client tools (`winget install -e --id Microsoft.Azure.TrustedSigningClientTools`; it brings `signtool.exe` and `Azure.CodeSigning.Dlib.dll`). Note where the dll is (usually `%LOCALAPPDATA%\Microsoft\MicrosoftTrustedSigningClientTools\Azure.CodeSigning.Dlib.dll`): that path is `ACIRA_AZURE_DLIB`. If `signtool.exe` is not found, set `ACIRA_SIGNTOOL` to its path.
8. **Each signed build**, in a PowerShell window, never in a file in the repository:
   ```
   $env:ACIRA_SIGN='azure'; $env:ACIRA_PUBLISHER_NAME='Acira, Inc.'
   $env:AZURE_TENANT_ID='…'; $env:AZURE_CLIENT_ID='…'; $env:AZURE_CLIENT_SECRET='…'
   $env:ACIRA_AZURE_ENDPOINT='https://eus.codesigning.azure.net/'; $env:ACIRA_AZURE_ACCOUNT='acira-signing'; $env:ACIRA_AZURE_PROFILE='acira-public'
   $env:ACIRA_AZURE_DLIB='C:\Users\<you>\AppData\Local\Microsoft\MicrosoftTrustedSigningClientTools\Azure.CodeSigning.Dlib.dll'
   node scripts/release.mjs
   ```
   (no `--publish`: it builds into `release/round/<version>/assets` and uploads nothing). It stops if any signature is not valid; `release/round/<version>/release-manifest.json` lists `installer`, `app` and `verify` as `Valid`. Publish that folder with `node scripts/publish-update.mjs … --windows-dir release/round/<version>/assets`.
9. Keep the same certificate profile and publisher name for every release: SmartScreen and Norton attach reputation to it.

Note (14.9): step 8 is the older route. `release.mjs` now stops unless `--qa-identity` is given; real signed builds come from `npm run build:windows:widevine` (above). Earlier note: `release.mjs` does not run the Windows QA rigs that `npm run build:windows` runs. Until `build:windows` can sign as well (not done yet), run `npm run build:windows` on the same commit first for its checks, then `release.mjs` for the signed files.

## When an antivirus removes Acira
**What happened in beta.9.** Opening a locked workspace, saved Tor items or a saved password started a hidden `powershell.exe` with `-ExecutionPolicy Bypass -EncodedCommand`, which compiled C# with `Add-Type` (that runs `csc.exe` and writes a temporary .cs and .dll in `%TEMP%`) and then showed the Windows password prompt and called `LogonUser`. Behaviour engines (Norton SONAR, Defender) read that as a credential-stealing script. They cannot remove `powershell.exe` (a protected Windows file), so they remove the program that started it: `AciraBrowser.exe` in `%LOCALAPPDATA%\Programs\Acira Browser\`, sometimes with the temporary files. The user's profile (`%APPDATA%\AciraBrowser`: tabs, workspaces, passwords) is not touched. beta.10 starts no script host at all (`tests/no-script-host.test.cjs`): the check runs in `resources\acira-verify.exe`.

**For a user who lost Acira.**
- Their tabs, workspaces and passwords are still on the PC. Reinstalling brings them back.
- Best: download and run the beta.10 setup from the release page (a removed copy cannot update itself).
- Or, before beta.10 is out: Norton, *Security*, *History*, show *Quarantine*, find the Acira item, *Options*, *Restore & exclude this file*. Until beta.10 is installed, that copy can be removed again the next time it unlocks a workspace or shows a password.
- Ask them for the Norton History entry (detection name, file path, Alert ID): it names exactly what was removed.

**False-positive reports (founder).** Send the beta.10 files too: new files have no reputation yet.
- Norton (Gen Digital): https://submit.norton.com/ , *False positive*, *File*. Give the detection name and the Alert ID from the user's History entry, say you are the vendor and what the program is. Upload `AciraBrowser.exe` and `resources\acira-verify.exe` (the limit is 90 MB: zip a big file, or upload a .txt with its SHA-256 and the download link of `AciraBrowserSetup.exe`). Answers usually come in one to two days.
- Microsoft Defender: https://www.microsoft.com/en-us/wdsi/filesubmission , *Software developer*, *Microsoft Defender Antivirus*, *Incorrectly detected*. Upload the setup and the same two files (sign in with a Microsoft account).
- Signing (above) helps most: a signed, steady publisher builds reputation with both.
