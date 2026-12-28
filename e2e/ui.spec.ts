import { expect, test, type Page } from "@playwright/test";
import { dateMs } from "../src/lib/client/bytes";
import { STRATUS_ADDRESS } from "./env";

test.describe.configure({ mode: "serial" });

const NAME = `e2e-ui-${process.pid}-${Date.now()}`;

/** The dedup window outlives a run, so keys must differ between runs against the same server. */
let nextKey = Date.now() + 1_000_000;

async function openConnection(page: Page) {
  await page.goto("/connections");
  const row = page.getByRole("listitem").filter({ hasText: NAME }).first();
  await expect(row.getByText("ONLINE")).toBeVisible();
  await row.getByRole("button", { name: "OPEN" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByText("LIVE", { exact: true }).last()).toBeVisible();
}

async function switchTopic(page: Page, topic: string) {
  await page.getByLabel("Current topic").fill(topic);
  await page.getByRole("button", { name: "SWITCH" }).click();
}

async function appendThroughDialog(page: Page, payload: string, topic?: string) {
  await page.getByRole("button", { name: /▶ APPEND/ }).click();
  const dialog = page.getByRole("dialog");
  if (topic !== undefined) await dialog.getByLabel("TOPIC").fill(topic);
  await dialog.getByLabel("DEDUP KEY").fill(String(++nextKey));
  await dialog.getByLabel("DATA").fill(payload);
  await dialog.getByRole("button", { name: "▶ APPEND" }).click();
  await expect(dialog.getByRole("status")).toContainText("added #");
  await dialog.getByRole("button", { name: "CANCEL" }).click();
}

test.beforeEach(({ page }) => {
  // Any uncaught exception in the browser fails the test, even if the page looks right.
  page.on("pageerror", (e) => {
    throw e;
  });
});

test.afterAll(async ({ request }) => {
  const { connections } = await (await request.get("/api/connections")).json();
  for (const c of connections) {
    if (c.name === NAME) await request.delete(`/api/connections/${c.id}`);
  }
});

test("adds a server and opens it", async ({ page }) => {
  await page.goto("/connections");
  await page.getByLabel("NAME").fill(NAME);
  await page.getByLabel("ADDRESS").fill(STRATUS_ADDRESS);
  await page.getByRole("button", { name: "TEST" }).click();
  await expect(page.getByRole("status")).toContainText("reachable");
  await page.getByRole("button", { name: "SAVE" }).click();
  // The form empties once the save has finished; navigating sooner would abandon it.
  await expect(page.getByLabel("NAME")).toHaveValue("");
  await openConnection(page);
});

test("shows an unreachable server as a failure", async ({ page }) => {
  await page.goto("/connections");
  await page.getByLabel("ADDRESS").fill("127.0.0.1:1");
  await page.getByRole("button", { name: "TEST" }).click();
  await expect(page.getByRole("alertdialog").or(page.getByRole("dialog"))).toContainText("UNAVAILABLE");
});

test("appends a record and reads it back", async ({ page }) => {
  await openConnection(page);
  const payload = `hello from the browser ${Date.now()}`;
  await appendThroughDialog(page, payload);

  const row = page.getByRole("button", { name: new RegExp(payload) });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page.getByRole("dialog").locator("pre")).toHaveText(payload);
});

test("follows the stream live", async ({ page }) => {
  await openConnection(page);
  const payload = `live ${Date.now()}`;
  await appendThroughDialog(page, payload);

  await page.getByRole("tab", { name: "LIVE" }).click();
  const end = await page.evaluate(async () => (await (await fetch("/api/info")).json()).range.end as number);
  await page.getByLabel("START ID").fill(String(end));
  await page.getByLabel("MAX RECORDS").fill("1");
  await page.getByLabel("TIMEOUT").fill("5s");
  await page.getByRole("button", { name: "FOLLOW" }).click();

  await expect(page.getByRole("button", { name: new RegExp(payload) })).toBeVisible();
  await expect(page.getByText("tail ended")).toBeVisible();
});

