import { z } from "zod";
import { getModelClient, model } from "./model.ts";

const target = z.string().trim().min(1).max(200);
const modelIntent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), title: target }),
  z.object({ kind: z.literal("list"), status: z.enum(["all", "open", "done"]) }),
  z.object({ kind: z.literal("complete"), title: target }),
  z.object({ kind: z.literal("delete"), title: target }),
  z.object({ kind: z.literal("unknown") }),
]);
export type Intent = z.infer<typeof modelIntent> | { kind: "message"; text: string };

export function tidy(text: string) {
  return text
    .trim()
    .replace(/^[「“‘《]+|[」”’》]+$/g, "")
    .trim();
}

function localIntent(input: string): Intent | undefined {
  const question = /[?？]/.test(input) || /(?:吗|么|没有|没)[呢呀啊]?[。！!]?$/u.test(input);
  const text = input
    .trim()
    .replace(/[。！？!?]+$/u, "")
    .replace(/^(?:小明[，,、\s]*)/u, "")
    .replace(/^(?:麻烦|请你|请)?(?:帮我|给我)?\s*/u, "");

  if (/^(?:你好|您好|嗨|帮助|怎么用|你能做什么)$/.test(text)) return { kind: "unknown" };
  if (
    /(?:然后|顺便|同时|并且|再帮我)|[，,；;。！？!?]\s*(?:再|别|不要|删|完成|标记|记一下|帮我)/u.test(
      text,
    )
  ) {
    return { kind: "message", text: "请一次告诉我一件要处理的事，例如“把买牛奶标记为已完成”。" };
  }

  const create = text.match(
    /^(?:再?记(?:录)?(?:一下|下|一(?:条|个|件))?|提醒我|(?:再)?(?:新增|新建|添加|加上|加)(?:一下)?)(?:一[个条件项])?(?:待办(?:事项|任务)?|任务|事项)?[：:\s]*(.*)$/u,
  );
  if (create && !question) return { kind: "create", title: tidy(create[1]) };

  const list =
    /(?:清单|待办|任务|事项)/.test(text) &&
    /^(?:再)?(?:给我)?(?:看|查|列|显示|展示|哪些|有哪些|还有|我有|我的|我还有|今天有哪些|所有|全部|已完成的|未完成的|待办清单$|任务清单$)/u.test(
      text,
    );
  if (list) {
    if (/到期|截止|过期/.test(text))
      return { kind: "message", text: "当前清单只记录任务名称和完成状态，暂时无法按到期日查询。" };
    const status = /未完成|没完成|没做|还要做|待处理/.test(text)
      ? "open"
      : /已完成|已经完成|已做完/.test(text)
        ? "done"
        : "all";
    return { kind: "list", status };
  }

  if (
    question ||
    /(?:别|不用|不要|不想|不必|不需要|不打算|不能|不删|并未|尚未|还未|未完成|没|如果|假如|要是|是否|能否|能不能|是不是|怎么|如何|等我|取消删除)/u.test(
      text,
    )
  ) {
    return { kind: "message", text: "清单没有改动。你可以说“看看我的待办”来查看当前状态。" };
  }
  if (/[，,；;。！？!?\n]/u.test(text)) {
    return { kind: "message", text: "请一次告诉我一件要处理的事，例如“把买牛奶标记为已完成”。" };
  }

  const remove =
    text.match(/^(?:删除|删掉|移除|去掉|删去)(?:一下)?(?:待办|任务)?[：:\s]*(.+?)(?:吧)?$/u) ??
    text.match(
      /^(?:把|将)?(.+?)(?:这(?:条|项|个)(?:待办|任务)?|这个任务)?(?:给我)?(?:删掉|删除|移除|去掉)(?:了|吧)?$/u,
    );
  if (remove) return { kind: "delete", title: tidy(remove[1]) };

  const marked =
    text.match(
      /^(?:把|将)?(.+?)(?:这(?:条|项|个)(?:待办|任务)?)?(?:标记|标|设|改)(?:成|为)?(?:已)?完成(?:了|吧)?$/u,
    ) ?? text.match(/^(?:(?:我)?(?:已经|已)|我)?(?:完成了?|做完了?)(?:待办|任务)?[：:\s]*(.+)$/u);
  if (marked) return { kind: "complete", title: tidy(marked[1]) };

  const done = text
    .replace(/^(?:我已经|我已|已经|我把|我)/, "")
    .replace(/(?:已经|已)(?=.+(?:了|好|完)$)/u, "");
  const finished = done.match(/^(.+?)(?:已完成|完成了|做完了|办完了|搞定了|弄好了)$/u);
  if (finished) return { kind: "complete", title: tidy(finished[1]) };
  const reversed = done.match(/^(.+?)([买洗取交写寄收订领读还吃做看送])(?:好了|完了|到了|了)$/u);
  if (reversed) return { kind: "complete", title: reversed[2] + reversed[1] };
  if (done.endsWith("好了")) return { kind: "complete", title: tidy(done.slice(0, -2)) };
  const forward = done.match(/^([买洗取交写寄收订领读还吃做看送])(?:好|完|到)了?(.+?)(?:了)?$/u);
  if (forward) return { kind: "complete", title: forward[1] + forward[2] };
  return undefined;
}

export async function understand(input: string): Promise<Intent> {
  const local = localIntent(input);
  if (local) return local;
  if (!process.env.DEEPSEEK_API_KEY) return { kind: "unknown" };
  try {
    const result = await getModelClient().chat.completions.create(
      {
        model,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content:
              '只识别一条中文待办指令，返回 JSON。新增返回 {"kind":"create","title":"原文中的任务"}，查看返回 {"kind":"list","status":"all"}，status 可为 all、open、done。已办妥返回 {"kind":"complete","title":"目标任务"}，明确要求删除返回 {"kind":"delete","title":"目标任务"}。不要编造任务。否定、假设、询问是否办妥、多操作、含糊或无关内容均返回 {"kind":"unknown"}。',
          },
          { role: "user", content: input },
        ],
      },
      { timeout: 8000, maxRetries: 0 },
    );
    const parsed = modelIntent.safeParse(JSON.parse(result.choices[0]?.message.content ?? "{}"));
    if (parsed.success) return parsed.data;
  } catch {
    return {
      kind: "message",
      text: "这句话我没能识别，模型服务当前也没有返回有效结果。你可以换成“帮我记一下买牛奶”或“看看清单”。",
    };
  }
  return { kind: "unknown" };
}
