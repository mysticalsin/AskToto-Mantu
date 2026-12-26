# Per-user directory guard for the assisted NSIS page.
# .onVerifyInstDir disables Next. Silent installs and /updated skip that page,
# so customInit stops them. Current-user mode is forced so the page does not
# open already sitting in Program Files. The uninstaller does not include this.

!ifndef BUILD_UNINSTALLER
!include LogicLib.nsh

!define METIS_DIR_PAGE_LEAD "Choose a local folder for this user account."
!define METIS_DIR_PAGE_TAIL " Program Files, network paths, and OneDrive are blocked."
!define MUI_DIRECTORYPAGE_TEXT_TOP "${METIS_DIR_PAGE_LEAD}${METIS_DIR_PAGE_TAIL}"
!define METIS_DIR_BLOCKED "Metis cannot install to this folder. Choose a local folder under LocalAppData\Programs."

Var MetisDirRefusal
Var MetisDirPath
Var MetisDirRoot
Var MetisDirUnder
Var MetisDirWalk

Function MetisStripSegmentTails
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  StrCpy $R6 ""
  StrLen $R3 $MetisDirPath
  StrCpy $R4 0
  StrCpy $R5 0
metis_tail_scan:
  IntCmp $R4 $R3 metis_tail_flush
  StrCpy $R7 $MetisDirPath 1 $R4
  StrCmp $R7 "\" metis_tail_flush
  IntOp $R4 $R4 + 1
  Goto metis_tail_scan
metis_tail_flush:
  IntOp $R8 $R4 - $R5
  StrCpy $R7 $MetisDirPath $R8 $R5
  StrCmp $R7 "" metis_tail_append
metis_tail_trim:
  StrCpy $R8 $R7 1 -1
  StrCmp $R8 "." metis_tail_cut
  StrCmp $R8 " " metis_tail_cut metis_tail_append
metis_tail_cut:
  StrLen $R8 $R7
  IntOp $R8 $R8 - 1
  # StrCpy length 0 copies the whole string, so a one-character tail is cleared.
  IntCmp $R8 0 0 0 metis_tail_keep
  StrCpy $R7 ""
  Goto metis_tail_append
metis_tail_keep:
  StrCpy $R7 $R7 $R8
  Goto metis_tail_trim
metis_tail_append:
  IntCmp $R4 $R3 metis_tail_last
  StrCpy $R6 "$R6$R7\"
  IntOp $R4 $R4 + 1
  StrCpy $R5 $R4
  Goto metis_tail_scan
metis_tail_last:
  StrCpy $R6 "$R6$R7"
  StrCpy $MetisDirPath $R6
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
FunctionEnd

Function MetisNormalizeInstallDir
  Push $R4
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $R6 $MetisDirPath
metis_norm_lead:
  StrCpy $R7 $R6 1
  StrCmp $R7 "" metis_norm_slash
  StrCmp $R7 " " metis_norm_lead_cut
  StrCmp $R7 "$\t" metis_norm_lead_cut metis_norm_tail
metis_norm_lead_cut:
  StrCpy $R6 $R6 "" 1
  Goto metis_norm_lead
metis_norm_tail:
  StrCpy $R7 $R6 1 -1
  StrCmp $R7 " " metis_norm_tail_cut
  StrCmp $R7 "$\t" metis_norm_tail_cut metis_norm_slash
metis_norm_tail_cut:
  StrLen $R8 $R6
  IntOp $R8 $R8 - 1
  StrCpy $R6 $R6 $R8
  Goto metis_norm_tail
metis_norm_slash:
  StrCpy $R4 0
metis_norm_slash_loop:
  StrCpy $R7 $R6 1 $R4
  StrCmp $R7 "" metis_norm_slash_done
  StrCmp $R7 "/" 0 metis_norm_slash_next
  StrCpy $R8 $R6 $R4
  IntOp $R4 $R4 + 1
  StrCpy $R9 $R6 "" $R4
  StrCpy $R6 "$R8\$R9"
  Goto metis_norm_slash_loop
