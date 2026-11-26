import { useEffect, useState } from "react";
import type { TaskStore } from "../server/task-store.ts";

type Task = ReturnType<TaskStore["list"]>[number];

export function TaskPanel({ revision }: { revision: number }) {
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(() => window.matchMedia("(min-width: 800px)").matches);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const response = await fetch("/api/tasks", {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error();
        const list: Task[] = await response.json();
        if (!controller.signal.aborted) {
          setTasks(list);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void refresh();
    return () => controller.abort();
  }, [revision]);

  return (
    <aside className="task-panel" aria-label="我的清单">
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>我的清单{tasks && !failed && <small>{tasks.length} 项</small>}</summary>
        {failed ? (
          <p role="status">清单读取失败，请刷新页面重试。</p>
        ) : tasks === null ? (
          <p role="status">正在读取…</p>
        ) : tasks.length === 0 ? (
          <p>还没有任务，试试「帮我记一下买牛奶」。</p>
        ) : (
          [false, true].map((done) => {
            const group = tasks.filter((task) => task.done === done);
            return (
              <section key={String(done)} className={done ? "task-group finished" : "task-group"}>
                <h2>
                  {done ? "已完成" : "待办"} <small>{group.length}</small>
                </h2>
                <ul>
                  {group.map((task) => (
                    <li key={task.id}>{task.title}</li>
                  ))}
                </ul>
              </section>
            );
          })
        )}
      </details>
    </aside>
  );
}
