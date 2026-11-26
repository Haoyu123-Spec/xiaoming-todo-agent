import type { ChatMessage } from "../shared/chat.ts";
import { tidy, understand } from "./intent.ts";
import type { TaskStore } from "./task-store.ts";

export type { ChatMessage } from "../shared/chat.ts";

type Task = ReturnType<TaskStore["list"]>[number];
type Action = "complete" | "delete";
const actionLabel = { complete: "完成", delete: "删除" };
const help =
  "我是小明，可以帮你管理待办。试试“帮我记一下买牛奶”“看看我的待办”“牛奶买好了”或“把买牛奶这条删掉”。";

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

function listTasks(tasks: Task[], status: "all" | "open" | "done") {
  if (!tasks.length) return "清单是空的。你可以说“帮我记一下买牛奶”。";
  const groups = [
    { show: status !== "done", title: "待办", done: false },
    { show: status !== "open", title: "已完成", done: true },
  ];
  return groups
    .filter((group) => group.show)
    .map((group) => {
      const items = tasks.filter((task) => task.done === group.done);
      return [`${group.title}（${items.length}）`, ...items.map((task) => `· ${task.title}`)].join(
        "\n",
      );
    })
    .join("\n\n");
}

function matchingTasks(tasks: Task[], title: string) {
  const query = normalize(title);
  const exact = tasks.filter((task) => normalize(task.title) === query);
  if (exact.length) return exact;
  const verbObject = query.match(/^([买洗取交写寄收订领读还吃做看送])(.+)$/u);
  return tasks.filter((task) => {
    const name = normalize(task.title);
    if (name.includes(query)) return true;
    if (!verbObject) return false;
    const verb = name.indexOf(verbObject[1]);
    return verb >= 0 && name.indexOf(verbObject[2], verb + 1) >= 0;
  });
}

function changeTask(store: TaskStore, action: Action, task: Task) {
  if (action === "delete") {
    return store.remove(task.id) ? `已删除「${task.title}」。` : "这项任务已不在清单中。";
  }
  if (task.done) return `「${task.title}」已经是已完成状态。`;
  return store.update(task.id, { done: true })
    ? `已完成「${task.title}」。`
    : "这项任务已不在清单中。";
}

function clarification(action: Action, matches: Task[]) {
  const choices = matches.map(
    (task, i) => `${i + 1}. ${task.title.replace(/[\r\n]+/g, " ")}〔${task.id.slice(0, 8)}〕`,
  );
  return [`要${actionLabel[action]}哪一项？请回复序号或完整标题。`, ...choices].join("\n");
}

function selection(messages: ChatMessage[], tasks: TaskStore): string | undefined {
  const previous = messages.at(-2);
  if (previous?.role !== "assistant") return;
  const lines = previous.content.split("\n");
  const header = lines[0].match(/^要(完成|删除)哪一项？请回复序号或完整标题。$/u);
  if (!header) return;
  const answer = tidy(messages.at(-1)!.content).replace(/[。！!]+$/u, "");
  const ordinal = answer.match(/^(?:第)?(\d+|[一二两三四五六七八九十])(?:个|条|项)?$/u);
  const choices = lines.slice(1).flatMap((line) => {
    const match = line.match(/^\d+\. (.+)〔([^〔〕]+)〕$/u);
    return match ? [{ title: match[1], id: match[2] }] : [];
  });
  let chosen = choices.filter((choice) => normalize(choice.title) === normalize(answer));
  if (ordinal) {
    const number = /^\d+$/.test(ordinal[1])
      ? Number(ordinal[1])
      : "零一二三四五六七八九十".indexOf(ordinal[1].replace("两", "二"));
    if (!choices[number - 1]) return previous.content;
    chosen = [choices[number - 1]];
  }
  if (!chosen.length) return;
  if (chosen.length > 1) return previous.content;
  const option = chosen[0];
  const current = tasks
    .list()
    .filter(
      (task) =>
        task.id.startsWith(option.id) && task.title.replace(/[\r\n]+/g, " ") === option.title,
    );
  if (current.length !== 1) return "选项已发生变化，请重新查看清单。";
  return changeTask(tasks, header[1] === "完成" ? "complete" : "delete", current[0]);
}

export async function reply(messages: ChatMessage[], tasks: TaskStore): Promise<string> {
  const selected = selection(messages, tasks);
  if (selected !== undefined) return selected;
  const intent = await understand(messages.at(-1)!.content);
  switch (intent.kind) {
    case "message":
      return intent.text;
    case "unknown":
      return help;
    case "list":
      return listTasks(tasks.list(), intent.status);
    case "create": {
      if (!intent.title || intent.title.length > 200 || /[\r\n]/.test(intent.title))
        return "请给任务起一个 1 至 200 字符的单行标题。";
      const existing = tasks
        .list()
        .find((task) => !task.done && normalize(task.title) === normalize(intent.title));
      if (existing) return `「${existing.title}」已经在待办清单里了。`;
      const task = tasks.create(intent.title);
      return `已添加待办「${task.title}」。`;
    }
    case "complete":
    case "delete": {
      if (!normalize(intent.title)) return `请告诉我要${actionLabel[intent.kind]}的任务名称。`;
      const matches = matchingTasks(tasks.list(), intent.title);
      if (!matches.length) return `没有找到与「${intent.title}」匹配的任务。你可以先看看清单。`;
      if (matches.length > 1) return clarification(intent.kind, matches);
      return changeTask(tasks, intent.kind, matches[0]);
    }
  }
}
