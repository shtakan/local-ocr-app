; Хуки NSIS для установщика Local OCR.
;
; Зачем этот файл: после удаления приложения ярлык в меню «Пуск» оставался,
; потому что проверка IsShortcutTarget в шаблоне Tauri v2 не срабатывает
; (сравнение пути ярлыка с $INSTDIR\local-ocr-app.exe всегда даёт 0).
; Здесь ярлыки удаляются по имени до удаления файлов приложения, а действие
; выполняется только если наш exe действительно лежит в $INSTDIR.

!macro NSIS_HOOK_PREUNINSTALL
  ${If} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro MUI_STARTMENU_GETFOLDER Application $AppStartMenuFolder
    Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  ${EndIf}
!macroend