metis_norm_slash_next:
  IntOp $R4 $R4 + 1
  Goto metis_norm_slash_loop
metis_norm_slash_done:
  StrCpy $R7 $R6 8
  StrCmp $R7 "\\?\UNC\" 0 metis_norm_not_unc
  StrCpy $R6 $R6 "" 8
  StrCpy $R6 "\\$R6"
  Goto metis_norm_ext_done
metis_norm_not_unc:
  StrCpy $R7 $R6 4
  StrCmp $R7 "\\?\" 0 metis_norm_ext_done
  StrCpy $R8 $R6 1 4
  StrCpy $R9 $R6 1 5
  StrCmp $R8 "\" metis_norm_ext_done
  StrCmp $R8 "" metis_norm_ext_done
  StrCmp $R9 ":" 0 metis_norm_ext_done
  StrCpy $R6 $R6 "" 4
metis_norm_ext_done:
metis_norm_strip:
  StrCpy $R7 $R6 1 -1
  StrCmp $R7 "\" 0 metis_norm_store
  StrLen $R8 $R6
  IntCmp $R8 3 metis_norm_store metis_norm_store 0
  IntOp $R8 $R8 - 1
  StrCpy $R6 $R6 $R8
  Goto metis_norm_strip
metis_norm_store:
  StrCpy $MetisDirPath $R6
  Call MetisStripSegmentTails
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R4
FunctionEnd

Function MetisPathIsUnderRoot
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  Push $MetisDirPath
  StrCpy $MetisDirPath $MetisDirRoot
  Call MetisNormalizeInstallDir
  StrCpy $R6 $MetisDirPath
  Pop $MetisDirPath
  StrCpy $MetisDirUnder "no"
  StrLen $R8 $R6
  IntCmp $R8 4 metis_under_check metis_under_done metis_under_check
metis_under_check:
  StrCpy $R9 $MetisDirPath $R8
  StrCmp $R9 $R6 metis_under_prefix metis_under_done
metis_under_prefix:
  StrLen $R9 $MetisDirPath
  IntCmp $R9 $R8 metis_under_yes metis_under_done metis_under_longer
metis_under_longer:
  StrCpy $R9 $MetisDirPath 1 $R8
  StrCmp $R9 "\" metis_under_yes metis_under_done
metis_under_yes:
  StrCpy $MetisDirUnder "yes"
metis_under_done:
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
FunctionEnd

Function MetisRefusePerUserInstallDir
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $MetisDirRefusal ""
  StrCpy $MetisDirPath $INSTDIR
  Call MetisNormalizeInstallDir
  StrCmp $MetisDirPath "" metis_refuse_done
  StrCpy $R7 $MetisDirPath 2
  StrCmp $R7 "\\" metis_refuse_unc
  StrLen $R3 $MetisDirPath
  StrCpy $R4 0
metis_seg_loop:
  IntCmp $R4 $R3 metis_seg_done
  StrCpy $R5 $R4
metis_seg_find:
  IntCmp $R5 $R3 metis_seg_end
  StrCpy $R7 $MetisDirPath 1 $R5
  StrCmp $R7 "\" metis_seg_cut
  IntOp $R5 $R5 + 1
  Goto metis_seg_find
metis_seg_end:
  IntOp $R8 $R3 - $R4
  StrCpy $R7 $MetisDirPath $R8 $R4
  StrCpy $R4 $R3
  Goto metis_seg_check
metis_seg_cut:
  IntOp $R8 $R5 - $R4
  StrCpy $R7 $MetisDirPath $R8 $R4
  IntOp $R4 $R5 + 1
