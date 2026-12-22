/** The executable name and ordered search locations, without any private environment values. */
export function commandSearch(name, windows) {
  const folders = windows ? [
    { variable: "LOCALAPPDATA", path: "Microsoft\\WindowsApps" },
    { variable: "ProgramFiles", path: "GitHub CLI" },
    { variable: "ProgramFiles", path: "Git\\cmd" }
  ] : [{ path: "/opt/homebrew/bin" }, { path: "/usr/local/bin" }];
  return { file: windows ? `${name}.exe` : name, folders: [{ variable: "PATH" }, ...folders] };
}
