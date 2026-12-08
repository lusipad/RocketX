; 卸载/安装前清扫仍从安装目录及 RocketX 私有运行时目录运行的进程。与
; slim-installer-hooks.nsh 中的同名宏保持逐字同步（NSIS 的相对 !include 在
; bundler 临时目录下不可靠，故不抽公共文件）。
!include LogicLib.nsh

!macro ROCKETX_SWEEP_INSTDIR_PROCESSES
  !define _RCX_SWEEP_ID ${__LINE__}
  DetailPrint "Stopping RocketX background processes..."

  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  Push $8
  Push $9
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9

  ; 归一化 3 个 RocketX 私有目录前缀（统一单个尾部 "\"，且长度 >= 4 防止误扫根目录）。
  StrCpy $R0 "$INSTDIR"
_rcx_trim1_${_RCX_SWEEP_ID}:
  StrCmp $R0 "" _rcx_trim1_done_${_RCX_SWEEP_ID}
  StrCpy $0 $R0 1 -1
  StrCmp $0 "\" 0 _rcx_trim1_done_${_RCX_SWEEP_ID}
  StrCpy $R0 $R0 -1
  Goto _rcx_trim1_${_RCX_SWEEP_ID}
_rcx_trim1_done_${_RCX_SWEEP_ID}:
  StrCmp $R0 "" +2 0
  StrCpy $R0 "$R0\"
  StrLen $R1 $R0

  StrCpy $R2 ""
  StrCpy $R4 ""
  StrCmp "$LOCALAPPDATA" "" _rcx_appdata_done_${_RCX_SWEEP_ID}
  StrCpy $R2 "$LOCALAPPDATA"
_rcx_trim2_${_RCX_SWEEP_ID}:
  StrCmp $R2 "" _rcx_appdata_done_${_RCX_SWEEP_ID}
  StrCpy $0 $R2 1 -1
  StrCmp $0 "\" 0 _rcx_trim2_done_${_RCX_SWEEP_ID}
  StrCpy $R2 $R2 -1
  Goto _rcx_trim2_${_RCX_SWEEP_ID}
_rcx_trim2_done_${_RCX_SWEEP_ID}:
  StrCpy $R4 "$R2\com.lusipad.rocketx\pi-runtime\"
  StrCpy $R2 "$R2\RocketX\resources\"
_rcx_appdata_done_${_RCX_SWEEP_ID}:
  StrLen $R3 $R2
  StrLen $R5 $R4

  !ifdef NSIS_PTR_SIZE
    !if ${NSIS_PTR_SIZE} >= 8
      StrCpy $R9 568
    !else
      StrCpy $R9 556
    !endif
  !else
    StrCpy $R9 556
  !endif
  System::Alloc $R9
  Pop $5
  System::Alloc 4096
  Pop $6

  System::Call 'kernel32::GetCurrentProcessId() i .r1'
  StrCpy $2 0
  ${If} $5 P<> 0
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r7'
    ${If} $7 P<> 0
    ${AndIf} $7 P<> -1
      System::Call '*$5(i R9)'
      System::Call 'kernel32::Process32FirstW(p r7, p r5) i .r0'
      ${DoWhile} $0 <> 0
        !ifdef NSIS_PTR_SIZE
          !if ${NSIS_PTR_SIZE} >= 8
            System::Call '*$5(i, i, i .r0, i, l, i, i, i .r8)'
          !else
            System::Call '*$5(i, i, i .r0, i, i, i, i .r8)'
          !endif
        !else
          System::Call '*$5(i, i, i .r0, i, i, i, i .r8)'
        !endif
        ${If} $0 = $1
          StrCpy $2 $8
          ${ExitDo}
        ${EndIf}
        System::Call 'kernel32::Process32NextW(p r7, p r5) i .r0'
      ${Loop}
      System::Call 'kernel32::CloseHandle(p r7)'
    ${EndIf}
  ${EndIf}

  System::Call 'kernel32::GetTickCount() i .r3'
  StrCpy $4 0