metis_seg_check:
  StrCmp $R7 "" metis_seg_loop
  StrCmp $R7 "Program Files (x86)" metis_refuse_pf
  StrCmp $R7 "Program Files" metis_refuse_pf
  StrCmp $R7 "PROGRA~1" metis_refuse_pf
  StrCmp $R7 "PROGRA~2" metis_refuse_pf
  StrCmp $R7 "OneDrive" metis_refuse_od
  StrLen $R8 "OneDrive -"
  StrCpy $R9 $R7 $R8
  StrCmp $R9 "OneDrive -" metis_refuse_od metis_seg_loop
metis_seg_done:
  StrCpy $MetisDirRoot $PROGRAMFILES64
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_pf
  StrCpy $MetisDirRoot $PROGRAMFILES32
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_pf
  StrCpy $MetisDirRoot $PROGRAMFILES
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_pf
  ReadEnvStr $MetisDirRoot OneDriveCommercial
  ClearErrors
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_od
  ReadEnvStr $MetisDirRoot OneDrive
  ClearErrors
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_od
  ReadEnvStr $MetisDirRoot OneDriveConsumer
  ClearErrors
  Call MetisPathIsUnderRoot
  StrCmp $MetisDirUnder "yes" metis_refuse_od
  StrCpy $MetisDirWalk $MetisDirPath
  StrCpy $R3 0
metis_cloud_loop:
  IntOp $R3 $R3 + 1
  IntCmp $R3 48 metis_cloud_done 0 metis_cloud_done
  StrCpy $R5 -1
  System::Call 'kernel32::GetFileAttributesW(w "$MetisDirWalk") i .r5'
  IntCmp $R5 -1 metis_cloud_parent
  IntOp $R7 $R5 & 0x00400000
  IntCmp $R7 0 0 metis_refuse_cloud metis_refuse_cloud
  IntOp $R7 $R5 & 0x00040000
  IntCmp $R7 0 0 metis_refuse_cloud metis_refuse_cloud
metis_cloud_parent:
  StrLen $R8 $MetisDirWalk
  IntCmp $R8 3 metis_cloud_done metis_cloud_done 0
  StrCpy $R4 $R8
metis_parent_find:
  IntCmp $R4 0 metis_cloud_done
  IntOp $R4 $R4 - 1
  StrCpy $R7 $MetisDirWalk 1 $R4
  StrCmp $R7 "\" metis_parent_cut metis_parent_find
metis_parent_cut:
  IntCmp $R4 2 metis_parent_drive 0 0
  StrCpy $MetisDirWalk $MetisDirWalk $R4
  Goto metis_cloud_loop
metis_parent_drive:
  StrCpy $MetisDirWalk $MetisDirWalk 3
  Goto metis_cloud_loop
metis_cloud_done:
  Goto metis_refuse_done
metis_refuse_unc:
  StrCpy $MetisDirRefusal "unc"
  Goto metis_refuse_done
metis_refuse_pf:
  StrCpy $MetisDirRefusal "program-files"
  Goto metis_refuse_done
metis_refuse_od:
  StrCpy $MetisDirRefusal "onedrive"
  Goto metis_refuse_done
metis_refuse_cloud:
  StrCpy $MetisDirRefusal "cloud-placeholder"
  Goto metis_refuse_done
metis_refuse_done:
  ClearErrors
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
FunctionEnd

Function .onVerifyInstDir
  Call MetisRefusePerUserInstallDir
  StrCmp $MetisDirRefusal "" metis_verify_ok
  Abort
metis_verify_ok:
FunctionEnd

!macro customInit
  Call MetisRefusePerUserInstallDir
  StrCmp $MetisDirRefusal "" metis_init_ok
  ${If} ${Silent}
  ${OrIf} ${isUpdated}
    ${IfNot} ${Silent}
      MessageBox MB_ICONSTOP|MB_OK "${METIS_DIR_BLOCKED}"
    ${EndIf}
    SetErrorLevel 2
    Quit
  ${EndIf}
metis_init_ok:
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend
!endif
