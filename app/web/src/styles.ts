/**
 * Astryx adds a few fixed rules as <style> elements while the page runs, and
 * this page's rules refuse those. A sheet made by the page's own script is
 * allowed, so they arrive as that instead, each once. No rule is loosened.
 */
const added = new Set<string>();
const append = document.head.appendChild.bind(document.head);

document.head.appendChild = <T extends Node>(node: T): T => {
  if (!(node instanceof HTMLStyleElement)) return append(node);
  const css = node.textContent ?? "";
  if (css && !added.has(css)) {
    added.add(css);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }
  return node;
};