_rcx_pass_${_RCX_SWEEP_ID}:
  System::Call 'kernel32::GetTickCount() i .r0'
  IntOp $0 $0 - $3
  IntCmpU $0 10000 _rcx_done_${_RCX_SWEEP_ID} 0 _rcx_done_${_RCX_SWEEP_ID}
  IntCmp $4 25 _rcx_done_${_RCX_SWEEP_ID} 0 _rcx_done_${_RCX_SWEEP_ID}
  IntOp $4 $4 + 1
  StrCpy $9 0

  ${If} $5 P<> 0
  ${AndIf} $6 P<> 0
    System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r7'
    ${If} $7 P<> 0
    ${AndIf} $7 P<> -1
      System::Call '*$5(i R9)'
      System::Call 'kernel32::Process32FirstW(p r7, p r5) i .r0'
      ${DoWhile} $0 <> 0
        !ifdef NSIS_PTR_SIZE
          !if ${NSIS_PTR_SIZE} >= 8
            System::Call '*$5(i, i, i .r0, i, l, i, i, i, i, i, &w260 .R7)'
          !else
            System::Call '*$5(i, i, i .r0, i, i, i, i, i, i, &w260 .R7)'
          !endif
        !else
          System::Call '*$5(i, i, i .r0, i, i, i, i, i, i, &w260 .R7)'
        !endif
        ${If} $0 <> 0
        ${AndIf} $0 <> $1
          ${If} $2 <> 0
          ${AndIf} $0 = $2
            StrCmp $R7 "rocketx.exe" 0 _rcx_next_proc_${_RCX_SWEEP_ID}
          ${EndIf}
          ; 先以只读 PROCESS_QUERY_LIMITED_INFORMATION (0x1000) 查询路径，避免对无关进程
          ; 申请 PROCESS_TERMINATE 触发安全软件拦截或拖慢扫描；仅命中私有目录后再申请终止权限。
          System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r0) p .r8'
          ${If} $8 P<> 0
            System::Call 'kernel32::QueryFullProcessImageNameW(p r8, i 0, p r6, *i 2048 R6) i .R8'
            System::Call 'kernel32::CloseHandle(p r8)'
            ${If} $R8 <> 0
              IntCmp $R1 4 0 _rcx_chk2_${_RCX_SWEEP_ID}
              IntCmp $R6 $R1 _rcx_chk2_${_RCX_SWEEP_ID} _rcx_chk2_${_RCX_SWEEP_ID}
              System::Call 'kernel32::CompareStringOrdinal(p r6, i R1, w R0, i R1, i 1) i .R8'
              IntCmp $R8 2 _rcx_matched_${_RCX_SWEEP_ID}
_rcx_chk2_${_RCX_SWEEP_ID}:
              IntCmp $R3 4 0 _rcx_chk3_${_RCX_SWEEP_ID}
              IntCmp $R6 $R3 _rcx_chk3_${_RCX_SWEEP_ID} _rcx_chk3_${_RCX_SWEEP_ID}
              System::Call 'kernel32::CompareStringOrdinal(p r6, i R3, w R2, i R3, i 1) i .R8'
              IntCmp $R8 2 _rcx_matched_${_RCX_SWEEP_ID}
_rcx_chk3_${_RCX_SWEEP_ID}:
              IntCmp $R5 4 0 _rcx_next_proc_${_RCX_SWEEP_ID}
              IntCmp $R6 $R5 _rcx_next_proc_${_RCX_SWEEP_ID} _rcx_next_proc_${_RCX_SWEEP_ID}
              System::Call 'kernel32::CompareStringOrdinal(p r6, i R5, w R4, i R5, i 1) i .R8'
              IntCmp $R8 2 _rcx_matched_${_RCX_SWEEP_ID}
              Goto _rcx_next_proc_${_RCX_SWEEP_ID}
_rcx_matched_${_RCX_SWEEP_ID}:
              ; SYNCHRONIZE (0x100000) | PROCESS_TERMINATE (0x1)
              System::Call 'kernel32::OpenProcess(i 0x100001, i 0, i r0) p .r8'
              ${If} $8 P<> 0
                System::Call 'kernel32::TerminateProcess(p r8, i 1) i .r0'
                StrCpy $9 1
                System::Call 'kernel32::GetTickCount() i .r0'
                IntOp $0 $0 - $3
                IntCmpU $0 10000 _rcx_close_term_${_RCX_SWEEP_ID} 0 _rcx_close_term_${_RCX_SWEEP_ID}
                IntOp $R8 10000 - $0
                ${If} $R8 > 1500
                  StrCpy $R8 1500
                ${EndIf}
                System::Call 'kernel32::WaitForSingleObject(p r8, i R8) i .r0'
