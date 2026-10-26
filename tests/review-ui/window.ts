// Only the isolated review harness aliases this module. No OS window is closed.
let handler: ((event: { preventDefault: () => void }) => void) | undefined;
export const nativeReview = { destroyed: 0, close() { handler?.({ preventDefault() {} }); } };
export class LogicalSize { constructor(public width: number, public height: number) {} }
export class LogicalPosition { constructor(public x: number, public y: number) {} }
export function getCurrentWindow() {
  return { onCloseRequested: async (callback: typeof handler) => { handler = callback; return () => { handler = undefined; }; }, destroy: async () => { nativeReview.destroyed++; } };
}
