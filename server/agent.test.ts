import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ChatMessage } from "../shared/chat.ts";
import { createApp } from "./app.ts";
import { createJsonTaskStore } from "./task-store.ts";

async function temporaryTaskFile(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "xiaoming-chat-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, "tasks.json");
}

async function startChat(t: TestContext, filename: string) {
  const server = createApp({ tasks: createJsonTaskStore(filename) }).listen(0, "127.0.0.1");
  const close = async () => {
    if (server.listening) await server[Symbol.asyncDispose]();
  };
  t.after(close);
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  function conversation() {
    const messages: ChatMessage[] = [];
    return async (content: string) => {
      messages.push({ role: "user", content });
      const response = await fetch(`${url}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages }),
      });
      assert.equal(response.status, 200);
      const { reply } = await response.json();
      assert.equal(typeof reply, "string");
      assert.ok(reply.trim());
      messages.push({ role: "assistant", content: reply });
      return reply as string;
    };
  }

  async function tasks() {
    const response = await fetch(`${url}/api/tasks`);
    assert.equal(response.status, 200);
    const list: { title: string; done: boolean }[] = await response.json();
    return list.map(({ title, done }) => ({ title, done }));
  }

  return { conversation, tasks, close };
}

test("README 六轮对话逐步改变真实任务，清单回复显示完成状态", async (t) => {
  const app = await startChat(t, await temporaryTaskFile(t));
  const say = app.conversation();
  const milk = { title: "买牛奶", done: false };
  const parcel = { title: "取快递", done: false };
  await say("帮我记一下买牛奶");
  assert.deepEqual(await app.tasks(), [milk]);
  await say("再记一条取快递");
  assert.deepEqual(await app.tasks(), [milk, parcel]);
  const both = await say("我有哪些任务？");
  assert.match(both, /买牛奶/);
  assert.match(both, /取快递/);
  assert.match(both, /待办|未完成/);
  await say("牛奶买好了");
  const done = { ...milk, done: true };
  assert.deepEqual(await app.tasks(), [done, parcel]);
  await say("取快递这条删掉吧");
  assert.deepEqual(await app.tasks(), [done]);
  const final = await say("再给我看看清单");
  assert.match(final, /买牛奶/);
  assert.match(final, /已完成/);
  assert.doesNotMatch(final, /取快递/);
});

test("洗衣服改述可跨页面会话识别，重启服务后仍是已完成", async (t) => {
  const filename = await temporaryTaskFile(t);
  const first = await startChat(t, filename);
  await first.conversation()("帮我记一下洗衣服");
  await first.conversation()("衣服洗好了");
  const expected = [{ title: "洗衣服", done: true }];
  assert.deepEqual(await first.tasks(), expected);
  await first.close();

  const restarted = await startChat(t, filename);
  const reply = await restarted.conversation()("我有哪些任务？");
  assert.match(reply, /洗衣服/);
  assert.match(reply, /已完成/);
  assert.deepEqual(await restarted.tasks(), expected);
});

test("有两个相似任务时先询问，用户指定第二个后只更新这一条", async (t) => {
  const app = await startChat(t, await temporaryTaskFile(t));
  const say = app.conversation();
  await say("帮我记一下买鲜牛奶");
  await say("再记一条买纯牛奶");
  const before = [
    { title: "买鲜牛奶", done: false },
    { title: "买纯牛奶", done: false },
  ];
  const choices = await say("牛奶买好了");
  assert.match(choices, /买鲜牛奶/);
  assert.match(choices, /买纯牛奶/);
  assert.deepEqual(await app.tasks(), before);
  await say("第二个");
  assert.deepEqual(await app.tasks(), [before[0], { ...before[1], done: true }]);
});

test("否定、询问或缺少目标的操作保留原任务", async (t) => {
  const app = await startChat(t, await temporaryTaskFile(t));
  const say = app.conversation();
  await say("帮我记一下买牛奶");
  const expected = [{ title: "买牛奶", done: false }];
  for (const message of [
    "牛奶还没买好",
    "牛奶买好了吗？",
    "先别删除买牛奶",
    "把「」标记为已完成",
    "删除「」",
  ]) {
    await say(message);
    assert.deepEqual(await app.tasks(), expected, message);
  }
});