_rcx_close_term_${_RCX_SWEEP_ID}:
                System::Call 'kernel32::CloseHandle(p r8)'
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
_rcx_next_proc_${_RCX_SWEEP_ID}:
        System::Call 'kernel32::Process32NextW(p r7, p r5) i .r0'
      ${Loop}
      System::Call 'kernel32::CloseHandle(p r7)'
    ${EndIf}
  ${EndIf}

  ; 兜底按映像名结束仍从其他路径运行的 rocketx.exe（0=已杀, 1=失败/无权, 2=未运行）。
  !if "${INSTALLMODE}" == "currentUser"
    nsis_tauri_utils::KillProcessCurrentUser "rocketx.exe"
  !else
    nsis_tauri_utils::KillProcess "rocketx.exe"
  !endif
  Pop $R8
  StrCmp $R8 "0" 0 _rcx_after_kill_${_RCX_SWEEP_ID}
  StrCpy $9 1
_rcx_after_kill_${_RCX_SWEEP_ID}:

  ${If} $9 = 1
    System::Call 'kernel32::GetTickCount() i .r0'
    IntOp $0 $0 - $3
    IntCmpU $0 10000 _rcx_done_${_RCX_SWEEP_ID} 0 _rcx_done_${_RCX_SWEEP_ID}
    Sleep 200
    Goto _rcx_pass_${_RCX_SWEEP_ID}
  ${EndIf}

_rcx_done_${_RCX_SWEEP_ID}:
  ${If} $6 P<> 0
    System::Free $6
  ${EndIf}
  ${If} $5 P<> 0
    System::Free $5
  ${EndIf}

  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  Pop $9
  Pop $8
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
  !undef _RCX_SWEEP_ID
!macroend

; 优先使用同卷 O(1) Rename 避免重复复制约 570 MB full 资源；跨盘自定义安装目录时
; 再回退到带超时和 `< NUL` 的 xcopy，防止进度条在接近 100% 处长时间无响应。
!macro _ROCKETX_STAGE_FULL_DIR label src dst err_msg
  DetailPrint "Staging ${label} runtime resources..."
  ClearErrors
  Rename "${src}" "${dst}"
  IfErrors 0 _rcx_full_${label}_staged
  nsExec::ExecToLog /TIMEOUT=300000 '"$SYSDIR\cmd.exe" /D /C xcopy /E /I /Y /Q "${src}" "${dst}" < NUL'
  Pop $0
  StrCmp $0 "0" _rcx_full_${label}_staged
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__staging"
  RMDir /r "$INSTDIR\full-resources"
  MessageBox MB_ICONSTOP "${err_msg}（xcopy 退出码 $0）；原有资源保持不变。"
  Abort
_rcx_full_${label}_staged:
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro ROCKETX_SWEEP_INSTDIR_PROCESSES
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro ROCKETX_SWEEP_INSTDIR_PROCESSES
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Preparing RocketX runtime staging directory..."
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__staging"
  CreateDirectory "$LOCALAPPDATA\RocketX\resources.__staging"

  !insertmacro _ROCKETX_STAGE_FULL_DIR ocr "$INSTDIR\full-resources\ocr" "$LOCALAPPDATA\RocketX\resources.__staging\ocr" "RocketX full 安装失败：无法写入 OCR 资源"
  !insertmacro _ROCKETX_STAGE_FULL_DIR codex "$INSTDIR\full-resources\codex" "$LOCALAPPDATA\RocketX\resources.__staging\codex" "RocketX full 安装失败：无法写入 Codex 资源"
  !insertmacro _ROCKETX_STAGE_FULL_DIR node "$INSTDIR\full-resources\node" "$LOCALAPPDATA\RocketX\resources.__staging\node" "RocketX full 安装失败：无法写入 Node 资源"

  DetailPrint "Staging dsh runtime archive..."
  ClearErrors
  Rename "$INSTDIR\full-resources\dsh-runtime.tar.gz" "$LOCALAPPDATA\RocketX\resources.__staging\dsh-runtime.tar.gz"
  IfErrors 0 full_dsh_staged
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\full-resources\dsh-runtime.tar.gz" "$LOCALAPPDATA\RocketX\resources.__staging\dsh-runtime.tar.gz"
  IfErrors 0 full_dsh_staged
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__staging"
  RMDir /r "$INSTDIR\full-resources"
  MessageBox MB_ICONSTOP "RocketX full 安装失败：无法写入 DSH 运行时归档；原有资源保持不变。"
  Abort

