/** True when the app runs on macOS. */
export const IS_MAC = /Macintosh|Mac OS X/.test(navigator.userAgent);

/** Where remembered passwords are kept, as the user knows it. */
export const PASSWORD_STORE = IS_MAC ? "macOS Keychain" : "Windows Credential Manager";

/**
 * Shortcut text for this computer: "Ctrl+S" stays as it is on Windows and reads "⌘+S" on a
 * Mac. Ctrl+Space (suggestions) uses the Control key on both.
 */
export function shortcutLabel(text: string): string {
  return IS_MAC ? text.replace(/\bCtrl\b(?!\+Space)/g, "⌘") : text;
}
