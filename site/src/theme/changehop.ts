import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

/**
 * The website's own colours: thin lines, what is new or broken, and Hop. Where there are two, the first is for
 * white cards and the second for the blue page.
 */
const OWN: Record<string, string | [light: string, dark: string]> = {
  "--ink": "#0E1120",
  "--white": "#FFFFFF",
  "--blue": "#2F46D8",
  "--blue-deep": "#1F30B2",
  "--peach": "#FFD2B0",
  "--line": ["#E6E8EF", "#FFFFFF2E"],
  "--soft": ["#F7F8FB", "#FFFFFF17"],
  "--quiet": ["#62677A", "#CBD5FF"],
  "--add": "#12693F",
  "--add-back": "#E9F7F0",
  "--cut": "#A3211A",
  "--cut-back": "#FDEFEE",
  "--line-strong": ["#C3C8DA", "#FFFFFF66"],
  // Hop, and the part of a job that Claude Code did.
  "--hop-skin": "#FFCF4D",
  "--hop-shade": "#EFAE24",
  "--hop-pink": "#FF9E8A",
  "--clay": "#D97757",
  // A Mac's window buttons, and its folders.
  "--mac-red": "#FF5F57",
  "--mac-yellow": "#FEBC2E",
  "--mac-green": "#28C840",
  "--mac-folder": "#62B9F2",
  "--mac-folder-back": "#3A97DB",
};

/**
 * The Mac app's colours (app/macos/Sources/Changehop/Theme.swift) on Astryx's
 * neutral theme. Built by `npm run theme`.
 */
export const changehopTheme = defineTheme({
  name: "changehop",
  extends: neutralTheme,
  // A page to read, not an app: the text is a step larger.
  typography: {
    scale: { base: 16, ratio: 1.1736 },
    body: { family: "Geist Variable", fallbacks: "ui-sans-serif, system-ui, sans-serif" },
    heading: { family: "Geist Variable", fallbacks: "ui-sans-serif, system-ui, sans-serif" },
    code: { family: "Geist Mono Variable", fallbacks: "ui-monospace, SFMono-Regular, Menlo, monospace" },
  },
  tokens: {
    "--color-accent": ["#2F46D8", "#4960F2"],
    "--color-accent-muted": ["#2F46D81A", "#6278FF2E"],
    "--color-on-accent": ["#FFFFFF", "#FFFFFF"],
    "--color-text-accent": ["#2A3EC2", "#DCE3FF"],
    "--color-icon-accent": ["#2F46D8", "#8C9BFF"],
    "--color-text-primary": ["#0E1120", "#FFFFFF"],
    "--color-text-secondary": ["#565B6E", "#CBD5FF"],
    "--color-icon-primary": ["#11131E", "#F5F6FC"],
    "--color-icon-secondary": ["#62677F", "#9CA2BB"],
    "--color-background-body": ["#FFFFFF", "#1F30B2"],
    "--color-background-surface": ["#FFFFFF", "#182378"],
    "--color-background-card": ["#FFFFFF", "#182378"],
    "--color-background-popover": ["#FFFFFF", "#20232F"],
    "--color-background-muted": ["#141A460D", "#FFFFFF0D"],
    "--color-border": ["#181E5A1C", "#FFFFFF1A"],
    // A field's edge has to be seen: 3 to 1 or more against the page.
    "--color-border-control": ["#868BA2", "#747A95"],
    "--color-border-emphasized": ["#181E5A33", "#FFFFFF33"],
    "--color-background-red": ["#D6302614", "#FF6B5E26"],
    "--color-text-red": ["#A3211A", "#FF9387"],
    "--color-background-green": ["#14965A1F", "#3DDC9724"],
    "--color-text-green": ["#12693F", "#62E6AD"],
    "--color-background-yellow": ["#EBA01E24", "#FFB54721"],
    "--color-text-yellow": ["#7A4A00", "#FFC56E"],
    "--color-background-blue": ["#2F46D81A", "#6278FF2E"],
    "--color-text-blue": ["#2A3EC2", "#A9B4FF"],
    ...OWN,
  },
});
