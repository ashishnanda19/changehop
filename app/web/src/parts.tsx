/** Small parts that more than one screen uses. */
import { Banner } from "@astryxdesign/core/Banner";
import { Heading } from "@astryxdesign/core/Heading";
import { List, ListItem } from "@astryxdesign/core/List";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { Fragment, type ReactNode } from "react";
import { addressOf } from "./address";
import { ChangeMark } from "./marks";
import type { Card, Trouble } from "./types";
import { rowLine } from "./words";

/** The core writes commands between backticks, as for a terminal. */
export const Said = ({ children }: { children: string }) => (
  <>
    {children.split("`").map((part, i) =>
      i % 2 ? (
        <Text key={i} type="code" size="sm" color="inherit">
          {part}
        </Text>
      ) : (
        <Fragment key={i}>{part}</Fragment>
      ),
    )}
  </>
);

export const TroubleNote = ({ trouble }: { trouble: Trouble }) => <Banner status="error" title={<Said>{trouble.problem}</Said>} description={trouble.next ? <Said>{trouble.next}</Said> : undefined} />;

export const Waiting = ({ label }: { label: string }) => (
  <VStack gap={3} role="status" aria-label={label}>
    <Skeleton width="16rem" height="2rem" />
    <Skeleton width="24rem" height="1rem" index={1} />
    <Skeleton height="4rem" index={2} />
    <Skeleton height="4rem" index={3} />
  </VStack>
);

export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <VStack gap={3} as="section">
    <Heading level={2}>{title}</Heading>
    {children}
  </VStack>
);

export function ChangeRows({ changes, project, hasStatus = false }: { changes: Card[]; project: string; hasStatus?: boolean }) {
  return (
    <List hasDividers edge="flush">
      {changes.map((c) => (
        <ListItem
          key={c.id}
          href={addressOf({ page: "change", id: c.id, project })}
          startContent={<ChangeMark change={c} />}
          label={<Text weight="medium">{c.summary}</Text>}
          description={
            <Text type="supporting" as="p">
              {hasStatus ? `${c.statusText}. ${rowLine(c)}` : rowLine(c)}
            </Text>
          }
        />
      ))}
    </List>
  );
}
