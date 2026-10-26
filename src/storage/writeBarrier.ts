import { create } from 'zustand';

export class ClosingError extends Error { constructor() { super('正在关闭窗口，已阻止新的修改；可在保存失败后选择继续编辑'); } }
export const useWriteBarrier = create(() => ({ closing: false }));
let epoch = 0;
const pending = new Set<Promise<unknown>>();
export interface WritePermit { readonly admitted: true }
const permits = new WeakSet<WritePermit>();

export const writeBarrier = {
  get closing() { return useWriteBarrier.getState().closing; },
  assertWritable(permit?: WritePermit) {
    if (permit ? !permits.has(permit) : this.closing) throw new ClosingError();
  },
  // Tickets also expire across a cancelled close, so old file/layout callbacks
  // cannot mutate a newly resumed workspace.
  ticket() { this.assertWritable(); const admitted = epoch; return () => { this.assertWritable(); if (admitted !== epoch) throw new ClosingError(); }; },
  beginClose() { if (!this.closing) { epoch++; useWriteBarrier.setState({ closing: true }); } },
  continueEditing() { useWriteBarrier.setState({ closing: false }); },
  track<T>(operation: Promise<T>): Promise<T> {
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  },
  run<T>(operation: (permit: WritePermit) => Promise<T>): Promise<T> {
    const permit: WritePermit = { admitted: true };
    try {
      this.assertWritable(); permits.add(permit);
      return this.track(operation(permit).finally(() => permits.delete(permit)));
    } catch (error) { permits.delete(permit); return Promise.reject(error); }
  },
  async drain() {
    const failures: unknown[] = [];
    while (pending.size) {
      const results = await Promise.allSettled([...pending]);
      for (const result of results) if (result.status === 'rejected' && !(result.reason instanceof ClosingError)) failures.push(result.reason);
    }
    if (failures.length) throw failures[0];
  },
  get hasPendingOperations() { return pending.size > 0; },
};
