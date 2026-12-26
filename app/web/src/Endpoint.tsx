/** One endpoint: what you send and get back, and what is different from the version the other agents have. */
import { Card } from "@astryxdesign/core/Card";
import { HStack } from "@astryxdesign/core/HStack";
import { StackItem } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { VisuallyHidden } from "@astryxdesign/core/VisuallyHidden";
import { VStack } from "@astryxdesign/core/VStack";
import type { Endpoint, Field, Shape } from "./types";

const ROW = 32;
const GAP = 4;
const HOP = 72;
/** Longer than this, a field takes more than one line. Nothing the person approves is cut off. */
const LONG = 26;

/** What is new is only known while the change waits: later the other agents have it. */
export function EndpointCard({ endpoint: e, waits }: { endpoint: Endpoint; waits: boolean }) {
  return (
    <Card padding={5}>
      <VStack gap={4}>
        <HStack gap={3} justify="between" vAlign="center" wrap="wrap">
          <Text type="code" weight="semibold" wordBreak="break-word">
            {e.method} {e.path}
          </Text>
          {(e.comparedWith || waits) && <Text type="supporting">{e.comparedWith ? `Compared with ${e.comparedWith}` : "New to the other agents"}</Text>}
        </HStack>
        {e.request.fields?.length !== 0 && <ShapeRows title="You send" shape={e.request} compared={e.comparedWith !== null} />}
        <ShapeRows title="You get back" shape={e.response} compared={e.comparedWith !== null} />
        {e.note && !e.response.fields && !e.request.fields && <Text type="supporting">{e.note}</Text>}
      </VStack>
    </Card>
  );
}

function ShapeRows({ title, shape, compared }: { title: string; shape: Shape; compared: boolean }) {
  if (!shape.fields) {
    return (
      <VStack gap={2}>
        <Text type="label">{title}</Text>
        <Text type="code" color="secondary" as="p" wordBreak="break-word">
          {shape.text}
        </Text>
      </VStack>
    );
  }
  if (!compared || shape.fields.every((f) => f.state === "same")) return <Column title={title} fields={shape.fields} side="only" />;
  const old = shape.fields.filter((f) => f.state !== "added");
  const next = shape.fields.filter((f) => f.state !== "removed");
  const isLong = shape.fields.some((f) => f.name.length + Math.max(f.type.length, f.was?.length ?? 0) > LONG);
  return (
    <HStack gap={0} className={isLong ? "compare is-long" : "compare"} vAlign={isLong ? "start" : "end"}>
      <StackItem size="fill">
        <Column title={`${title}, before`} fields={old} side="before" rows={next.length} />
      </StackItem>
      <Hop from={old.findIndex((f) => f.state !== "same")} to={next.findIndex((f) => f.state !== "same")} rows={Math.max(old.length, next.length)} />
      <StackItem size="fill">
        <Column title="After" fields={next} side="after" rows={old.length} />
      </StackItem>
    </HStack>
  );
}

const WORDS = { same: "", added: ", new", removed: ", removed", changed: ", type changed" };

function Column({ title, fields, side, rows = 0 }: { title: string; fields: Field[]; side: "before" | "after" | "only"; rows?: number }) {
  const lines = Math.max(fields.length, rows, 1);
  return (
    <VStack gap={2}>
      <Text type="label">{title}</Text>
      <VStack gap={1} as="ul" className="fields" minHeight={lines * ROW + (lines - 1) * GAP}>
        {fields.length === 0 && (
          <HStack as="li" className="field" vAlign="center">
            <Text color="secondary">Nothing</Text>
          </HStack>
        )}
        {fields.map((f) => {
          const marked = side !== "only" && f.state !== "same";
          return (
            <HStack key={f.name} as="li" gap={2} vAlign="center" className={`field${marked ? ` field-${side}` : ""}`}>
              <Text type="code" color="inherit" hasStrikethrough={marked && side === "before" && f.state === "removed"}>
                {f.name}
              </Text>
              <Text type="code" color="inherit" className="field-type">
                {side === "before" ? (f.was ?? f.type) : f.type}
              </Text>
              {marked && <VisuallyHidden>{WORDS[f.state]}</VisuallyHidden>}
            </HStack>
          );
        })}
      </VStack>
    </VStack>
  );
}

/** The logo's hop, from the first field that goes to the first that comes. */
function Hop({ from, to, rows }: { from: number; to: number; rows: number }) {
  const height = rows * ROW + (rows - 1) * GAP;
  const middle = (row: number) => row * (ROW + GAP) + ROW / 2;
  const a = middle(from);
  const b = middle(to);
  const top = Math.min(a, b) - 34;
  return (
    <svg className="hop" width={HOP} height={height} aria-hidden="true">
      {from >= 0 && to >= 0 && (
        <>
          <path className="hop-line" pathLength={100} d={`M8 ${a}C${HOP * 0.24} ${top} ${HOP * 0.72} ${top} ${HOP - 14} ${b - 7}`} />
          <path className="hop-head" d={`M${HOP - 9} ${b + 6}L${HOP - 21} ${b - 4}L${HOP - 4} ${b - 8}Z`} />
        </>
      )}
    </svg>
  );
}
