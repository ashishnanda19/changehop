/** The page the QR code in the terminal opens: make a key, use it once, compare four digits. */
import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useEffect, useState } from "react";
import { call, troubleOf, type Trouble } from "../core";
import { Logo } from "../marks";
import { TroubleNote } from "../parts";
import { makeKey, offerKey, type MadeKey } from "./key";

const ASK_MS = 1000;

export function Pair() {
  // The part after # never leaves the phone by itself: it is sent only in the page's own calls.
  const [key] = useState(() => window.location.hash.slice(1));
  const [made, setMade] = useState<MadeKey | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [end, setEnd] = useState<"paired" | "refused" | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [isWorking, setIsWorking] = useState(false);

  useEffect(() => {
    if (!code || end) return;
    const timer = setInterval(() => {
      call<{ state: string }>("pair.state", null, { key }).then(
        ({ state }) => (state === "paired" || state === "refused") && setEnd(state),
        // The computer closes this page some seconds after the yes.
        () => undefined,
      );
    }, ASK_MS);
    return () => clearInterval(timer);
  }, [code, end, key]);

  const step = async (run: () => Promise<void>) => {
    setIsWorking(true);
    setTrouble(null);
    try {
      await run();
    } catch (e) {
      setTrouble(troubleOf(e));
    }
    setIsWorking(false);
  };

  let title = "Pair this phone";
  let text = "Your phone makes a key that only it has. From then on it can approve what your coding agents did, each time after its face or fingerprint check, or its passcode.";
  let button = <Button variant="primary" size="lg" label="Make the key" isLoading={isWorking} onClick={() => void step(async () => setMade(await makeKey(key)))} />;
  if (end === "paired") {
    title = "This phone is paired";
    text = "Open the page, and add it to your Home Screen with the browser's Share or menu button. On an iPhone, alerts work only when you open it from there.";
    button = <Button variant="primary" size="lg" label="Open changehop" href="/" />;
  } else if (end === "refused") {
    title = "Nothing was paired";
    text = "The computer said that the digits were not the same. Run `changehop phone on` there again if you want to try once more. You can delete this phone's new passkey for changehop.".replaceAll("`", "");
    button = <></>;
  } else if (code) {
    title = "Are these the digits on your computer?";
    text = "Answer there, in the terminal.";
    button = <></>;
  } else if (made) {
    title = "The key is made";
    text = "Use it once, so that your computer knows it. Then both show four digits.";
    button = <Button variant="primary" size="lg" label="Show the digits" isLoading={isWorking} onClick={() => void step(async () => setCode(await offerKey(key, made)))} />;
  }
  return (
    <Center height="100%" padding={6}>
      <VStack gap={6} hAlign="center" aria-live="polite">
        <Logo isLarge />
        <VStack gap={2} hAlign="center">
          <Heading level={1} justify="center">{title}</Heading>
          {code && !end && <Text type="display-1" className="digits">{code}</Text>}
          <Text as="p" color="secondary" justify="center" textWrap="pretty">{text}</Text>
        </VStack>
        {trouble && <TroubleNote trouble={trouble} />}
        {button}
      </VStack>
    </Center>
  );
}
