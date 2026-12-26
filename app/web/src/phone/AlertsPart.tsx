/** Turning alerts on and off. They belong to the phone, not to a project. */
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { useEffect, useState } from "react";
import { call, troubleOf, type Trouble } from "../core";
import { Part, TroubleNote } from "../parts";
import { ago } from "../words";
import { alertsOff, alertsOn, canAlert, isOnHomeScreen, type Alerts } from "./key";

export function AlertsPart() {
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [isWorking, setIsWorking] = useState(false);
  useEffect(() => {
    call<Alerts>("alerts", null, {}, true).then(setAlerts, () => undefined);
  }, []);
  if (!alerts) return null;
  const run = async (what: Promise<Alerts>) => {
    setIsWorking(true);
    setTrouble(null);
    await what.then(setAlerts, (e: unknown) => setTrouble(troubleOf(e)));
    setIsWorking(false);
  };
  let text = "Get an alert when something needs your yes or an agent is finished. It says only that, and goes through the push service of this phone's browser.";
  if (alerts.on) text = `On, through ${alerts.by}. They say only that something waits or is finished.${alerts.last ? ` The last one was ${alerts.last.ok ? "sent" : "not sent"} ${ago(alerts.last.at)}.` : ""}`;
  else if (!canAlert()) text = isOnHomeScreen() ? "This phone's browser has no alerts for pages. An iPhone needs iOS 16.4 or newer." : "Add this page to your Home Screen with the browser's Share or menu button, and open it from there: then you can turn alerts on.";
  return (
    <Part title="Alerts">
      <Text as="p" color="secondary">{text}</Text>
      {trouble && <TroubleNote trouble={trouble} />}
      {(alerts.on || canAlert()) && (
        <HStack>
          <Button label={alerts.on ? "Turn alerts off" : "Turn alerts on"} isLoading={isWorking} onClick={() => void run(alerts.on ? alertsOff() : alertsOn(alerts.key))} />
        </HStack>
      )}
    </Part>
  );
}