test("jumps to the records written since a time", async ({ page }) => {
  await openConnection(page);
  const [before, after] = [`before ${Date.now()}`, `after ${Date.now()}`];
  const row = (payload: string) => page.getByRole("button", { name: new RegExp(payload) });
  await appendThroughDialog(page, before);
  await page.waitForTimeout(5);
  const time = dateMs(new Date());
  await appendThroughDialog(page, after);

  await page.getByRole("tab", { name: "TIME" }).click();
  await page.getByLabel("START TIME").fill(time);
  await page.getByRole("button", { name: "FIND" }).click();
  await expect(row(after)).toBeVisible();
  await expect(row(before)).toBeHidden();
  await row(after).click();
  await expect(page.getByRole("dialog")).toContainText(`written ${time.slice(0, 10)}`);
  await page.getByRole("dialog").getByRole("button", { name: "CLOSE", exact: true }).last().click();

  // An end before the record leaves it out.
  await page.getByLabel("END TIME").fill(time);
  await page.getByLabel("END TIME").press("Enter");
  await expect(page.getByText("no records written from")).toBeVisible();
  await expect(row(after)).toBeHidden();

  // The live tail starts at the same record.
  await page.getByRole("tab", { name: "LIVE" }).click();
  await page.getByLabel("START TIME").fill(time);
  await page.getByLabel("MAX RECORDS").fill("1");
  await page.getByLabel("TIMEOUT").fill("5s");
  await page.getByRole("button", { name: "FOLLOW" }).click();
  await expect(row(after)).toBeVisible();
  await expect(page.getByText("tail ended")).toBeVisible();
});

test("says so when nothing was written since a time, or the time is unreadable", async ({ page }) => {
  await openConnection(page);
  await page.getByRole("tab", { name: "TIME" }).click();
  await page.getByLabel("START TIME").fill(dateMs(new Date(Date.now() + 3_600_000)));
  await page.getByRole("button", { name: "FIND" }).click();
  await expect(page.getByText("no records written since")).toBeVisible();

  await page.getByLabel("START TIME").fill("yesterday");
  await page.getByRole("button", { name: "FIND" }).click();
  await expect(page.locator("main").getByRole("alert")).toContainText("Enter a time as");
});

test("loads the next page of a search by time", async ({ page }) => {
  await openConnection(page);
  const time = dateMs(new Date());
  // Two records that do not fit in one page of 32000 bytes.
  const [one, two] = [`one ${Date.now()}`, `two ${Date.now()}`];
  await appendThroughDialog(page, one.padEnd(20_000, "."));
  await appendThroughDialog(page, two.padEnd(20_000, "."));

  await page.getByRole("tab", { name: "TIME" }).click();
  await page.getByLabel("START TIME").fill(time);
  await page.getByRole("button", { name: "FIND" }).click();
  await expect(page.getByRole("button", { name: new RegExp(one) })).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(two) })).toBeHidden();
  await page.getByRole("button", { name: "LOAD MORE" }).click();
  await expect(page.getByRole("button", { name: new RegExp(two) })).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(one) })).toBeVisible();
  await expect(page.getByRole("button", { name: "LOAD MORE" })).toBeHidden();
});

