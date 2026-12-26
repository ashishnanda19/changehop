import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./theme/changehop.css";
import "./page.css";
import "./motion.css";
import { createRoot, hydrateRoot } from "react-dom/client";
import { startMoves } from "./moves";
import { Page } from "./Page";

// What only works with JavaScript shows itself from here on (page.css).
document.documentElement.classList.add("js");

const root = document.getElementById("root")!;
if (root.firstElementChild) hydrateRoot(root, <Page />);
else createRoot(root).render(<Page />);
requestAnimationFrame(startMoves);
