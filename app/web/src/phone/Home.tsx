/** What waits, what runs, and what came last, in every project the phone is on for. */
import { Button } from "@astryxdesign/core/Button";
import { Center } from "@astryxdesign/core/Center";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Lock } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";
import { AgentMark, ChangeMark } from "../marks";
import { Said, TroubleNote, Waiting } from "../parts";
import { useAnswer } from "../state";
import type { Changes, Project } from "../types";
import { addressOf } from "../address";
import { ago, count, rowLine } from "../words";
import { linkTo } from "./address";
import { AlertsPart } from "./AlertsPart";
import { Screen } from "./Screen";
import { StopButton } from "./StopButton";
import type { HomeView } from "./types";

export function Home({ projects, version, banner, onLock, onDone }: { projects: Project[]; version: number; banner: ReactNode; onLock: () => void; onDone: () => void }) {
  const [found, setFound] = useState<Record<string, number>>({});
  const tell = useCallback((path: string, n: number) => setFound((f) => (f[path] === n ? f : { ...f, [path]: n })), []);
  const known = projects.every((p) => p.path in found);
  const waits = projects.reduce((n, p) => n + (found[p.path] ?? 0), 0);
  return (
    <Screen banner={banner}>
      <HStack gap={3} vAlign="center" justify="between">
        <Heading level={1}>{!known ? "Looking" : waits ? count(waits, "thing waits for you", "things wait for you") : "Nothing waits for you"}</Heading>
        <IconButton label="Lock" icon={<Icon icon={Lock} size="sm" />} variant="ghost" onClick={onLock} />
      </HStack>
      {projects.length === 0 && <Text as="p" color="secondary">The phone is on for no project. Run changehop phone on in a project's folder on the computer.</Text>}
      {projects.map((p) => (
        <ProjectPart key={p.path} project={p} version={version} hasName={projects.length > 1} onFound={tell} onDone={onDone} />
      ))}
      <AlertsPart />
    </Screen>
  );
}

const Row = ({ href, mark, title, more }: { href?: string; mark: ReactNode; title: string; more: string }) => (
  <ListItem {...(href ? { href } : {})} startContent={mark} label={<Text weight="medium"><Said>{title}</Said></Text>} description={<Text type="supporting" as="p"><Said>{more}</Said></Text>} endContent={href ? <Icon icon="chevronRight" size="sm" color="secondary" /> : undefined} />
);

function ProjectPart({ project, version, hasName, onFound, onDone }: { project: Project; version: number; hasName: boolean; onFound: (path: string, n: number) => void; onDone: () => void }) {
  const home = useAnswer<HomeView>("phone.home", project.path, {}, version);
  const changes = useAnswer<Changes>("changes", project.path, {}, version);
  const trouble = home.trouble ?? changes.trouble;
  const h = home.data;
  const waiting = changes.data?.waiting;
  if (h && waiting) queueMicrotask(() => onFound(project.path, waiting.length + (h.next ? 1 : 0) + (h.job?.asks ?? 0)));
  if (trouble) return <TroubleNote trouble={trouble} />;
  if (!h || !waiting) return <Waiting label={`Loading ${project.name}`} />;

  const asks = waiting.length > 0 || h.next || (h.job && h.job.asks > 0);
  const isWorking = h.runs.length > 0 || h.job?.status === "running";
  const job = h.job && (
    <Row
      href={linkTo("job", project.path)}
      mark={<Center width="2.5rem"><Icon icon={h.job.status === "done" ? "success" : h.job.status === "running" ? "clock" : "warning"} color={h.job.status === "done" ? "success" : h.job.status === "running" ? "accent" : "warning"} /></Center>}
      title={h.job.asks ? `${h.job.title}: ${count(h.job.asks, "step needs", "steps need")} your permission` : h.job.title}
      more={`${h.job.done} of ${count(h.job.steps, "step", "steps")} done. ${h.job.task}`}
    />
  );
  return (
    <VStack gap={6} as="section">
      {hasName && <Heading level={2}>{project.name}</Heading>}
      {asks && (
        <List hasDividers edge="flush" header="Waits for your yes">
          {h.next && <Row href={linkTo("next", project.path)} mark={<AgentMark agent={h.next.to} />} title={`${h.next.to.name} can go on`} more={h.next.task ?? "The work before it is done. Look at it and start the next agent."} />}
          {waiting.map((c) => (
            <Row key={c.id} href={addressOf({ page: "change", id: c.id, project: project.path })} mark={<ChangeMark change={c} />} title={c.summary} more={rowLine(c)} />
          ))}
          {h.job && h.job.asks > 0 && job}
        </List>
      )}
      {(isWorking || (h.job && !h.job.asks)) && (
        <List hasDividers edge="flush" header="Work">
          {h.job && !h.job.asks && job}
          {h.runs.map((r) => (
            <Row key={r.id} mark={<AgentMark agent={r.agent} />} title={`${r.agent.name} is working`} more={r.about} />
          ))}
        </List>
      )}
      {(h.ended.length > 0 || h.receipts.length > 0) && (
        <List hasDividers edge="flush" header="What came last">
          {h.ended.map((r) => (
            <Row key={r.id} mark={<AgentMark agent={r.agent} />} title={r.problem ? `${r.agent.name} did not finish` : `${r.agent.name} finished its step`} more={[r.problem ?? r.says, `Branch ${r.branch}, ${ago(r.at)}`].filter(Boolean).join(" ")} />
          ))}
          {h.receipts.map((r) => (
            <Row key={r.seq} href={linkTo(`receipts/${r.seq}`, project.path)} mark={<AgentMark agent={r.agent} />} title={r.asked[0] ?? `${r.agent.name} says it is done`} more={`${r.running ? "Your commands are running" : r.short || "Nothing stands out"}. ${r.agent.name}, ${ago(r.at)}`} />
          ))}
        </List>
      )}
      {isWorking && (
        <HStack>
          <StopButton project={project} onDone={onDone} />
        </HStack>
      )}
      {!asks && !h.job && !h.runs.length && !h.receipts.length && !h.ended.length && <Text as="p" color="secondary">Nothing has happened here yet.</Text>}
    </VStack>
  );
}