full_dsh_staged:
  DetailPrint "Activating RocketX runtime resources..."
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__old"
  IfFileExists "$LOCALAPPDATA\RocketX\resources\*.*" full_resources_has_current full_resources_without_current

full_resources_without_current:
  RMDir "$LOCALAPPDATA\RocketX\resources"
  ClearErrors
  Rename "$LOCALAPPDATA\RocketX\resources.__staging" "$LOCALAPPDATA\RocketX\resources"
  IfErrors full_resources_activate_failed full_resources_installed

full_resources_has_current:
  ClearErrors
  Rename "$LOCALAPPDATA\RocketX\resources" "$LOCALAPPDATA\RocketX\resources.__old"
  IfErrors full_resources_swap_failed 0
  ClearErrors
  Rename "$LOCALAPPDATA\RocketX\resources.__staging" "$LOCALAPPDATA\RocketX\resources"
  IfErrors full_resources_restore_old full_resources_installed

full_resources_restore_old:
  ClearErrors
  Rename "$LOCALAPPDATA\RocketX\resources.__old" "$LOCALAPPDATA\RocketX\resources"
  IfErrors full_resources_rollback_failed full_resources_activate_failed

full_resources_swap_failed:
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__staging"
  RMDir /r "$INSTDIR\full-resources"
  MessageBox MB_ICONSTOP "RocketX full 安装失败：现有资源正在使用，无法开始升级；原有资源保持不变。"
  Abort

full_resources_activate_failed:
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__staging"
  RMDir /r "$INSTDIR\full-resources"
  MessageBox MB_ICONSTOP "RocketX full 安装失败：无法启用新资源；原有资源已恢复。"
  Abort

full_resources_rollback_failed:
  MessageBox MB_ICONSTOP "RocketX full 安装失败，且无法恢复原有资源；请重新运行 full 安装包。"
  Abort

full_resources_installed:
  CreateDirectory "$LOCALAPPDATA\RocketX"
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile.__staging"
  ClearErrors
  FileOpen $1 "$LOCALAPPDATA\RocketX\rocketx-package-profile.__staging" w
  IfErrors full_profile_open_failed
  FileWrite $1 "full"
  IfErrors full_profile_write_failed
  FileClose $1
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile"
  ClearErrors
  Rename "$LOCALAPPDATA\RocketX\rocketx-package-profile.__staging" "$LOCALAPPDATA\RocketX\rocketx-package-profile"
  IfErrors full_profile_activate_failed full_profile_installed

full_profile_write_failed:
  FileClose $1

full_profile_open_failed:
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile.__staging"
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile"
  MessageBox MB_ICONEXCLAMATION "RocketX full 已安装，但无法记录安装包形态；下次启动将自动检测内置 AI 运行时。"
  Goto full_profile_installed

full_profile_activate_failed:
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile.__staging"
  Delete "$LOCALAPPDATA\RocketX\rocketx-package-profile"
  MessageBox MB_ICONEXCLAMATION "RocketX full 已安装，但无法启用安装包形态标记；下次启动将自动检测内置 AI 运行时。"
  Goto full_profile_installed

full_profile_installed:
  DetailPrint "Cleaning up previous runtime resources..."
  RMDir /r "$LOCALAPPDATA\RocketX\resources.__old"
  RMDir /r "$INSTDIR\full-resources"
!macroend
