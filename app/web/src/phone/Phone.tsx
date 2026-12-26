/** The phone's page: pairing, the lock, and what waits. */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ChangePage } from "../ChangePage";
import { call, door, listen, troubleOf, type Project, type Trouble } from "../core";
import { Logo } from "../marks";
import { TroubleNote, Waiting } from "../parts";
import { useAnswer } from "../state";
import { changehopTheme } from "../theme/changehop.js";
import { placeOf } from "./address";
import { Home } from "./Home";
import { JobPage } from "./JobPage";
import { prove, unlock } from "./key";
import { NextPage } from "./NextPage";
import { Pair } from "./Pair";
import { ReceiptPage } from "./ReceiptPage";
import { Screen } from "./Screen";

door.gone = { problem: "Your computer does not answer.", next: "It may be asleep or off, or Tailscale is off on this phone. After a restart changehop answers again once an agent runs there." };
door.prove = prove;

const usePlace = () =>
  placeOf(
    useSyncExternalStore(
      (told) => {
        window.addEventListener("hashchange", told);
        return () => window.removeEventListener("hashchange", told);
      },
      () => window.location.hash,
    ),
  );

export function Phone() {
  return (
    <Theme theme={changehopTheme}>
      <VStack className="phone">{window.location.pathname === "/pair" ? <Pair /> : <Inside />}</VStack>
    </Theme>
  );
}

function Inside() {
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    door.locked = () => setIsOpen(false);
  }, []);
  return isOpen ? <Unlocked onLock={() => setIsOpen(false)} /> : <Locked onOpen={() => setIsOpen(true)} />;
}

const RETRY_MS = 3000;

function Locked({ onOpen }: { onOpen: () => void }) {
  const [isThere, setIsThere] = useState(false);
  /** Why the computer does not answer, apart from why an unlock failed: an answer takes back only the first. */
  const [away, setAway] = useState<Trouble | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [isWorking, setIsWorking] = useState(false);

  // Until the computer answers. It may just be waking up, or changehop is starting.
  useEffect(() => {
    if (isThere) return;
    let timer = 0;
    let over = false;
    const ask = () =>
      call<{ unlocked: boolean }>("hello", null, { protocol: 1 }).then(
        (r) => {
          if (over) return;
          setAway(null);
          if (r.unlocked) onOpen();
          else setIsThere(true);
        },
        (e: unknown) => {
          if (over) return;
          setAway(troubleOf(e));
          timer = window.setTimeout(ask, RETRY_MS);
        },
      );
    void ask();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [isThere, onOpen]);

  const open = async () => {
    setIsWorking(true);
    setTrouble(null);
    try {
      await unlock();
      onOpen();
    } catch (e) {
      setTrouble(troubleOf(e));
      setIsWorking(false);
      // It may have been restarted meanwhile: say hello again.
      setIsThere(false);
    }
  };
  return (
    <Center height="100%" padding={6}>
      <VStack gap={6} hAlign="center">
        <Logo isLarge />
        <VStack gap={2} hAlign="center">
          <Heading level={1}>changehop is locked</Heading>
          <Text as="p" color="secondary" justify="center" textWrap="balance">
            Unlock it with your face, your fingerprint or the phone's passcode.
          </Text>
        </VStack>
        {(away ?? trouble) && <TroubleNote trouble={(away ?? trouble)!} />}
        <Button variant="primary" size="lg" label="Unlock" onClick={() => void open()} isDisabled={!isThere && !isWorking} isLoading={isWorking} />
      </VStack>
    </Center>
  );
}

function Unlocked({ onLock }: { onLock: () => void }) {
  const place = usePlace();
  const [version, setVersion] = useState(0);
  const [connected, setConnected] = useState(true);
  const again = useCallback(() => setVersion((v) => v + 1), []);
  const { data, trouble } = useAnswer<{ projects: Project[] }>("projects", null, {}, version);

  // A phone stops a page it does not show, and cuts its connection: start both again.
  useEffect(() => {
    let stop: (() => void) | null = null;
    const start = () => {
      stop?.();
      stop = listen({
        changed: again,
        connected: (yes) => {
          setConnected(yes);
          if (yes) again();
          // Cut off because it was not used for a while? Then nothing stays on the screen (door.locked).
          else call("projects", null, {}, true).catch(() => undefined);
        },
      });
    };
    const seen = () => {
      if (document.visibilityState === "visible") {
        start();
        again();
      }
    };
    start();
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      stop?.();
    };
  }, [again]);

  const key = JSON.stringify(place);
  useEffect(() => {
    const heading = document.querySelector<HTMLElement>("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }, [key]);

  const lock = () => void call("lock").catch(() => undefined).finally(onLock);
  const offline = connected ? null : <Banner container="section" status="warning" title="Your computer does not answer" description="What you see may be old. It may be asleep, or the connection is gone." />;

  if (trouble) return <Screen banner={offline}><TroubleNote trouble={trouble} /></Screen>;
  if (!data) return <Screen banner={offline}><Waiting label="Loading your projects" /></Screen>;
  const project = place.page === "home" ? undefined : data.projects.find((p) => p.path === place.project);
  if (place.page === "home" || !project) return <Home projects={data.projects} version={version} banner={offline} onLock={lock} onDone={again} />;
  if (place.page === "change") return <>{offline}<ChangePage key={key} project={project} id={place.id} version={version} onDone={again} isPhone /></>;
  if (place.page === "receipt") return <ReceiptPage project={project} seq={place.seq} version={version} banner={offline} />;
  const At = place.page === "next" ? NextPage : JobPage;
  return <At project={project} version={version} banner={offline} onDone={again} />;
}
