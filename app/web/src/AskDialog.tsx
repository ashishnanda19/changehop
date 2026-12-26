/** The one place where the person says yes. The sentence is the core's, and nothing is done before the button. */
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack } from "@astryxdesign/core/HStack";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { useEffect, useState } from "react";
import { answer, ask, type Question } from "./ask";
import { call, door, troubleOf, type Agent, type Done, type Trouble } from "./core";
import { AgentMark, ChangeShape } from "./marks";
import { Said, TroubleNote } from "./parts";

export interface Asked {
  project: string;
  action: keyof typeof DONE;
  params: Record<string, unknown>;
  /** What it is about, as in "Approve c3". */
  id: string;
  /** The words on the button. */
  verb: string;
}

const DONE = { approve: "Approved", reject: "Rejected", send: "Sent", undo: "Taken back", "next.start": "Started", "job.allow": "Allowed" };

export function AskDialog({ asked, next, onDone, onClose }: { asked: Asked; next: string | null; onDone: () => void; onClose: (done: boolean) => void }) {
  const [question, setQuestion] = useState<Question | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [passphrase, setPassphrase] = useState("");
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let gone = false;
    ask(call, asked.project, asked.action, asked.params).then(
      (q) => gone || setQuestion(q),
      (e: unknown) => gone || setTrouble(troubleOf(e)),
    );
    return () => void (gone = true);
  }, [asked]);

  const confirm = async () => {
    if (!question || working || (question.passphrase && !passphrase)) return;
    setWorking(true);
    setTrouble(null);
    try {
      const reply = await answer(call, question, passphrase, door.prove);
      if ("again" in reply) {
        setQuestion(reply.again);
        setIsNew(true);
      } else {
        setDone(reply.done);
        onDone();
      }
    } catch (e) {
      setTrouble(troubleOf(e));
    }
    setPassphrase("");
    setWorking(false);
  };

  const close = () => working || onClose(done !== null);
  return (
    <Dialog isOpen onOpenChange={(open) => open || close()} purpose="form" width={480}>
      <Layout
        height="auto"
        header={<DialogHeader title={done ? `${DONE[asked.action]} ${asked.id}` : `${asked.verb} ${asked.id}`} onOpenChange={close} />}
        content={
          <LayoutContent>
            {done ? (
              <Outcome done={done} asked={asked} />
            ) : (
              <VStack gap={4}>
                {trouble && <TroubleNote trouble={trouble} />}
                {isNew && <Banner status="warning" title="Something changed while you decided" description="Nothing was done. This is what would happen now." />}
                <Text as="p" aria-live="polite">
                  {question ? <Said>{question.say}</Said> : trouble ? "Nothing was done." : "Asking changehop what would happen"}
                </Text>
                {question?.passphrase && <TextInput type="password" label="Passphrase" description="It proves that this is you, and it is not kept" value={passphrase} onChange={setPassphrase} onEnter={() => void confirm()} hasAutoFocus autoComplete="off" />}
              </VStack>
            )}
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} justify="end">
              {done ? (
                <>
                  {next && <Button label="Next change" href={next} onClick={() => onClose(true)} />}
                  <Button variant="primary" label="Done" onClick={() => onClose(true)} />
                </>
              ) : (
                <>
                  <Button label="Cancel" onClick={close} isDisabled={working} />
                  <Button variant={asked.action === "reject" || asked.action === "undo" ? "destructive" : "primary"} label={asked.verb} onClick={() => void confirm()} isLoading={working} isDisabled={!question || (question.passphrase && !passphrase)} />
                </>
              )}
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

/** What the core did, in its words. It never says that an agent has read the change. */
function Outcome({ done, asked }: { done: Done; asked: Asked }) {
  const sent: (Agent & { how: string })[] = done.sent ?? (done.to && done.how ? [{ ...done.to, how: done.how }] : []);
  const plain = [...(done.refused?.length ? [`Also rejected: ${done.refused.join(", ")}`] : []), ...(done.replaced?.length ? [`Replaced: ${done.replaced.join(", ")}`] : [])];
  return (
    <VStack gap={4}>
      {sent.length > 0 && (
        <svg className="landing" viewBox="0 0 240 88" aria-hidden="true">
          <path className="landing-arc" d="M50 48C76 8 164 4 200 44" />
          <circle className="landing-from" cx="36" cy="66" r="18" />
          <ChangeShape change={{ id: asked.id, breaking: false, status: "approved" }} sent x={204} y={66} />
        </svg>
      )}
      <Text as="p"><Said>{done.text}</Said></Text>
      {(sent.length > 0 || !!done.notSent?.length) && (
        <List hasDividers edge="flush">
          {sent.map((a) => (
            <ListItem key={a.id} startContent={<AgentMark agent={a} />} label={<Text weight="medium">{a.name}</Text>} description={<Text type="supporting" as="p"><Said>{a.how}</Said></Text>} />
          ))}
          {done.notSent?.map((a) => (
            <ListItem key={a.id} startContent={<AgentMark agent={a} />} label={<Text weight="medium">{a.name}</Text>} description={<Text type="supporting" as="p">Not sent: <Said>{a.why}</Said></Text>} />
          ))}
        </List>
      )}
      {plain.map((line) => (
        <Text key={line} color="secondary">
          {line}
        </Text>
      ))}
    </VStack>
  );
}
