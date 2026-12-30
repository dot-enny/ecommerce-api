import { AsyncLocalStorage } from "node:async_hooks";

const context = new AsyncLocalStorage<string>();
export const currentDemo = () => context.getStore();
export function schemaName(id: string) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error("Invalid demo identifier");
  return "demo_" + id;
}
export function withDemo<T>(id: string, run: () => T): T {
  schemaName(id);
  return context.run(id, run);
}
export const scopedKey = (key: string) => (currentDemo() ? `demo:${currentDemo()}:${key}` : key);
