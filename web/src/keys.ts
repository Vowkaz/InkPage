/** Shortcuts as the keys of this computer are called. */
const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const KEYS = {
  bold: 'Mod+B', italic: 'Mod+I', underline: 'Mod+U', strike: 'Mod+Shift+S', sup: 'Mod+.', sub: 'Mod+,',
  bullet: 'Mod+Shift+8', number: 'Mod+Shift+7', clause: 'Mod+Shift+9', link: 'Mod+K', pageBreak: 'Mod+Enter',
  find: 'Mod+F', undo: 'Mod+Z', redo: 'Mod+Shift+Z', cut: 'Mod+X', copy: 'Mod+C', paste: 'Mod+V',
} as const
export type Key = keyof typeof KEYS
export const keysOf = (k: Key) => (mac ? KEYS[k].replace('Mod+', '⌘').replace('Shift+', '⇧') : KEYS[k].replace('Mod', 'Ctrl'))
/** What a button does, and how to do it without the button. */
export const hint = (label: string, k: Key) => `${label} (${keysOf(k)})`
