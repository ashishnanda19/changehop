/** What an agent says it did, and what of that is proven. */
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import type { ReactNode } from "react";
import { AgentMark } from "../marks";
import { TroubleNote, Waiting } from "../parts";
import { useAnswer } from "../state";
import type { Project } from "../types";
import { ago } from "../words";
import { Facts, facts, ran, Screen, Words } from "./Screen";
import type { HomeView } from "./types";

export function ReceiptPage({ project, seq, version, banner }: { project: Project; seq: number; version: number; banner: ReactNode }) {
  const { data, trouble } = useAnswer<HomeView>("phone.home", project.path, {}, version);
  if (!data) return <Screen hasBack banner={banner}>{trouble ? <TroubleNote trouble={trouble} /> : <Waiting label="Loading the receipt" />}</Screen>;
  const r = data.receipts.find((x) => x.seq === seq);
  if (!r) return <Screen hasBack banner={banner}><Heading level={1}>Newer receipts came</Heading><Text as="p">See this one on the computer with changehop receipt {seq}.</Text></Screen>;
  return (
    <Screen hasBack banner={banner}>
      <HStack gap={4} vAlign="start">
        <AgentMark agent={r.agent} />
        <VStack gap={1}>
          <Heading level={1} textWrap="balance">{r.agent.name} says it is done</Heading>
          <Text color="secondary">{r.running ? "Your commands are running" : `Receipt ${r.seq}`}, {ago(r.at)}</Text>
        </VStack>
      </HStack>
      <Words title="What you asked" texts={r.asked} />
      <Words title="What it says" texts={r.message ? [r.message] : []} />
      <Facts title="Look at this" facts={facts("look", r.look)} />
      <Facts title="Your commands" facts={ran(r.commands)} />
      <Facts title="Proven" facts={facts("good", r.proven)} />
      <Facts title="Not proven" facts={facts("plain", r.notProven)} />
    </Screen>
  );
}
