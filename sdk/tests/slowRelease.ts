/** A release that takes 10 ms and then runs `done`: a caller that does not
 *  wait for it goes on before `done` has run. */
export const slowly = (done: () => void) => () => new Promise<void>((resolve) => setTimeout(() => { done(); resolve(); }, 10));
