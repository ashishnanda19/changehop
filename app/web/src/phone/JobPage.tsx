/** A job: how far it is, what was checked, and a step that waits for permission. */
import { Button } from "@astryxdesign/core/Button";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { Token } from "@astryxdesign/core/Token";
import { VStack } from "@astryxdesign/core/VStack";
import { useState, type ReactNode } from "react";
import { AskDialog, type Asked } from "../AskDialog";
import { call, troubleOf, type Trouble } from "../core";
import { AgentMark } from "../marks";
import { Part, Said, TroubleNote, Waiting } from "../parts";
import { useAnswer } from "../state";
import type { Project } from "../types";
import { ago, count } from "../words";
import { Facts, facts, ran, Screen } from "./Screen";
import { StopButton } from "./StopButton";
import type { JobView, StepView } from "./types";

const STATUS = {
  waiting: ["Waits", "gray"],
  running: ["Working", "blue"],
  done: ["Done", "green"],
  question: ["Needs you", "yellow"],
  failed: ["Failed", "red"],
  skipped: ["Not started", "gray"],
  stopped: ["Stopped", "gray"],
} as const;

export function JobPage({ project, version, banner, onDone }: { project: Project; version: number; banner: ReactNode; onDone: () => void }) {
  const { data: job, trouble } = useAnswer<JobView>("phone.job", project.path, {}, version);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [failed, setFailed] = useState<Trouble | null>(null);
  if (!job) return <Screen hasBack banner={banner}>{trouble ? <TroubleNote trouble={trouble} /> : <Waiting label="Loading the job" />}</Screen>;
  const goOn = () =>
    call("job.continue", project.path).then(
      () => (setFailed(null), onDone()),
      (e: unknown) => setFailed(troubleOf(e)),
    );
  const isOpen = job.status === "running" || job.status === "paused";
  return (
    <Screen
      hasBack
      banner={banner}
      footer={
        isOpen ? (
          <>
            <StopButton project={project} onDone={onDone} />
            {job.status === "paused" && <Button label="Go on" variant="primary" size="lg" onClick={() => void goOn()} />}
          </>
        ) : undefined
      }
    >
      <VStack gap={1}>
        <Heading level={1} textWrap="balance">{job.title}</Heading>
        <Text color="secondary">{job.done} of {count(job.steps, "step", "steps")} done, {isOpen ? "started" : "ended"} {ago(job.at)}</Text>
      </VStack>
      {failed && <TroubleNote trouble={failed} />}
      <Text as="p"><Said>{job.task}</Said></Text>
      {job.why && <Text as="p"><Said>{job.why}</Said></Text>}
      <Part title="Steps">
        <List hasDividers edge="flush">
          {job.list.map((s) => (
            <Step key={s.n} step={s} onAllow={() => setAsked({ project: project.path, action: "job.allow", verb: "Allow", id: `step ${s.n}`, params: { job: job.seq, step: s.n, seen: s.allow } })} />
          ))}
        </List>
      </Part>
      {job.checked && <Facts title="Checked on the whole branch" facts={[...ran(job.checked.commands), ...facts("bad", job.checked.contract), ...facts("plain", job.checked.notAll)]} />}
      <Text type="supporting" as="p">The work is on the branch {job.branch}. changehop does not merge it.</Text>
      {asked && <AskDialog asked={asked} next={null} onDone={onDone} onClose={() => setAsked(null)} />}
    </Screen>
  );
}

function Step({ step: s, onAllow }: { step: StepView; onAllow: () => void }) {
  const [label, color] = STATUS[s.status];
  return (
    <ListItem
      align="start"
      startContent={<AgentMark agent={s.agent} />}
      label={
        <VStack gap={2}>
          <Text weight="medium">{s.n}. <Said>{s.task}</Said></Text>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Token label={label} color={color} />
            <Text type="supporting">{s.agent.name}{s.tries > 1 ? `, ${s.tries} tries` : ""}</Text>
          </HStack>
        </VStack>
      }
      description={
        <VStack gap={2}>
          {s.notes.map((t, i) => <Text as="p" key={i} color="primary"><Said>{t}</Said></Text>)}
          {s.questions.map((q, i) => <Text as="p" key={i} color="primary">It asks: <Said>{q}</Said></Text>)}
          {s.says && <Text type="supporting" as="p"><Said>{s.says}</Said></Text>}
          {s.files.length > 0 && <Text type="supporting" as="p">{s.files.slice(0, 6).join(", ")}{s.files.length > 6 ? ` and ${s.files.length - 6} more` : ""}</Text>}
          {s.allow && (
            <HStack>
              <Button label={`Allow step ${s.n}`} variant="primary" onClick={onAllow} />
            </HStack>
          )}
        </VStack>
      }
    />
  );
}
