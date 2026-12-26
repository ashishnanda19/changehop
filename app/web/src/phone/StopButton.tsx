/** Stop needs no signature: it is always safe. It asks once, because a thumb slips. */
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useState } from "react";
import { call, troubleOf, type Project, type Trouble } from "../core";
import { TroubleNote } from "../parts";

export function StopButton({ project, onDone }: { project: Project; onDone: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const stop = async () => {
    setIsWorking(true);
    setTrouble(null);
    try {
      await call("stop", project.path);
      setIsOpen(false);
      onDone();
    } catch (e) {
      setTrouble(troubleOf(e));
    }
    setIsWorking(false);
  };
  return (
    <>
      <Button label="Stop" variant="destructive" size="lg" onClick={() => setIsOpen(true)} />
      <Dialog isOpen={isOpen} onOpenChange={(open) => !isWorking && setIsOpen(open)} purpose="form" width={480}>
        <Layout
          height="auto"
          header={<DialogHeader title={`Stop the work in ${project.name}`} onOpenChange={setIsOpen} />}
          content={
            <LayoutContent>
              <VStack gap={4}>
                {trouble && <TroubleNote trouble={trouble} />}
                <Text as="p">The agents changehop started here stop now, and a job ends. What they finished stays on its branch. A session you opened yourself is not closed.</Text>
              </VStack>
            </LayoutContent>
          }
          footer={
            <LayoutFooter>
              <HStack gap={2} justify="end">
                <Button label="Cancel" onClick={() => setIsOpen(false)} isDisabled={isWorking} />
                <Button label="Stop" variant="destructive" onClick={() => void stop()} isLoading={isWorking} />
              </HStack>
            </LayoutFooter>
          }
        />
      </Dialog>
    </>
  );
}
