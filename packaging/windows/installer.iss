; Flickr Manager installer, built by the Release workflow with Inno Setup 6:
;   iscc /DAppVersion=1.2.0 /DArch=x64 /DSourceDir=<folder with the app> /DOutputDir=<folder> installer.iss
; It installs for the current user only (no administrator prompt) into %LOCALAPPDATA%\Programs,
; which also lets the in-app updater replace app files later.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef Arch
  #define Arch "x64"
#endif
#ifndef SourceDir
  #define SourceDir "..\..\dist\Flickr Manager"
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist"
#endif

#if Arch == "arm64"
  #define ArchLabel "ARM64"
  #define ArchAllowed "arm64"
#else
  #define ArchLabel "x64"
  #define ArchAllowed "x64compatible"
#endif

[Setup]
AppId={{6E3C2B7A-58D4-4E0F-9C1B-2F8A7D41C9E3}
AppName=Flickr Manager
AppVersion={#AppVersion}
AppVerName=Flickr Manager {#AppVersion}
AppPublisher=Zac Morgan
AppPublisherURL=https://github.com/zzm6899/flickr-manager
AppSupportURL=https://github.com/zzm6899/flickr-manager/issues
AppUpdatesURL=https://github.com/zzm6899/flickr-manager/releases
VersionInfoVersion={#AppVersion}
VersionInfoProductName=Flickr Manager
VersionInfoDescription=Flickr Manager installer
DefaultDirName={autopf}\Flickr Manager
DefaultGroupName=Flickr Manager
DisableProgramGroupPage=yes
DisableDirPage=yes
DisableReadyPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed={#ArchAllowed}
ArchitecturesInstallIn64BitMode={#ArchAllowed}
; Setup asks you to quit Flickr Manager first if it's running.
AppMutex=FlickrManager.TrayApp
CloseApplications=yes
RestartApplications=no
SetupIconFile=flickr-manager.ico
UninstallDisplayIcon={app}\Flickr Manager.exe
UninstallDisplayName=Flickr Manager
WizardStyle=modern
Compression=lzma2/max
SolidCompression=yes
OutputDir={#OutputDir}
OutputBaseFilename=Flickr-Manager-Setup-Windows-{#ArchLabel}
MinVersion=10.0

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Flickr Manager"; Filename: "{app}\Flickr Manager.exe"; Comment: "Organise your Flickr library"
Name: "{autodesktop}\Flickr Manager"; Filename: "{app}\Flickr Manager.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Flickr Manager.exe"; Description: "{cm:LaunchProgram,Flickr Manager}"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; Files the in-app updater added or backed up. Saved sign-ins (in %LOCALAPPDATA%\Flickr Manager) are kept.
Type: filesandordirs; Name: "{app}"