test("appends to a topic and shows only that topic", async ({ page }) => {
  await openConnection(page);
  // New every run: this is about a topic that does not exist yet.
  const topic = `e2e-ui-${Date.now()}`;
  const inTopic = `in the topic ${Date.now()}`;
  const inDefault = `in the default stream ${Date.now()}`;
  const row = (payload: string) => page.getByRole("button", { name: new RegExp(payload) });

  await switchTopic(page, topic);
  await expect(page.getByText("this topic does not exist yet")).toBeVisible();
  await switchTopic(page, "");
  await appendThroughDialog(page, inTopic, topic);
  await appendThroughDialog(page, inDefault);
  await expect(row(inDefault)).toBeVisible();
  await expect(row(inTopic)).toBeHidden();

  await switchTopic(page, topic);
  await expect(row(inTopic)).toBeVisible();
  await expect(row(inDefault)).toBeHidden();
  await expect(page.getByText("#1 → #1", { exact: true })).toBeVisible();
  await row(inTopic).click();
  await expect(page.getByRole("dialog")).toContainText(topic);
  await page.getByRole("dialog").getByRole("button", { name: "CLOSE", exact: true }).last().click();

  await page.getByRole("tab", { name: "TIME" }).click();
  await page.getByLabel("START TIME").fill("1h");
  await page.getByRole("button", { name: "FIND" }).click();
  await expect(row(inTopic)).toBeVisible();
  await expect(row(inDefault)).toBeHidden();

  await page.getByRole("tab", { name: "LIVE" }).click();
  await page.getByLabel("MAX RECORDS").fill("1");
  await page.getByLabel("TIMEOUT").fill("5s");
  await page.getByRole("button", { name: "FOLLOW" }).click();
  await expect(row(inTopic)).toBeVisible();
  await expect(page.getByText("tail ended")).toBeVisible();

  // The choice survives a reload, and the commands name the topic they act on.
  await page.goto("/operations");
  await expect(page.getByLabel("Current topic")).toHaveValue(topic);
  await expect(page.getByText(`topic ${topic}`)).toHaveCount(2);
});

