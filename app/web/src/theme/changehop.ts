import { defineTheme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral";

/**
 * The Mac app's colours (app/macos/Sources/Changehop/Theme.swift) on Astryx's
 * neutral theme. Built by `npm run theme`: an unbuilt theme adds styles while
 * the page runs, and the page's rules refuse that.
 */
export const changehopTheme = defineTheme({
  name: "changehop",
  extends: neutralTheme,
  tokens: {
    "--color-accent": ["#2F46D8", "#4960F2"],
    "--color-accent-muted": ["#2F46D81A", "#6278FF2E"],
    "--color-on-accent": ["#FFFFFF", "#FFFFFF"],
    "--color-text-accent": ["#2A3EC2", "#A9B4FF"],
    "--color-icon-accent": ["#2F46D8", "#8C9BFF"],
    "--color-text-primary": ["#11131E", "#F5F6FC"],
    "--color-text-secondary": ["#474C61", "#BCC1D6"],
    "--color-icon-primary": ["#11131E", "#F5F6FC"],
    "--color-icon-secondary": ["#62677F", "#9CA2BB"],
    "--color-background-body": ["#F7F8FB", "#12141D"],
    "--color-background-surface": ["#FFFFFF", "#191B26"],
    "--color-background-card": ["#FFFFFF", "#191B26"],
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
  },
});
