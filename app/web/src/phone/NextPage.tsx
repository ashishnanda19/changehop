/** The next step: what is handed over, and how the agent would run. As `changehop next` shows it. */
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useState, type ReactNode } from "react";
import { AskDialog, type Asked } from "../AskDialog";
import { AgentMark } from "../marks";
import { TroubleNote, Waiting } from "../parts";
import { useAnswer } from "../state";
import type { Project } from "../types";
import { ago } from "../words";
import { Facts, facts, Screen, Words } from "./Screen";
import type { NextView } from "./types";

export function NextPage({ project, version, banner, onDone }: { project: Project; version: number; banner: ReactNode; onDone: () => void }) {
  const { data: n, trouble } = useAnswer<NextView>("phone.next", project.path, {}, version);
  const [asked, setAsked] = useState<Asked | null>(null);
  // The answer to the yes stays, although by then no step is ready any more.
  const dialog = asked && <AskDialog asked={asked} next={null} onDone={onDone} onClose={(done) => (setAsked(null), done && (window.location.hash = "#/"))} />;
  if (trouble) return <Screen hasBack banner={banner}><Heading level={1}>The next step</Heading>{!asked && <TroubleNote trouble={trouble} />}{dialog}</Screen>;
  if (!n) return <Screen hasBack banner={banner}><Waiting label="Loading the next step" />{dialog}</Screen>;
  const start = () => setAsked({ project: project.path, action: "next.start", verb: "Start", id: n.to.name, params: { seq: n.seq, seen: n.seen } });
  return (
    <Screen hasBack banner={banner} footer={<Button label={`Start ${n.to.name}`} variant="primary" size="lg" onClick={start} />}>
      <HStack gap={4} vAlign="start">
        <AgentMark agent={n.to} />
        <VStack gap={1}>
          <Heading level={1} textWrap="balance">{n.to.name} can go on</Heading>
          <Text color="secondary">{n.from.name} says it is done, {ago(n.at)}</Text>
        </VStack>
      </HStack>
      <Words title={`What ${n.to.name} would do`} texts={[n.task]} />
      <Words title="What you asked before" texts={n.asked} />
      <Words title={`What ${n.from.name} says it did`} texts={n.says} />
      <Facts title="Checked" facts={[...facts("look", n.look), ...facts("good", n.proven)]} />
      <Facts title="How it runs" facts={n.how.map((h) => ({ tone: h.isWarning ? "look" : "plain", text: h.text }))} />
      {dialog}
    </Screen>
  );
}
