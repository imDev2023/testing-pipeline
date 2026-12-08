// The cursor a page of markets newest first writes for its last market (`next`), in one place, since the
// route (./feed) writes it for a page it reads and the shared answers (./sharedAnswers) for a page they
// cut from a longer kept copy (#304): the market's creation time in milliseconds and its address.
export const newestFirstCursor = (createdAt: Date, address: string): string => `${createdAt.getTime()}_${address}`;
