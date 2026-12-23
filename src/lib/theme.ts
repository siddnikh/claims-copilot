export type ThemeChoice = "system" | "light" | "dark";

export const THEME_STORAGE_KEY = "cc-theme";

// Runs before first paint (inlined in the root layout's <head>) so dark mode never flashes light.
export const themeInitScript = `(function(){try{var t=localStorage.getItem("${THEME_STORAGE_KEY}")||"system";var d=t==="dark"||(t==="system"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d)}catch(e){}})();`;
