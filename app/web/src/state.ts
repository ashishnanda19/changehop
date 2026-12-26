/** What the page knows, and when it asks again. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { routeOf, type Route } from "./address";
import { call, troubleOf, type Trouble } from "./core";

export function useRoute(): Route {
  const hash = useSyncExternalStore(
    (told) => {
      window.addEventListener("hashchange", told);
      return () => window.removeEventListener("hashchange", told);
    },
    () => window.location.hash,
  );
  return routeOf(hash);
}

export interface Answer<T> {
  /** null until the first answer. It stays while the page asks again. */
  data: T | null;
  trouble: Trouble | null;
  /** A newer question than the one that `data` answers is on its way. */
  isAsking: boolean;
}

/**
 * Ask the core, and ask again when `version` goes up. An answer to an older
 * question is dropped, so the page never shows one project's facts under
 * another's name.
 */
export function useAnswer<T>(name: string | null, project: string | null, params: Record<string, unknown>, version: number): Answer<T> {
  const key = JSON.stringify([name, project, params]);
  const [state, setState] = useState<{ key: string; version: number; data: T | null; trouble: Trouble | null }>({ key: "", version: -1, data: null, trouble: null });
  const latest = useRef(0);
  const asked = useRef("");
  const ask = useCallback(async () => {
    if (name === null) return;
    const mine = ++latest.current;
    // Asking the same again is the page's own doing: it does not keep a phone unlocked.
    const isQuiet = asked.current === key;
    asked.current = key;
    try {
      const data = await call<T>(name, project, params, isQuiet);
      if (mine === latest.current) setState({ key, version, data, trouble: null });
    } catch (e) {
      if (mine === latest.current) setState({ key, version, data: null, trouble: troubleOf(e) });
    }
    // `key` stands for the name, the project and the params.
  }, [key, version]);
  useEffect(() => {
    void ask();
    return () => void latest.current++;
  }, [ask]);
  const current = state.key === key;
  return { data: current ? state.data : null, trouble: current ? state.trouble : null, isAsking: !current || state.version !== version };
}

/** The width of an element, for a drawing that is laid out for the room there is. */
export function useWidth(): [(node: Element | null) => void, number] {
  const [width, setWidth] = useState(0);
  const watching = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: Element | null) => {
    watching.current?.disconnect();
    if (!node) return;
    watching.current = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
    watching.current.observe(node);
  }, []);
  return [ref, width];
}