test("picks a topic from the server's list, and creates, moves and deletes a group in it", async ({ page }) => {
  await openConnection(page);
  // Fixed, so repeated runs do not use up the server's topics; the group is new every run and deleted at the end.
  const topic = "e2e-ui-groups";
  const group = `group-${Date.now()}`;
  for (const payload of ["one", "two"]) await appendThroughDialog(page, payload, topic);

  await page.getByRole("button", { name: "LIST", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: topic, exact: true }).click();
  await expect(page.getByLabel("Current topic")).toHaveValue(topic);

  await page.getByRole("link", { name: "GROUPS" }).click();
  await page.getByRole("button", { name: "NEW GROUP" }).click();
  await page.getByRole("dialog").getByLabel("GROUP").fill(group);
  await page.getByRole("button", { name: "CREATE GROUP" }).click();
  await expect(page.getByText(`group ${group} created`)).toBeVisible();
  const row = page.getByRole("row").filter({ hasText: group });
  await expect(row).toBeVisible();
  // The console has left the group once it has no members.
  await expect(row.getByRole("cell").nth(5)).toHaveText("0");

  const end = await page.evaluate(async (t) => (await (await fetch(`/api/info?topic=${t}`)).json()).range.end as number, topic);
  await row.getByRole("button", { name: `MOVE ${group}` }).click();
  await page.getByLabel("NEXT ID").fill(String(end));
  await page.getByRole("dialog").getByRole("button", { name: "MOVE GROUP", exact: true }).click();
  await expect(row.getByRole("cell").nth(0)).toHaveText(`#${end - 1}`);
  await expect(row.getByRole("cell").nth(1)).toHaveText("1");

  // Cancelling keeps it.
  await row.getByRole("button", { name: `DELETE ${group}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "CANCEL" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: `DELETE ${group}` }).click();
  await page.getByRole("dialog").getByRole("button", { name: "DELETE GROUP", exact: true }).click();
  await expect(page.getByText(`group ${group} deleted`)).toBeVisible();
  await expect(row).toBeHidden();

  await switchTopic(page, `e2e-missing-${Date.now()}`);
  await expect(page.getByText("this topic does not exist yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "NEW GROUP" })).toBeDisabled();
});

test("joins a group, acks and nacks its records, and leaves", async ({ page }) => {
  await openConnection(page);
  const topic = "e2e-ui-groups";
  const group = `join-${Date.now()}`;
  const payloads = ["first", "second", "third"].map((p) => `${p} ${Date.now()}`);
  for (const payload of payloads) await appendThroughDialog(page, payload, topic);
  await switchTopic(page, topic);
  const end = await page.evaluate(async (t) => (await (await fetch(`/api/info?topic=${t}`)).json()).range.end as number, topic);
  const ids = [end - 2, end - 1, end];
  await page.getByRole("link", { name: "GROUPS" }).click();

  const dialog = page.getByRole("dialog");
  const row = page.getByRole("row").filter({ hasText: group });
  const held = page.getByRole("list", { name: "Held records" }).getByRole("listitem");
  const members = row.getByRole("cell").nth(5);
  const fillJoin = async (timeout: string) => {
    await dialog.getByLabel("MAX UNACKED").fill("3");
    await dialog.getByLabel("ACK TIMEOUT").fill(timeout);
    await dialog.getByRole("button", { name: "JOIN GROUP" }).click();
  };

  await page.getByRole("button", { name: "NEW GROUP" }).click();
  await dialog.getByLabel("GROUP").fill(group);
  await dialog.getByLabel("START ID").fill(String(ids[0]));
  await dialog.getByRole("button", { name: "CREATE AND JOIN" }).click();
  await expect(dialog.getByRole("button", { name: "JOIN GROUP" })).toBeDisabled();
  await fillJoin("1m");
  await expect(held).toHaveCount(3);
  await expect(members).toHaveText("1");
  await expect(row.getByRole("button", { name: `JOIN ${group}` })).toBeDisabled();

  await held.filter({ hasText: payloads[0] }).getByRole("button", { name: new RegExp(payloads[0]) }).click();
  await expect(dialog.locator("pre")).toHaveText(payloads[0]);
  await dialog.getByRole("button", { name: "CLOSE", exact: true }).last().click();

  await page.getByRole("button", { name: `ACK #${ids[0]}`, exact: true }).click();
  await expect(held).toHaveCount(2);
  await expect(row.getByRole("cell").nth(0)).toHaveText(`#${ids[0]}`);

  // Without a delay a nacked record comes straight back; with one it waits.
  await page.getByRole("button", { name: `NACK #${ids[1]}` }).click();
  await dialog.getByRole("button", { name: "NACK RECORD" }).click();
  await expect(page.getByText("received 4")).toBeVisible();
  await expect(held).toHaveCount(2);
  await page.getByRole("button", { name: `NACK #${ids[1]}` }).click();
  await dialog.getByLabel("DELAY").fill("1h");
  await dialog.getByRole("button", { name: "NACK RECORD" }).click();
  await expect(held).toHaveCount(1);
  await expect(row.getByRole("cell").nth(3)).toHaveText("1");
  await page.getByRole("button", { name: "ACK ALL" }).click();
  await expect(held).toHaveCount(0);
  await expect(page.getByText("waiting for records")).toBeVisible();

  // Leaving the page leaves the group, though no record is on its way.
  await expect(members).toHaveText("1");
  await page.getByRole("link", { name: "RECORDS" }).click();
  await page.getByRole("link", { name: "GROUPS" }).click();
  await expect(members).toHaveText("0");

  // A record held too long ends the read, and nothing joins again by itself.
  await row.getByRole("button", { name: `MOVE ${group}` }).click();
  await dialog.getByLabel("NEXT ID").fill(String(ids[2]));
  await dialog.getByRole("button", { name: "MOVE GROUP", exact: true }).click();
  await row.getByRole("button", { name: `JOIN ${group}` }).click();
  await fillJoin("1s");
  await expect(held).toHaveCount(1);
  await expect(page.getByText("read ended: ABORTED")).toBeVisible();
  await expect(held).toHaveCount(0);
  await expect(members).toHaveText("0");
  await page.getByRole("button", { name: "CLOSE", exact: true }).click();

  await row.getByRole("button", { name: `DELETE ${group}` }).click();
  await dialog.getByRole("button", { name: "DELETE GROUP", exact: true }).click();
  await expect(row).toBeHidden();
});

test("deletes and reconciles from the Operations page", async ({ page }) => {
  await openConnection(page);
  await appendThroughDialog(page, "operations");
  const end = await page.evaluate(async () => (await (await fetch("/api/info")).json()).range.end as number);

  await page.goto("/operations");
  await page.getByLabel("DELETE BEFORE ID").fill(String(end));
  await page.getByRole("button", { name: "DELETE RECORDS" }).click();
  await expect(page.getByText(`stream now #${end} → #${end}`)).toBeVisible();

  await page.getByRole("button", { name: "RECONCILE CACHE" }).click();
  await expect(page.getByText("cache rebuilt over")).toBeVisible();
});
