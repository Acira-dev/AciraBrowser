; Agentic identity installer script (scripts/package-agent.mjs; packaging/signing-config.cjs points nsis.include here).
; The same installer as acira-installer.nsh with its own registry keys, registration, URL ProgID, executable and data folder, so installing or removing the Acira Agentic app on a PC
; that also has Acira Browser never touches Acira Browser: a separate app.
!define ACIRA_AGENTIC
!include "acira-installer.nsh"
