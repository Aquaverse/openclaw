import { expect } from "vitest";

export function createChannelsPageFixture(actions: {
  onDisconnect: () => void;
  onShowDetail: () => void;
  onStartSetup: () => void;
}) {
  return (props: { render: (channels: unknown) => unknown }) => (
    <>
      {props.render({
        channels: {
          channelsSnapshot: {
            ts: 1,
            channelOrder: ["slack", "whatsapp", "telegram", "discord"],
            channelLabels: {},
            channels: { slack: { configured: true }, whatsapp: {}, telegram: {}, discord: {} },
            channelAccounts: {},
            channelDefaultAccountId: {},
          },
        },
        presentation: { pluginIconUrls: {} },
        ...actions,
      })}
    </>
  );
}

export function rowByTitle(container: HTMLElement, title: string) {
  const rows = [...container.querySelectorAll<HTMLElement>(".apps-connections__row")];
  const row = rows.find(
    (candidate) => candidate.querySelector(".apps-connections__row-title")?.textContent === title,
  );
  expect(row, `row ${title}`).toBeDefined();
  return row!;
}

export function cardByTitle(container: HTMLElement, title: string) {
  const cards = [...container.querySelectorAll<HTMLElement>(".apps-connections__card")];
  const card = cards.find(
    (candidate) => candidate.querySelector(".apps-connections__row-title")?.textContent === title,
  );
  expect(card, `card ${title}`).toBeDefined();
  return card!;
}
