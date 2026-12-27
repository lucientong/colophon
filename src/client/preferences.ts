export type Theme = "auto" | "light" | "dark";
export type OwnerView = "catalog" | "study";

type Preferences = {
  "colophon.owner.scan": "local" | "auto";
  "colophon.owner.references": "on" | "off";
  "colophon.theme": Theme;
  "colophon.owner.view": OwnerView;
};

export function remember<K extends keyof Preferences>(key: K, value: Preferences[K]) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preferences still work for this session when storage is unavailable.
  }
}

function read(key: keyof Preferences) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function readOwnerView(): OwnerView {
  return read("colophon.owner.view") === "study" ? "study" : "catalog";
}

export function parseTheme(value: string | null): Theme {
  if (value === "light" || value === "day") return "light";
  if (value === "dark" || value === "night") return "dark";
  return "auto";
}

export function readTheme() {
  return parseTheme(read("colophon.theme"));
}

export function readReferencePreference() {
  return read("colophon.owner.references") === "on";
}

export function readScanMode(): "auto" | "" {
  return read("colophon.owner.scan") === "local" ? "" : "auto";
}
