/**
 * Everything that moves by itself can be stopped. The person did not want this to be seen on the page, so it
 * shows itself only to somebody who comes to it with the keyboard or a screen reader.
 */
import { Pause, Play } from "lucide-react";
import { useSyncExternalStore } from "react";

const paused = () => document.documentElement.classList.contains("is-paused");
const listen = (changed: () => void) => {
  const watch = new MutationObserver(changed);
  watch.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => watch.disconnect();
};

export function PauseButton() {
  const isPaused = useSyncExternalStore(listen, paused, () => false);
  return (
    <button type="button" className="pause needs-js" onClick={() => document.documentElement.classList.toggle("is-paused")}>
      {isPaused ? <Play aria-hidden size={14} /> : <Pause aria-hidden size={14} />}
      {isPaused ? "Play animations" : "Pause animations"}
    </button>
  );
}
